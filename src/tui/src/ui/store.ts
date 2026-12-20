// src/tui/src/ui/store.ts
//
// Pure signal-backed state machine for Motoko's interactive UI.
// Zero terminal or TTY I/O: side effects (Herdr reporting, OSC 7501, callbacks
// to index.ts, blob registration) are injected so the entire UI lifecycle can
// be replayed and verified deterministically under bun test.

import { batch, computed, signal, type Accessor, type Signal } from "@oh-my-pi/pi-tui";
import type { TspTrayStatus } from "@oh-my-pi/pi-wire";
import {
  formatResumedHistory,
  hasScratchpadExtension,
  operatorInputReply,
  parseScratchpadCellsJson,
  plainInputRoute,
  shouldExpandScratchpadCard,
  shouldGroupReadFileCalls,
  shouldRenderThinkingAfterStream,
  extractTaggedThinkAnswer,
  stripThinkBlocksForLive,
  type RunState,
} from "./helpers/legacy.js";
import type {
  AgentEvent,
  DelegatedCall,
  DelegatedResult,
  NativeToolResult,
  RuntimeProcess,
  SuspendedChild,
} from "../runtime-process.js";
import { parseSlashCommand, type SlashCommandHandlerCtx } from "../commands.js";
import { canonicalToolIdentity, extractToolPlanSnapshot } from "../tool-plan-parser.js";
import { waitKind, type DelegateWait, type TimerWait, type WaitDescriptor } from "../wake-waiter.js";
import type { MotokoUI, MotokoUIOptions } from "./contract.js";
import { registerScratchpadImage, type RegisteredImageBlob } from "./blobs.js";
import {
  computeContextBreakdown,
  resolveCatalogContextLimit,
  type ContextBreakdown,
  type ContextCategoryId,
  type StaticContextProbe,
} from "./context-breakdown.js";
import {
  collectGitSnapshot,
  collectGitSummary,
  loadGitCommitDiff,
  loadGitFileDiff,
  type GitInspectDeps,
  type GitOverlayTab,
  type GitSnapshot,
  type GitSummary,
  type LoadedCommitDetail,
  type LoadedGitDiff,
} from "./git-inspect.js";
import {
  classifyToolCall,
  formatDiffMetaStat,
  inferLangFromPath,
  isEditToolName,
  isInternalComposeStream,
  mergeSnapshotWithStream,
  parseInternalComposeStream,
  parseUnifiedDiffOutput,
  stripToolJsonBlocks,
} from "./helpers/tool-meta.js";
import type {
  CompletionState,
  ComposeAttemptView,
  ComposeModel,
  PickerOption,
  PickerState,
  ScratchpadCellView,
  ScratchpadImageView,
  Sf5Summary,
  TapeSpan,
  ThoughtEntry,
  ToolModel,
  TrackedWait,
  TranscriptEntry,
  TrayItemModel,
} from "./store-types.js";

const STREAM_TEXT_MAX_BYTES = 256 * 1024;
const TOOL_PLAN_PARSE_MAX_BYTES = 64 * 1024;
const MAX_UNDO_DEPTH = 100;
const MAX_PROMPT_HISTORY = 200;

interface DraftSnapshot {
  readonly text: string;
  readonly cursor: number;
}

export interface MotokoUIStoreDeps {
  readonly clock?: () => number;
  readonly cwd?: string;
  readonly branch?: string;
  readonly gitSummary?: GitSummary | null;
  readonly gitInspectDeps?: GitInspectDeps;
  readonly onRunState?: (state: RunState) => void;
  readonly registerImage?: (data: unknown, mime?: string, cwd?: string) => RegisteredImageBlob | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly staticContextProbe?: StaticContextProbe;
}

function isWaitingRunState(state: RunState): boolean {
  return (
    state === "thinking" ||
    state === "tools_wait" ||
    state === "tools_run" ||
    state === "parked" ||
    state === "suspended_child" ||
    state === "resuming"
  );
}

function stepFromRequestId(requestId: string): number | null {
  const m = /(?:^|\.)(\d+)(?:\.|$)|step[-_:](\d+)/i.exec(requestId);
  const raw = m?.[1] ?? m?.[2];
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}

function parseEnvBool(env: Readonly<Record<string, string | undefined>>, ...keys: string[]): boolean {
  for (const key of keys) {
    const v = (env[key] ?? "").trim().toLowerCase();
    if (v === "1" || v === "true" || v === "yes") return true;
  }
  return false;
}

function extractSf5Summary(telemetryJson: string | undefined): Sf5Summary | null {
  if (!telemetryJson || telemetryJson.trim() === "") return null;
  try {
    const t = JSON.parse(telemetryJson) as Record<string, unknown>;
    const sf5 = (t.sf5 ?? null) as Record<string, unknown> | null;
    if (!sf5) return null;
    const invocations = Number(sf5.invocations ?? 0);
    const verdicts = (sf5.verdicts ?? {}) as Record<string, unknown>;
    const confirmed = Number(verdicts.confirmed ?? 0);
    const disputed = Number(verdicts.disputed ?? 0);
    const vacuous = Number(verdicts.vacuous ?? 0);
    const narrow = Number(verdicts.surprising_restriction ?? 0);
    const inconclusive = Number(verdicts.inconclusive ?? 0);
    const status: Sf5Summary["status"] =
      invocations === 0
        ? "not_run"
        : disputed === 0 && vacuous === 0 && narrow === 0
          ? "pass"
          : "issues";
    return { status, invocations, confirmed, disputed, vacuous, narrow, inconclusive };
  } catch {
    return null;
  }
}

export class MotokoUIStore {
  // ── Configuration & environment ──────────────────────────────────────────
  readonly version: string;
  readonly cwd: string;
  readonly branch: Signal<string>;
  readonly ailangVersion: Signal<string>;
  readonly model: Signal<string>;
  readonly profile: Signal<string>;
  readonly loadedExtensions: Signal<string[]>;
  readonly scratchpadActive: Signal<boolean>;

  // ── Run lifecycle & telemetry ────────────────────────────────────────────
  readonly runState: Signal<RunState> = signal<RunState>("idle");
  readonly runStateSinceMs: Signal<number>;
  readonly step: Signal<number> = signal(0);
  readonly awaitingTask: Signal<boolean> = signal(false);
  readonly taskDone: Signal<boolean> = signal(false);
  readonly contextUsage: Signal<{ tokensEst: number; limit: number } | undefined> = signal(undefined);
  readonly contextLimit: Signal<number> = signal(0);
  readonly contextOverlay: Signal<ContextBreakdown | null> = signal(null);
  readonly contextSelectedId: Signal<ContextCategoryId> = signal<ContextCategoryId>("systemPrompt");
  readonly gitSummary: Signal<GitSummary | null>;
  readonly gitOverlay: Signal<GitSnapshot | null> = signal(null);
  readonly gitTab: Signal<GitOverlayTab> = signal<GitOverlayTab>("changes");
  readonly gitSelectedId: Signal<string | null> = signal<string | null>(null);
  readonly gitFileDiff: Signal<LoadedGitDiff | null> = signal(null);
  readonly gitCommitDetail: Signal<LoadedCommitDetail | null> = signal(null);
  readonly memoryLabel: Signal<string> = signal("");
  readonly slowHint: Signal<string | null> = signal(null);
  readonly composeFooterStatus: Signal<string> = signal("");
  readonly toolBatchProgress: Signal<{ done: number; total: number; failed: number } | null> = signal(null);
  readonly sessionStartMs: number;

  // ── Transcript & interactive surfaces ────────────────────────────────────
  readonly entries: Signal<readonly TranscriptEntry[]> = signal<readonly TranscriptEntry[]>([]);
  readonly trackedWaits: Signal<readonly TrackedWait[]> = signal<readonly TrackedWait[]>([]);
  readonly trayPeekRef: Signal<string | null> = signal<string | null>(null);
  readonly trayFocusNonce: Signal<number> = signal(0);
  readonly tapeOpen: Signal<boolean> = signal(false);
  readonly picker: Signal<PickerState | null> = signal<PickerState | null>(null);
  readonly completion: Signal<CompletionState | null> = signal<CompletionState | null>(null);
  readonly globalToolsExpanded: Signal<boolean> = signal(false);
  readonly toastMessage: Signal<{ id: number; text: string; tone: "info" | "warning" | "error" | "success" } | null> =
    signal(null);

  // ── Composer draft, undo & history ───────────────────────────────────────
  readonly draftText: Signal<string> = signal("");
  readonly draftCursor: Signal<number> = signal(0);
  readonly draftAnchor: Signal<number | null> = signal<number | null>(null);
  private undoStack: DraftSnapshot[] = [];
  private promptHistory: string[] = [];
  private historyIdx = -1;
  private historySavedDraft = "";

  // ── Runtime references & callbacks (MotokoUI contract) ───────────────────
  runtimeProcess: RuntimeProcess | undefined;
  suspendedChild: SuspendedChild | undefined;
  onModelChange?: (model: string) => void;
  onAbort?: () => void;
  onInterrupt?: () => void;
  onRestart?: (profile?: string) => void;
  onShowProfiles?: () => void;
  onUserMessage?: (content: string) => void;
  onInitialTask?: (task: string) => void;
  onRequestModelPicker?: () => void;
  onRequestProfilePicker?: () => void;

  // ── Derived reactive views ───────────────────────────────────────────────
  readonly isWaiting: Accessor<boolean>;
  readonly isParked: Accessor<boolean>;
  readonly isSendable: Accessor<boolean>;
  readonly workingLabel: Accessor<string>;
  readonly trayItems: Accessor<readonly TrayItemModel[]>;
  readonly trayQuiet: Accessor<boolean>;
  readonly contextBar: Accessor<{ tokensEst: number; limit: number } | null>;

  // ── Internal bookkeeping ─────────────────────────────────────────────────
  private readonly now: () => number;
  private readonly onRunState?: (state: RunState) => void;
  private readonly registerImage: (data: unknown, mime?: string, cwd?: string) => RegisteredImageBlob | null;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly staticContextProbe?: StaticContextProbe;
  private readonly gitInspectDeps?: GitInspectDeps;
  private readonly gitFileDiffCache = new Map<string, LoadedGitDiff>();
  private readonly gitCommitDetailCache = new Map<string, LoadedCommitDetail>();
  private readonly finalOnly: boolean;
  private readonly composeAutoCollapse: boolean;
  private readonly composeVerbose: boolean;

  private nextId = 1;
  private toastSeq = 0;
  private lastUpdateMs: number;
  private readonly streamBuffers = new Map<
    string,
    { step: number; raw: string; lastSeq: number; reply: Extract<TranscriptEntry, { kind: "reply" }>; reasonThought?: ThoughtEntry; tagThought?: ThoughtEntry }
  >();
  private readonly streamedSteps = new Set<number>();
  private readonly streamRenderedSteps = new Set<number>();
  private readonly toolsByKey = new Map<string, ToolModel>();
  private readonly plannedKeysByStep = new Map<number, string[]>();
  private readonly runtimeToPlannedKey = new Map<string, string>();
  private readonly requestsUsingPlanned = new Set<string>();
  private readonly toolBatches = new Map<string, { total: number; done: number; failed: number; seen: Set<string>; keys: string[] }>();
  private activeBatchId: string | null = null;
  private readonly scratchpadsByKey = new Map<string, Extract<TranscriptEntry, { kind: "scratchpad" }>>();
  private readonly composeById = new Map<string, ComposeModel>();
  private readonly composeSpans = new Map<string, TapeSpan[]>();
  private readonly composeAttemptMap = new Map<string, Map<number, ComposeAttemptView>>();
  private readonly composeOrder: string[] = [];
  private readonly scratchpadOrder: string[] = [];
  private selectedComposeIdx = -1;
  private selectedScratchpadIdx = -1;
  private readonly allThoughts: ThoughtEntry[] = [];
  private selectedThoughtIdx = -1;
  private resumePending = false;
  private resumeSeedMessages: unknown[] | null = null;
  private unknownRequestCounter = 0;
  private unknownToolCounter = 0;
  private missingDelegatedRequestId: string | null = null;
  private missingNativeRequestId: string | null = null;

  constructor(options: MotokoUIOptions = {}, deps: MotokoUIStoreDeps = {}) {
    this.now = deps.clock ?? (() => Date.now());
    this.cwd = deps.cwd ?? process.cwd();
    this.onRunState = deps.onRunState;
    this.registerImage = deps.registerImage ?? registerScratchpadImage;
    const env = deps.env ?? process.env;
    this.env = env;
    this.staticContextProbe = deps.staticContextProbe;
    this.gitInspectDeps = deps.gitInspectDeps;

    this.version = options.version ?? "0.0.0";
    this.gitSummary = signal(deps.gitSummary ?? null);
    this.branch = signal(deps.branch ?? deps.gitSummary?.branch ?? "");
    this.ailangVersion = signal(options.ailangVersion ?? "unknown");
    this.model = signal(options.model ?? "");
    const initialLimit =
      deps.staticContextProbe && typeof deps.staticContextProbe.profileContextLimit === "number"
        ? deps.staticContextProbe.profileContextLimit
        : deps.staticContextProbe
          ? deps.staticContextProbe.catalogLimit
          : resolveCatalogContextLimit(options.model ?? "", env as NodeJS.ProcessEnv);
    if (initialLimit > 0) this.contextLimit.set(initialLimit);
    this.profile = signal(options.profile ?? "default");
    const initExts = options.extensions ?? [];
    this.loadedExtensions = signal(initExts);
    this.scratchpadActive = signal(hasScratchpadExtension(initExts));
    this.sessionStartMs = this.now();
    this.runStateSinceMs = signal(this.sessionStartMs);
    this.lastUpdateMs = this.sessionStartMs;

    this.finalOnly = parseEnvBool(env, "MOTOKO_FINAL_ONLY", "MOTOKO_HEURISTIC_FINAL_ONLY");
    this.composeVerbose = parseEnvBool(env, "AILANG_SUBAGENT_VERBOSE");
    this.composeAutoCollapse = parseEnvBool(env, "AILANG_SUBAGENT_AUTO_COLLAPSE");

    this.isWaiting = computed(() => isWaitingRunState(this.runState()));
    this.isParked = computed(() => {
      const s = this.runState();
      return s === "parked" || s === "suspended_child";
    });
    this.isSendable = computed(() => {
      if (
        this.picker() !== null ||
        this.tapeOpen() ||
        this.contextOverlay() !== null ||
        this.gitOverlay() !== null
      ) {
        return false;
      }
      const s = this.runState();
      return (
        this.awaitingTask() ||
        this.taskDone() ||
        s === "idle" ||
        s === "done" ||
        s === "error" ||
        s === "suspended" ||
        s === "parked" ||
        s === "suspended_child"
      );
    });

    this.workingLabel = computed(() => {
      const hint = this.slowHint();
      const state = this.runState();
      if (state === "parked" || state === "suspended_child") {
        const openCount = this.trackedWaits().filter((w) => w.status === "running").length;
        return openCount > 0
          ? `Parked on ${openCount} open ${openCount === 1 ? "wait" : "waits"} · type to wake`
          : "Parked · type to wake";
      }
      // Prefer live compose phase directly from the active compose model
      for (let i = this.composeOrder.length - 1; i >= 0; i--) {
        const c = this.composeById.get(this.composeOrder[i]!);
        if (c && c.finishedAt() === undefined) {
          return `compose · ${c.composeId} · ${c.phase()}`;
        }
      }
      const compose = this.composeFooterStatus();
      if (compose) return compose;
      const batchInfo = this.toolBatchProgress();
      if (state === "tools_wait" || state === "tools_run") {
        if (batchInfo && batchInfo.total > 0) {
          const failPart = batchInfo.failed > 0 ? ` (${batchInfo.failed} failed)` : "";
          return `Running tools ${batchInfo.done}/${batchInfo.total}${failPart}`;
        }
        return hint ?? "Running tools…";
      }
      if (state === "resuming") return "Resuming session from wake…";
      if (state === "thinking") return hint ?? "Reasoning…";
      return "";
    });

    this.trayItems = computed(() => {
      const items: TrayItemModel[] = [];

      // 1. Compose subagents
      for (const id of this.composeOrder) {
        const c = this.composeById.get(id);
        if (!c) continue;
        const finished = c.finishedAt();
        const exitCode = c.exitCode();
        const attempts = c.attempts();
        const status: TspTrayStatus =
          finished === undefined ? "running" : exitCode === 0 ? "done" : "failed";
        const latest = attempts.at(-1);
        const spans = this.composeSpans.get(id) ?? [];
        const detailLines: string[] = [`Intent: ${c.intent}`];
        for (const a of attempts) {
          const check = a.checkPassed === true ? "check ok" : a.checkPassed === false ? "check failed" : "checking";
          const cc = a.claimcheckVerdict ? ` · sf5:${a.claimcheckVerdict}` : "";
          detailLines.push(`Attempt ${a.attempt}/${c.maxAttempts}: ${check}${cc}`);
        }
        if (c.summary().trim()) detailLines.push(c.summary().trim().split("\n")[0]!);
        items.push({
          ref: `compose:${c.composeId}`,
          item: "agent",
          name: c.composeId,
          status,
          doingTool: finished === undefined ? "Compose" : exitCode === 0 ? "Done" : "Failed",
          doingText: finished === undefined ? c.phase() : (c.summary().split("\n")[0] || c.intent),
          model: c.model,
          meta: `${attempts.length}/${c.maxAttempts} att`,
          why: status === "failed" ? (latest?.checkErrors?.split("\n")[0] || `exit ${exitCode ?? 1}`) : undefined,
          startedAt: c.startedAt,
          finishedAt: finished,
          toolsCount: attempts.length,
          detailLines,
          spans,
          targetEntryId: c.id,
        });
      }

      // 2. Parked Delegate / Timer waits
      for (const w of this.trackedWaits()) {
        if (w.kind === "operator") continue;
        const isDelegate = w.kind === "delegate";
        const span: TapeSpan = {
          t0: w.startedAt,
          t1: w.finishedAt,
          state: w.status === "running" ? "run" : w.status === "done" ? "ok" : "err",
          label: w.outcome ? `${w.label} (${w.outcome})` : w.label,
        };
        const detailLines: string[] = [];
        if (isDelegate) {
          const d = w.descriptor as DelegateWait;
          detailLines.push(`Delegate: ${d.delegate_kind} · pane ${d.locator.pane}`);
          if (d.run_key) detailLines.push(`Run key: ${d.run_key}`);
          if (d.answer_path) detailLines.push(`Answer: ${d.answer_path}`);
        } else {
          const t = w.descriptor as TimerWait;
          detailLines.push(`Timer deadline: ${new Date(t.deadline_ms).toISOString()}`);
        }
        if (w.detail) detailLines.push(w.detail);

        items.push({
          ref: w.ref,
          item: isDelegate ? "agent" : "job",
          name: w.label,
          status: w.status,
          doingTool: isDelegate ? "Delegate" : "Timer",
          doingText: w.outcome ? `${w.outcome}${w.detail ? `: ${w.detail}` : ""}` : "Waiting…",
          why: w.status === "failed" ? (w.detail || w.outcome || "lost") : undefined,
          startedAt: w.startedAt,
          finishedAt: w.finishedAt,
          detailLines,
          spans: [span],
        });
      }

      // Sort by urgency per Tern tray spec: failed -> running/queued -> done -> stopped
      const rank = (s: TspTrayStatus): number =>
        s === "failed" ? 0 : s === "running" ? 1 : s === "queued" ? 2 : s === "done" ? 3 : 4;
      items.sort((a, b) => rank(a.status) - rank(b.status));
      return items;
    });

    this.trayQuiet = computed(() =>
      !this.trayItems().some((item) => item.status === "running" || item.status === "queued" || item.status === "failed"),
    );

    this.contextBar = computed(() => {
      const u = this.contextUsage();
      if (u && u.limit > 0) return u;
      const limit = this.contextLimit();
      if (limit > 0) return { tokensEst: u?.tokensEst ?? 0, limit };
      return null;
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private mintId(prefix: string): string {
    return `${prefix}${this.nextId++}`;
  }

  private pushEntry(entry: TranscriptEntry): void {
    this.entries.set([...this.entries(), entry]);
  }

  private settlePriorOpenEntries(): void {
    const list = this.entries();
    for (const e of list) {
      if (e.kind === "reply" && e.streaming()) continue;
      if (e.kind === "tool" && (e.tool.status() === "running" || e.tool.status() === "pending")) continue;
      if (e.kind === "compose" && e.compose.finishedAt() === undefined) continue;
      if (!e.settled()) e.settled.set(true);
    }
  }

  setRunState(next: RunState): void {
    const prev = this.runState();
    if (prev === next) return;
    batch(() => {
      this.runState.set(next);
      this.runStateSinceMs.set(this.now());
      this.slowHint.set(null);
    });
    this.onRunState?.(next);
  }

  showToast(text: string, tone: "info" | "warning" | "error" | "success" = "info"): void {
    this.toastMessage.set({ id: ++this.toastSeq, text, tone });
  }

  clearToast(): void {
    this.toastMessage.set(null);
  }

  /** Called lazily (e.g. every ~2s while waiting) to surface slow-wait hints. */
  checkSlowHint(): void {
    const state = this.runState();
    const elapsed = this.now() - this.runStateSinceMs();
    if (state === "thinking" && elapsed >= 10_000) {
      this.slowHint.set("Still waiting on model…");
    } else if ((state === "tools_wait" || state === "tools_run") && elapsed >= 20_000) {
      this.slowHint.set("Tool batch taking longer than usual…");
    }
  }

  // ── MotokoUI lifecycle methods ───────────────────────────────────────────

  setAwaitingTask(waiting: boolean): void {
    batch(() => {
      this.awaitingTask.set(waiting);
      if (waiting) this.setRunState("idle");
    });
  }

  setProfile(profile: string): void {
    this.profile.set(profile);
  }

  addHistoryText(text: string, style?: string): void {
    const tone: "info" | "warning" | "error" | "success" | "muted" =
      style === "red" ? "error" :
      style === "green" ? "success" :
      style === "cyan" ? "info" :
      style === "dim" ? "muted" : "info";
    this.pushEntry({
      kind: "notice",
      id: this.mintId("n"),
      tone,
      text,
      at: this.now(),
      settled: signal(true),
    });
  }

  showSuspendedChild(suspended: SuspendedChild): void {
    this.suspendedChild = suspended;
    batch(() => {
      this.trackWaits(suspended.request.request_id, suspended.request.waits);
      this.setRunState("suspended_child");
      const n = suspended.request.waits.length;
      this.pushEntry({
        kind: "notice",
        id: this.mintId("n"),
        tone: "info",
        title: "Parked (child exited)",
        text: `Parked (${suspended.request.request_id}) on ${n} open wait${n === 1 ? "" : "s"}. The session resumes on the wake; type a message to answer as operator input.`,
        at: this.now(),
        settled: signal(true),
      });
    });
  }

  showResuming(): void {
    this.suspendedChild = undefined;
    this.setRunState("resuming");
  }

  switchModel(model: string): void {
    const next = model.trim();
    if (!next) return;
    batch(() => {
      this.model.set(next);
      this.picker.set(null);
      const nextLimit = resolveCatalogContextLimit(next, this.env as NodeJS.ProcessEnv);
      if (nextLimit > 0) this.contextLimit.set(nextLimit);
      this.pushEntry({
        kind: "notice",
        id: this.mintId("n"),
        tone: "info",
        text: `Model → ${next}`,
        at: this.now(),
        settled: signal(true),
      });
    });
    this.onModelChange?.(next);
  }

  restartSession(): void {
    this.pushEntry({
      kind: "notice",
      id: this.mintId("n"),
      tone: "warning",
      text: "Restarting session…",
      at: this.now(),
      settled: signal(true),
    });
    this.onRestart?.();
  }

  restartWithProfile(profile: string): void {
    const next = profile.trim();
    if (!next) return;
    batch(() => {
      this.picker.set(null);
      this.pushEntry({
        kind: "notice",
        id: this.mintId("n"),
        tone: "info",
        text: `Profile → ${next}`,
        at: this.now(),
        settled: signal(true),
      });
    });
    this.onRestart?.(next);
  }

  // ── Composer draft editing, undo, history & submission ───────────────────

  private pushUndoSnapshot(): void {
    const snap: DraftSnapshot = { text: this.draftText(), cursor: this.draftCursor() };
    const prev = this.undoStack.at(-1);
    if (prev && prev.text === snap.text && prev.cursor === snap.cursor) return;
    this.undoStack.push(snap);
    if (this.undoStack.length > MAX_UNDO_DEPTH) this.undoStack.shift();
  }

  applyDraftEdit(from: number, to: number, insert: string, cursor?: number, expectedLen?: number): void {
    const current = this.draftText();
    // Honor TSP `edit` length guard against stale events when keys are in flight.
    if (expectedLen !== undefined && expectedLen !== current.length) return;
    const clampedFrom = Math.max(0, Math.min(current.length, from));
    const clampedTo = Math.max(clampedFrom, Math.min(current.length, to));
    const nextText = current.slice(0, clampedFrom) + insert + current.slice(clampedTo);
    const nextCursor = Math.max(0, Math.min(nextText.length, cursor ?? clampedFrom + insert.length));
    if (nextText !== current) {
      this.pushUndoSnapshot();
      this.historyIdx = -1;
    }
    batch(() => {
      this.draftText.set(nextText);
      this.draftCursor.set(nextCursor);
      this.draftAnchor.set(null);
    });
  }

  setDraft(text: string, cursor = text.length): void {
    if (text !== this.draftText()) this.pushUndoSnapshot();
    batch(() => {
      this.draftText.set(text);
      this.draftCursor.set(Math.max(0, Math.min(text.length, cursor)));
      this.draftAnchor.set(null);
    });
  }

  undoDraft(): void {
    const snap = this.undoStack.pop();
    if (!snap) return;
    batch(() => {
      this.draftText.set(snap.text);
      this.draftCursor.set(snap.cursor);
      this.draftAnchor.set(null);
    });
  }

  recallHistory(dir: "up" | "down"): boolean {
    if (this.promptHistory.length === 0) return false;
    if (dir === "up") {
      if (this.historyIdx === -1) {
        this.historySavedDraft = this.draftText();
        this.historyIdx = this.promptHistory.length - 1;
      } else if (this.historyIdx > 0) {
        this.historyIdx -= 1;
      } else {
        return false;
      }
      const text = this.promptHistory[this.historyIdx] ?? "";
      batch(() => {
        this.draftText.set(text);
        this.draftCursor.set(text.length);
        this.draftAnchor.set(null);
      });
      return true;
    }
    if (this.historyIdx === -1) return false;
    if (this.historyIdx < this.promptHistory.length - 1) {
      this.historyIdx += 1;
      const text = this.promptHistory[this.historyIdx] ?? "";
      batch(() => {
        this.draftText.set(text);
        this.draftCursor.set(text.length);
        this.draftAnchor.set(null);
      });
      return true;
    }
    this.historyIdx = -1;
    const restored = this.historySavedDraft;
    batch(() => {
      this.draftText.set(restored);
      this.draftCursor.set(restored.length);
      this.draftAnchor.set(null);
    });
    return true;
  }

  /**
   * Submit text from the composer (either Enter or a Tern `send` event).
   * Runs slash commands first, otherwise enforces exact `plainInputRoute` rules.
   */
  submitText(raw: string, uiFacade?: MotokoUI): void {
    const value = raw.trim();
    batch(() => {
      this.draftText.set("");
      this.draftCursor.set(0);
      this.draftAnchor.set(null);
      this.completion.set(null);
      this.historyIdx = -1;
      this.historySavedDraft = "";
    });
    if (!value) return;

    if (this.promptHistory.at(-1) !== value) {
      this.promptHistory.push(value);
      if (this.promptHistory.length > MAX_PROMPT_HISTORY) this.promptHistory.shift();
    }

    const parsed = parseSlashCommand(value);
    if (parsed) {
      const ctx: SlashCommandHandlerCtx = {
        ui: uiFacade ?? this.asCommandFacade(),
        runtimeProcess: this.runtimeProcess,
      };
      void parsed.cmd.execute(parsed.args, ctx);
      return;
    }

    const parkedRequestId =
      this.runtimeProcess?.wakeRequest?.request_id ??
      this.suspendedChild?.request.request_id ??
      null;
    const route = plainInputRoute(this.awaitingTask(), this.taskDone(), parkedRequestId, value);

    if (route === "wake_reply") {
      const req = this.runtimeProcess?.wakeRequest;
      const suspended = this.suspendedChild;
      if (req && this.runtimeProcess?.sendWakeReply(operatorInputReply(req.request_id, value))) {
        this.appendPrompt(value);
      } else if (suspended && suspended.deliver(operatorInputReply(suspended.request.request_id, value))) {
        this.appendPrompt(value);
      } else {
        this.addHistoryText("The park this line answered has already resolved; the line was not sent.", "dim");
      }
      return;
    }

    if (route === "initial_task") {
      batch(() => {
        this.awaitingTask.set(false);
        this.taskDone.set(false);
        this.appendPrompt(value);
        this.setRunState("thinking");
      });
      this.onInitialTask?.(value);
      return;
    }

    if (route === "follow_up") {
      batch(() => {
        this.taskDone.set(false);
        this.appendPrompt(value);
        this.setRunState("thinking");
      });
      this.onUserMessage?.(value);
      return;
    }

    if (route === "locked") {
      this.showToast("Input locked while task is running. Press Esc to interrupt or use /abort.", "warning");
      return;
    }

    this.addHistoryText(`Unknown command: "${value}". Try /model, /profile, /restart, or /abort.`, "dim");
  }

  private appendPrompt(text: string): void {
    this.settlePriorOpenEntries();
    this.pushEntry({
      kind: "prompt",
      id: this.mintId("p"),
      text,
      at: this.now(),
      settled: signal(true),
    });
  }

  /** Lightweight MotokoUI adapter used when store.submitText runs standalone in unit tests. */
  private asCommandFacade(): MotokoUI {
    return {
      runtimeProcess: this.runtimeProcess,
      suspendedChild: this.suspendedChild,
      handleEvent: (e) => this.handleEvent(e),
      setAwaitingTask: (w) => this.setAwaitingTask(w),
      setProfile: (p) => this.setProfile(p),
      addHistoryText: (t, s) => this.addHistoryText(t, s),
      showSuspendedChild: (s) => this.showSuspendedChild(s),
      showResuming: () => this.showResuming(),
      switchModel: (m) => this.switchModel(m),
      restartSession: () => this.restartSession(),
      restartWithProfile: (p) => this.restartWithProfile(p),
      showModelPicker: () => this.onRequestModelPicker?.(),
      showProfilePicker: () => this.onRequestProfilePicker?.(),
      showContextOverlay: () => this.openContextOverlay(),
      showGitOverlay: (tab) => this.openGitOverlay(tab),
      stop: () => {},
    };
  }

  // ── Keyboard & interaction actions ───────────────────────────────────────

  canInterrupt(): boolean {
    if (this.suspendedChild !== undefined) return true;
    if (this.runtimeProcess?.isParked) return true;
    if (this.runtimeProcess && !this.taskDone() && this.runState() !== "idle") return true;
    return false;
  }

  /** Handle Esc in priority order: overlay -> completion -> tray peek -> interrupt. Returns true if consumed. */
  handleEscape(): boolean {
    if (this.gitOverlay() !== null) {
      this.closeGitOverlay();
      return true;
    }
    if (this.contextOverlay() !== null) {
      this.contextOverlay.set(null);
      return true;
    }
    if (this.tapeOpen()) {
      this.tapeOpen.set(false);
      return true;
    }
    if (this.picker() !== null) {
      this.picker.set(null);
      return true;
    }
    if (this.completion() !== null) {
      this.completion.set(null);
      return true;
    }
    if (this.trayPeekRef() !== null) {
      this.trayPeekRef.set(null);
      return true;
    }
    if (this.canInterrupt()) {
      this.pushEntry({
        kind: "notice",
        id: this.mintId("n"),
        tone: "warning",
        text: "Task interrupted",
        at: this.now(),
        settled: signal(true),
      });
      this.onInterrupt?.();
      return true;
    }
    return false;
  }

  /** Ctrl+O: toggle expansion of selected scratchpad/compose card, else toggle tool previews. */
  toggleExpandCards(): void {
    if (this.scratchpadOrder.length > 0 && this.selectedScratchpadIdx !== -1) {
      const key = this.scratchpadOrder[this.selectedScratchpadIdx];
      const card = key ? this.scratchpadsByKey.get(key) : undefined;
      if (card) {
        card.expanded.set(!card.expanded());
        return;
      }
    }
    if (this.composeOrder.length > 0) {
      const idx = this.selectedComposeIdx === -1 ? this.composeOrder.length - 1 : this.selectedComposeIdx;
      const id = this.composeOrder[idx];
      const card = id ? this.composeById.get(id) : undefined;
      if (card) {
        card.expanded.set(!card.expanded());
        this.selectedComposeIdx = idx;
        return;
      }
    }
    const nextExpanded = !this.globalToolsExpanded();
    batch(() => {
      this.globalToolsExpanded.set(nextExpanded);
      for (const tool of this.toolsByKey.values()) {
        tool.collapsed.set(!nextExpanded);
      }
    });
  }

  /** Ctrl+T: cycle backward through thought/reasoning blocks (most recent -> oldest -> wrap). */
  cycleThoughts(): boolean {
    if (this.allThoughts.length === 0) return false;
    const prevIdx = this.selectedThoughtIdx;
    const nextIdx = prevIdx === -1
      ? this.allThoughts.length - 1
      : (prevIdx - 1 + this.allThoughts.length) % this.allThoughts.length;
    batch(() => {
      if (prevIdx >= 0 && prevIdx < this.allThoughts.length) {
        this.allThoughts[prevIdx]!.collapsed.set(true);
      }
      this.selectedThoughtIdx = nextIdx;
      this.allThoughts[nextIdx]!.collapsed.set(false);
    });
    return true;
  }

  // ── Picker actions ───────────────────────────────────────────────────────

  openModelPicker(models: readonly string[], loading = false): void {
    const cur = this.model();
    const items: PickerOption[] = models.map((m) => ({
      id: m,
      label: m,
      badges: m === cur ? [{ text: "active", tone: "accent" }] : undefined,
    }));
    this.picker.set({
      kind: "model",
      title: "Switch Model",
      noun: "models",
      items,
      query: "",
      selectedId: items.find((i) => i.id === cur)?.id ?? items[0]?.id ?? null,
      currentId: cur || null,
      loading,
    });
  }

  openProfilePicker(
    profiles: ReadonlyArray<{ name: string; model: string; extensions: string[] }>,
    currentName: string,
  ): void {
    const items: PickerOption[] = profiles.map((p) => ({
      id: p.name,
      label: p.name,
      detail: `${p.model}${p.extensions.length > 0 ? ` · ${p.extensions.slice(0, 3).join(", ")}${p.extensions.length > 3 ? ", …" : ""}` : ""}`,
      badges: p.name === currentName ? [{ text: "current", tone: "accent" }] : undefined,
    }));
    this.picker.set({
      kind: "profile",
      title: "Switch Profile",
      noun: "profiles",
      items,
      query: "",
      selectedId: items.find((i) => i.id === currentName)?.id ?? items[0]?.id ?? null,
      currentId: currentName || null,
      loading: false,
    });
  }

  updatePickerQuery(query: string): void {
    const cur = this.picker();
    if (!cur) return;
    const lower = query.trim().toLowerCase();
    const filtered = lower
      ? cur.items.filter(
          (i) => i.label.toLowerCase().includes(lower) || (i.detail ?? "").toLowerCase().includes(lower),
        )
      : cur.items;
    const stillVisible = filtered.some((i) => i.id === cur.selectedId);
    this.picker.set({
      ...cur,
      query,
      selectedId: stillVisible ? cur.selectedId : (filtered[0]?.id ?? null),
    });
  }

  selectPickerItem(id: string): void {
    const cur = this.picker();
    if (!cur) return;
    this.picker.set({ ...cur, selectedId: id });
  }

  activatePickerItem(id: string): void {
    const cur = this.picker();
    if (!cur) return;
    this.picker.set(null);
    if (cur.kind === "model") {
      this.switchModel(id);
    } else if (cur.kind === "profile" && id !== cur.currentId) {
      this.restartWithProfile(id);
    }
  }

  closePicker(): void {
    this.picker.set(null);
  }

  // ── Context window inspector overlay ─────────────────────────────────────

  openContextOverlay(override?: ContextBreakdown): void {
    const usage = this.contextUsage();
    const breakdown =
      override ??
      computeContextBreakdown({
        model: this.model(),
        profile: this.profile(),
        cwd: this.cwd,
        loadedExtensions: this.loadedExtensions(),
        entries: this.entries(),
        runtimeTokensEst: usage?.tokensEst,
        runtimeLimit: usage?.limit || this.contextLimit(),
        env: this.env as NodeJS.ProcessEnv,
        staticProbe: this.staticContextProbe,
      });
    const firstValid =
      breakdown.categories.find((c) => c.id === this.contextSelectedId())?.id ??
      breakdown.categories[0]?.id ??
      "systemPrompt";
    batch(() => {
      this.picker.set(null);
      this.tapeOpen.set(false);
      this.gitOverlay.set(null);
      this.gitFileDiff.set(null);
      this.gitCommitDetail.set(null);
      this.completion.set(null);
      this.contextSelectedId.set(firstValid);
      this.contextOverlay.set(breakdown);
    });
  }

  closeContextOverlay(): void {
    this.contextOverlay.set(null);
  }

  selectContextCategory(id: ContextCategoryId): void {
    this.contextSelectedId.set(id);
  }

  moveContextCategory(delta: number): void {
    const ov = this.contextOverlay();
    if (!ov || ov.categories.length === 0) return;
    const idx = ov.categories.findIndex((c) => c.id === this.contextSelectedId());
    const start = idx === -1 ? 0 : idx;
    const next = (start + delta + ov.categories.length) % ov.categories.length;
    const target = ov.categories[next];
    if (target) this.contextSelectedId.set(target.id);
  }

  // ── Git / Branch inspector overlay ───────────────────────────────────────

  refreshGitSummary(): void {
    const summary = collectGitSummary(this.cwd, this.gitInspectDeps);
    if (!summary) return;
    batch(() => {
      this.gitSummary.set(summary);
      if (summary.branch) this.branch.set(summary.branch);
    });
  }

  private gitIdsForTab(snap: GitSnapshot, tab: GitOverlayTab): string[] {
    if (tab === "changes") return snap.files.map((f) => f.id);
    if (tab === "commits") return snap.commits.map((c) => c.fullHash);
    return snap.branches.map((b) => b.name);
  }

  private syncGitPreviewForSelection(snap: GitSnapshot, tab: GitOverlayTab, selectedId: string | null): void {
    if (!snap.available || !selectedId) {
      this.gitFileDiff.set(null);
      this.gitCommitDetail.set(null);
      return;
    }
    if (tab === "changes") {
      this.gitCommitDetail.set(null);
      const file = snap.files.find((f) => f.id === selectedId);
      if (!file) {
        this.gitFileDiff.set(null);
        return;
      }
      let diff = this.gitFileDiffCache.get(file.id);
      if (!diff) {
        diff = loadGitFileDiff(snap.repoRoot, file, this.gitInspectDeps);
        this.gitFileDiffCache.set(file.id, diff);
      }
      this.gitFileDiff.set(diff);
      return;
    }
    if (tab === "commits") {
      this.gitFileDiff.set(null);
      const commit = snap.commits.find((c) => c.fullHash === selectedId);
      if (!commit) {
        this.gitCommitDetail.set(null);
        return;
      }
      let detail = this.gitCommitDetailCache.get(commit.fullHash);
      if (!detail) {
        detail = loadGitCommitDiff(snap.repoRoot, commit.fullHash, this.gitInspectDeps);
        this.gitCommitDetailCache.set(commit.fullHash, detail);
      }
      this.gitCommitDetail.set(detail);
      return;
    }
    this.gitFileDiff.set(null);
    this.gitCommitDetail.set(null);
  }

  openGitOverlay(initialTab?: GitOverlayTab, override?: GitSnapshot): void {
    const snap = override ?? collectGitSnapshot(this.cwd, this.gitInspectDeps);
    this.gitFileDiffCache.clear();
    this.gitCommitDetailCache.clear();

    const chosenTab: GitOverlayTab =
      initialTab ??
      (snap.files.length > 0 ? "changes" : snap.commits.length > 0 ? "commits" : "branches");
    const ids = this.gitIdsForTab(snap, chosenTab);
    const firstId = ids[0] ?? null;

    batch(() => {
      this.picker.set(null);
      this.tapeOpen.set(false);
      this.contextOverlay.set(null);
      this.completion.set(null);
      if (snap.available) {
        this.gitSummary.set({
          branch: snap.branch,
          detached: snap.detached,
          commit: snap.commit,
          upstream: snap.upstream,
          ahead: snap.ahead,
          behind: snap.behind,
          stagedCount: snap.stagedCount,
          modifiedCount: snap.modifiedCount,
          untrackedCount: snap.untrackedCount,
          conflictedCount: snap.conflictedCount,
        });
        if (snap.branch) this.branch.set(snap.branch);
      }
      this.gitTab.set(chosenTab);
      this.gitSelectedId.set(firstId);
      this.gitOverlay.set(snap);
      this.syncGitPreviewForSelection(snap, chosenTab, firstId);
    });
  }

  closeGitOverlay(): void {
    batch(() => {
      this.gitOverlay.set(null);
      this.gitFileDiff.set(null);
      this.gitCommitDetail.set(null);
    });
  }

  refreshGitOverlay(override?: GitSnapshot): void {
    const cur = this.gitOverlay();
    if (!cur && !override) return;
    const prevTab = this.gitTab();
    const prevSelected = this.gitSelectedId();
    const snap = override ?? collectGitSnapshot(this.cwd, this.gitInspectDeps);
    this.gitFileDiffCache.clear();
    this.gitCommitDetailCache.clear();

    const ids = this.gitIdsForTab(snap, prevTab);
    const nextId = prevSelected && ids.includes(prevSelected) ? prevSelected : (ids[0] ?? null);

    batch(() => {
      if (snap.available) {
        this.gitSummary.set({
          branch: snap.branch,
          detached: snap.detached,
          commit: snap.commit,
          upstream: snap.upstream,
          ahead: snap.ahead,
          behind: snap.behind,
          stagedCount: snap.stagedCount,
          modifiedCount: snap.modifiedCount,
          untrackedCount: snap.untrackedCount,
          conflictedCount: snap.conflictedCount,
        });
        if (snap.branch) this.branch.set(snap.branch);
      }
      this.gitSelectedId.set(nextId);
      this.gitOverlay.set(snap);
      this.syncGitPreviewForSelection(snap, prevTab, nextId);
    });
  }

  setGitTab(tab: GitOverlayTab): void {
    const snap = this.gitOverlay();
    if (!snap) return;
    const ids = this.gitIdsForTab(snap, tab);
    const firstId = ids[0] ?? null;
    batch(() => {
      this.gitTab.set(tab);
      this.gitSelectedId.set(firstId);
      this.syncGitPreviewForSelection(snap, tab, firstId);
    });
  }

  cycleGitTab(delta: number): void {
    const order: readonly GitOverlayTab[] = ["changes", "commits", "branches"];
    const idx = order.indexOf(this.gitTab());
    const start = idx === -1 ? 0 : idx;
    const next = order[(start + delta + order.length) % order.length]!;
    this.setGitTab(next);
  }

  selectGitItem(id: string): void {
    const snap = this.gitOverlay();
    if (!snap) return;
    const tab = this.gitTab();
    batch(() => {
      this.gitSelectedId.set(id);
      this.syncGitPreviewForSelection(snap, tab, id);
    });
  }

  moveGitSelection(delta: number): void {
    const snap = this.gitOverlay();
    if (!snap) return;
    const tab = this.gitTab();
    const ids = this.gitIdsForTab(snap, tab);
    if (ids.length === 0) return;
    const idx = ids.indexOf(this.gitSelectedId() ?? "");
    const start = idx === -1 ? 0 : idx;
    const next = ids[(start + delta + ids.length) % ids.length];
    if (next) this.selectGitItem(next);
  }

  // ── Tray & Tape actions ──────────────────────────────────────────────────

  handleTrayAction(act: string, value?: string): void {
    if (act === "tray.peek") {
      const next = value && value.trim().length > 0 ? value.trim() : null;
      this.trayPeekRef.set(next);
      return;
    }
    if (act === "tray.open" || act === "tray.thread") {
      const ref = (value ?? "").trim();
      if (ref.startsWith("compose:")) {
        const composeId = ref.slice("compose:".length);
        const card = this.composeById.get(composeId);
        if (card) card.expanded.set(true);
      }
      this.trayPeekRef.set(null);
      this.tapeOpen.set(false);
      return;
    }
    if (act === "fleet.tape") {
      this.tapeOpen.set(value !== "off");
      return;
    }
    if (act === "tray.dismiss" && value) {
      if (this.trayPeekRef() === value) this.trayPeekRef.set(null);
    }
  }

  // ── Main AgentEvent reducer ──────────────────────────────────────────────

  handleEvent(event: AgentEvent): void {
    this.lastUpdateMs = this.now();
    batch(() => {
      switch (event.type) {
        case "session_start":
          this.onSessionStart(event);
          break;
        case "context_usage":
          this.contextUsage.set({ tokensEst: event.tokens_est, limit: event.limit });
          if (event.limit > 0) this.contextLimit.set(event.limit);
          this.step.set(event.step);
          break;
        case "thinking_stream_start":
          this.onThinkingStreamStart(event);
          break;
        case "thinking_delta":
          this.onThinkingDelta(event);
          break;
        case "reasoning_delta":
          this.onReasoningDelta(event);
          break;
        case "thinking_stream_error":
          if (!isInternalComposeStream(event.stream_id)) {
            this.pushEntry({
              kind: "notice",
              id: this.mintId("n"),
              tone: "error",
              text: `Stream error: ${event.message}`,
              at: this.now(),
              settled: signal(true),
            });
          }
          break;
        case "thinking_stream_end":
          this.onThinkingStreamEnd(event);
          break;
        case "thinking":
          this.onThinkingSnapshot(event);
          break;
        case "proposed_cmd":
          this.onProposedCmd(event);
          break;
        case "proposed_ailang":
          this.onProposedAilang(event);
          break;
        case "ailang_check":
          this.onAilangCheck(event);
          break;
        case "obs":
          this.onObs(event);
          break;
        case "tool_calls":
          this.setRunState("tools_wait");
          this.onToolCalls(this.resolveRequestId("tool_calls", event.request_id), event.tool_calls, true);
          break;
        case "tool_results":
          this.onToolResults(this.resolveRequestId("tool_results", event.request_id), event.phase, event.results);
          break;
        case "native_tool_calls":
          this.setRunState("tools_run");
          this.onToolCalls(this.resolveRequestId("native_tool_calls", event.request_id), event.tool_calls, false);
          break;
        case "native_tool_results":
          this.onNativeToolResults(this.resolveRequestId("native_tool_results", event.request_id), event.results);
          break;
        case "v2_tool_dispatch_start":
          this.setRunState("tools_run");
          this.step.set(event.step);
          break;
        case "v2_tool_dispatch_complete":
          this.step.set(event.step);
          break;
        case "scratchpad_result":
          if (this.scratchpadActive()) this.onScratchpadResult(event);
          break;
        case "compose_start":
          this.onComposeStart(event);
          break;
        case "compose_author_delta":
          this.onComposeAuthorDelta(event);
          break;
        case "compose_author_error":
          this.onComposeAuthorError(event);
          break;
        case "compose_author_tool_call":
          this.onComposeAuthorToolCall(event);
          break;
        case "compose_author_tool_result":
          this.onComposeAuthorToolResult(event);
          break;
        case "compose_author_ledger_snapshot":
          this.onComposeAuthorLedger(event);
          break;
        case "compose_snippet":
          this.onComposeSnippet(event);
          break;
        case "compose_check":
          this.onComposeCheck(event);
          break;
        case "compose_retry":
          this.onComposeRetry(event);
          break;
        case "compose_exec":
          this.onComposeExec(event);
          break;
        case "compose_claimcheck_informalize_delta":
          this.onComposeClaimcheckInformalizeDelta(event);
          break;
        case "compose_claimcheck_informalize_result":
          this.onComposeClaimcheckInformalizeResult(event);
          break;
        case "compose_claimcheck_compare_delta":
          this.onComposeClaimcheckCompareDelta(event);
          break;
        case "compose_claimcheck_compare_result":
          this.onComposeClaimcheckCompareResult(event);
          break;
        case "compose_summary_delta":
          this.onComposeSummaryDelta(event);
          break;
        case "compose_result":
          this.onComposeResult(event);
          break;
        case "done":
          this.onDone(event);
          break;
        case "warning":
          this.pushEntry({
            kind: "notice",
            id: this.mintId("n"),
            tone: "warning",
            title: "Warning",
            text: event.message,
            at: this.now(),
            settled: signal(true),
          });
          break;
        case "error":
          this.composeFooterStatus.set("");
          this.toolBatchProgress.set(null);
          this.settleRunningWaits("error");
          this.setRunState("error");
          this.taskDone.set(true);
          this.pushEntry({
            kind: "notice",
            id: this.mintId("n"),
            tone: "error",
            title: "Error",
            text: event.message,
            at: this.now(),
            settled: signal(true),
          });
          break;
        case "run_suspended":
          this.composeFooterStatus.set("");
          this.toolBatchProgress.set(null);
          this.setRunState("suspended");
          this.taskDone.set(true);
          this.pushEntry({
            kind: "notice",
            id: this.mintId("n"),
            tone: "warning",
            title: "Run suspended",
            text: `${event.reason} at step ${event.step}. Send a message ("continue") to resume this run with its history.`,
            at: this.now(),
            settled: signal(true),
          });
          break;
        case "session_resumed":
          this.resumePending = true;
          this.resumeSeedMessages = null;
          if (this.runState() === "resuming") this.setRunState("thinking");
          break;
        case "history_seeded":
          if (this.resumePending && this.resumeSeedMessages === null) {
            this.resumeSeedMessages = Array.isArray(event.messages) ? event.messages : [];
          }
          break;
        case "session_resume_view":
          this.onSessionResumeView(event);
          break;
        case "session_resume_refused":
          this.resumePending = false;
          this.resumeSeedMessages = null;
          this.pushEntry({
            kind: "notice",
            id: this.mintId("n"),
            tone: "error",
            title: `Resume refused (${event.refusal})`,
            text: `${event.message} The next prompt starts a fresh run in this session.`,
            at: this.now(),
            settled: signal(true),
          });
          break;
        case "park_entered":
          this.trackWaits(event.request_id, event.waits);
          this.setRunState("parked");
          break;
        case "wake_request":
          this.trackWaits(event.request_id, event.waits);
          this.setRunState("parked");
          break;
        case "wake_received":
          this.onWakeReceived(event);
          break;
        case "history_appended":
        case "history_replaced":
        case "state_delta":
          break;
        case "context_limit_resolved":
          if (typeof event.context_limit === "number" && event.context_limit > 0) {
            this.contextLimit.set(event.context_limit);
          }
          break;
      }
    });
  }

  // ── Per-event handlers ───────────────────────────────────────────────────

  private onSessionStart(event: Extract<AgentEvent, { type: "session_start" }>): void {
    this.composeFooterStatus.set("");
    this.toolBatchProgress.set(null);
    if (!this.taskDone() && !this.awaitingTask()) {
      this.setRunState("thinking");
    } else {
      this.setRunState("idle");
    }
    if (event.model) {
      this.model.set(event.model);
      if (this.contextLimit() <= 0) {
        const limit = resolveCatalogContextLimit(event.model, this.env as NodeJS.ProcessEnv);
        if (limit > 0) this.contextLimit.set(limit);
      }
    }
    if (typeof event.config_profile === "string" && event.config_profile.trim() !== "") {
      this.profile.set(event.config_profile);
    }
    if (event.ailangBuilt && event.ailangBuilt !== "unknown") this.ailangVersion.set(event.ailangBuilt);
    if (Array.isArray(event.loaded_extensions)) {
      this.loadedExtensions.set(event.loaded_extensions);
      this.scratchpadActive.set(hasScratchpadExtension(event.loaded_extensions));
    }
  }

  private onThinkingStreamStart(event: Extract<AgentEvent, { type: "thinking_stream_start" }>): void {
    if (isInternalComposeStream(event.stream_id)) return;
    this.setRunState("thinking");
    this.step.set(event.step);
    this.streamedSteps.add(event.step);
    this.settlePriorOpenEntries();
    const reply: Extract<TranscriptEntry, { kind: "reply" }> = {
      kind: "reply",
      id: this.mintId("r"),
      step: event.step,
      streamId: event.stream_id,
      thoughts: signal<ThoughtEntry[]>([]),
      text: signal(""),
      streaming: signal(true),
      interrupted: signal(false),
      at: this.now(),
      settled: signal(false),
    };
    this.pushEntry(reply);
    this.streamBuffers.set(event.stream_id, {
      step: event.step,
      raw: "",
      lastSeq: -1,
      reply,
    });
  }

  private onThinkingDelta(event: Extract<AgentEvent, { type: "thinking_delta" }>): void {
    if (isInternalComposeStream(event.stream_id)) {
      this.applyInternalComposeDelta(event.stream_id, event.text_delta);
      return;
    }
    const buf = this.streamBuffers.get(event.stream_id);
    if (!buf) return;
    if (event.seq !== 0 && event.seq <= buf.lastSeq) return;
    if (event.seq > buf.lastSeq) buf.lastSeq = event.seq;
    buf.raw += event.text_delta;
    if (buf.raw.length > STREAM_TEXT_MAX_BYTES) {
      buf.raw = buf.raw.slice(-STREAM_TEXT_MAX_BYTES);
    }
    this.step.set(event.step);
    this.syncPlannedToolsFromStream(buf.step, buf.raw);

    // Live <thinking> tag extraction
    const openTagIdx = buf.raw.indexOf("<thinking>");
    if (openTagIdx >= 0) {
      const closeTagIdx = buf.raw.indexOf("</thinking>", openTagIdx + 10);
      const thinkBody = closeTagIdx >= 0
        ? buf.raw.slice(openTagIdx + 10, closeTagIdx)
        : buf.raw.slice(openTagIdx + 10);
      if (!buf.tagThought) {
        const thought = this.createThought("think", buf.step, thinkBody, closeTagIdx < 0);
        buf.tagThought = thought;
        buf.reply.thoughts.set([...buf.reply.thoughts(), thought]);
      } else {
        buf.tagThought.text.set(thinkBody);
        if (closeTagIdx >= 0 && buf.tagThought.live()) {
          buf.tagThought.live.set(false);
          buf.tagThought.tookMs.set(this.now() - buf.tagThought.startedAt);
        }
      }
    }

    if (!this.finalOnly) {
      const visible = stripToolJsonBlocks(stripThinkBlocksForLive(buf.raw));
      buf.reply.text.set(visible);
    }
  }

  private onReasoningDelta(event: Extract<AgentEvent, { type: "reasoning_delta" }>): void {
    if (isInternalComposeStream(event.stream_id)) return;
    const buf = this.streamBuffers.get(event.stream_id);
    if (!buf) return;
    this.step.set(event.step);
    if (!buf.reasonThought) {
      const thought = this.createThought("reason", buf.step, event.text_delta, true);
      buf.reasonThought = thought;
      buf.reply.thoughts.set([...buf.reply.thoughts(), thought]);
    } else {
      buf.reasonThought.text.set(buf.reasonThought.text() + event.text_delta);
    }
  }

  private onThinkingStreamEnd(event: Extract<AgentEvent, { type: "thinking_stream_end" }>): void {
    if (isInternalComposeStream(event.stream_id)) return;
    if (event.status === "errored") this.setRunState("error");
    const buf = this.streamBuffers.get(event.stream_id);
    if (!buf) return;

    const nowMs = this.now();
    if (buf.reasonThought && buf.reasonThought.live()) {
      buf.reasonThought.live.set(false);
      buf.reasonThought.tookMs.set(nowMs - buf.reasonThought.startedAt);
    }

    const finalVisible = stripToolJsonBlocks(buf.raw).trim();
    const tagged = extractTaggedThinkAnswer(finalVisible);
    const hasPlannedTools = (this.plannedKeysByStep.get(event.step)?.length ?? 0) > 0;
    const preferred = hasPlannedTools ? "" : (tagged?.answer ?? finalVisible);
    const finalText = this.finalOnly ? (tagged?.answer ?? "") : preferred;

    if (hasPlannedTools) {
      const thinkText = (tagged?.think ?? finalVisible).trim();
      if (thinkText) this.finalizeTagThought(buf, thinkText, nowMs);
    } else if (tagged?.think?.trim()) {
      this.finalizeTagThought(buf, tagged.think.trim(), nowMs);
    } else if (buf.tagThought && buf.tagThought.live()) {
      buf.tagThought.live.set(false);
      buf.tagThought.tookMs.set(nowMs - buf.tagThought.startedAt);
    }

    buf.reply.text.set(finalText);
    buf.reply.streaming.set(false);
    buf.reply.interrupted.set(event.status === "aborted");
    if (!this.finalOnly && finalText.length > 0) {
      this.streamRenderedSteps.add(event.step);
    }

    if (event.status !== "completed") {
      this.pushEntry({
        kind: "notice",
        id: this.mintId("n"),
        tone: event.status === "aborted" ? "muted" : "error",
        text: event.status === "aborted" ? "Stream aborted" : "Stream ended with error",
        at: nowMs,
        settled: signal(true),
      });
    }

    // Drop completely empty replies (e.g. tool-call-only step with no thoughts/prose)
    if (buf.reply.text().trim() === "" && buf.reply.thoughts().length === 0) {
      this.entries.set(this.entries().filter((e) => e.id !== buf.reply.id));
    } else {
      buf.reply.settled.set(true);
    }
    this.streamBuffers.delete(event.stream_id);
  }

  private finalizeTagThought(
    buf: { step: number; reply: Extract<TranscriptEntry, { kind: "reply" }>; tagThought?: ThoughtEntry },
    text: string,
    nowMs: number,
  ): void {
    if (buf.tagThought) {
      buf.tagThought.text.set(text);
      buf.tagThought.live.set(false);
      if (buf.tagThought.tookMs() === undefined) {
        buf.tagThought.tookMs.set(nowMs - buf.tagThought.startedAt);
      }
    } else {
      const thought = this.createThought("think", buf.step, text, false);
      buf.tagThought = thought;
      buf.reply.thoughts.set([...buf.reply.thoughts(), thought]);
    }
  }

  private createThought(kind: "reason" | "think", step: number, text: string, live: boolean): ThoughtEntry {
    const entry: ThoughtEntry = {
      id: this.mintId(kind === "reason" ? "thR" : "thT"),
      kind,
      step,
      text: signal(text),
      live: signal(live),
      collapsed: signal(false),
      startedAt: this.now(),
      tookMs: signal<number | undefined>(live ? undefined : 0),
    };
    this.allThoughts.push(entry);
    return entry;
  }

  private onThinkingSnapshot(event: Extract<AgentEvent, { type: "thinking" }>): void {
    this.setRunState("thinking");
    this.step.set(event.step);
    if (!shouldRenderThinkingAfterStream(this.streamedSteps, event.step)) return;

    const thoughts: ThoughtEntry[] = [];
    let answer = "";
    if (event.think !== undefined || event.answer !== undefined) {
      const thinkContent = stripToolJsonBlocks(event.think ?? "").trim();
      if (thinkContent) thoughts.push(this.createThought("think", event.step, thinkContent, false));
      answer = stripToolJsonBlocks(event.answer ?? "").trim();
    } else {
      answer = stripToolJsonBlocks(event.text).trim();
    }
    if (!answer && thoughts.length === 0) return;

    this.pushEntry({
      kind: "reply",
      id: this.mintId("r"),
      step: event.step,
      thoughts: signal(thoughts),
      text: signal(answer),
      streaming: signal(false),
      interrupted: signal(false),
      at: this.now(),
      settled: signal(true),
    });
  }

  private onDone(event: Extract<AgentEvent, { type: "done" }>): void {
    if (event.output && event.output.trim()) {
      const visible = stripToolJsonBlocks(event.output).trim();
      const tagged = extractTaggedThinkAnswer(visible);
      if (this.finalOnly) {
        const thoughts = tagged?.think?.trim()
          ? [this.createThought("think", event.step, tagged.think.trim(), false)]
          : [];
        const finalText = (tagged?.answer ?? visible).trim();
        if (finalText || thoughts.length > 0) {
          this.pushEntry({
            kind: "reply",
            id: this.mintId("r"),
            step: event.step,
            thoughts: signal(thoughts),
            text: signal(finalText),
            streaming: signal(false),
            interrupted: signal(false),
            at: this.now(),
            settled: signal(true),
          });
        }
      } else if (!this.streamRenderedSteps.has(event.step)) {
        const text = (tagged?.answer ?? (visible || event.output.trim())).trim();
        if (text) {
          this.pushEntry({
            kind: "reply",
            id: this.mintId("r"),
            step: event.step,
            thoughts: signal([]),
            text: signal(text),
            streaming: signal(false),
            interrupted: signal(false),
            at: this.now(),
            settled: signal(true),
          });
        }
      }
    }
    this.composeFooterStatus.set("");
    this.toolBatchProgress.set(null);
    this.settleRunningWaits("done");
    this.settlePriorOpenEntries();
    this.setRunState("done");
    this.taskDone.set(true);
  }

  private onSessionResumeView(event: Extract<AgentEvent, { type: "session_resume_view" }>): void {
    const messages = this.resumeSeedMessages ?? [];
    const formatted = formatResumedHistory(messages, event);
    for (const raw of messages) {
      if (!raw || typeof raw !== "object") continue;
      const m = raw as Record<string, unknown>;
      const role = typeof m.role === "string" ? m.role : "";
      const content = typeof m.content === "string" ? m.content.trim() : "";
      if (role === "user" && content) {
        this.pushEntry({
          kind: "prompt",
          id: this.mintId("p"),
          text: content.length > 800 ? `${content.slice(0, 799)}…` : content,
          at: this.now(),
          settled: signal(true),
        });
      } else if (role === "assistant" && content) {
        this.pushEntry({
          kind: "reply",
          id: this.mintId("r"),
          step: 0,
          thoughts: signal([]),
          text: signal(content.length > 800 ? `${content.slice(0, 799)}…` : content),
          streaming: signal(false),
          interrupted: signal(false),
          at: this.now(),
          settled: signal(true),
        });
      }
    }
    this.pushEntry({
      kind: "notice",
      id: this.mintId("n"),
      tone: "info",
      title: `Resumed session #${event.resume_count}`,
      text: formatted.marker,
      at: this.now(),
      settled: signal(true),
    });
    this.resumePending = false;
    this.resumeSeedMessages = null;
    this.setRunState("idle");
  }

  // ── Tool calls & results ─────────────────────────────────────────────────

  private resolveRequestId(
    eventType: "tool_calls" | "tool_results" | "native_tool_calls" | "native_tool_results",
    requestId: string | undefined,
  ): string {
    if (typeof requestId === "string" && requestId.trim().length > 0) {
      if (eventType === "tool_calls" || eventType === "tool_results") this.missingDelegatedRequestId = null;
      if (eventType === "native_tool_calls" || eventType === "native_tool_results") this.missingNativeRequestId = null;
      return requestId;
    }
    if (eventType === "tool_calls") {
      const id = `unknown:${++this.unknownRequestCounter}`;
      this.missingDelegatedRequestId = id;
      return id;
    }
    if (eventType === "tool_results") {
      return this.missingDelegatedRequestId ?? this.activeBatchId ?? `unknown:${++this.unknownRequestCounter}`;
    }
    if (eventType === "native_tool_calls") {
      const id = `unknown:${++this.unknownRequestCounter}`;
      this.missingNativeRequestId = id;
      return id;
    }
    return this.missingNativeRequestId ?? `unknown:${++this.unknownRequestCounter}`;
  }

  private normalizeCallId(raw: string | undefined): string {
    if (typeof raw === "string" && raw.trim().length > 0) return raw;
    return `unknown:${++this.unknownToolCounter}`;
  }

  private createToolModel(key: string, call: DelegatedCall, status: ToolModel["status"] extends Signal<infer T> ? T : never, requestId?: string, step?: number): ToolModel {
    const info = classifyToolCall(call);
    const model: ToolModel = {
      id: this.mintId("t"),
      key,
      requestId,
      step,
      toolCallId: this.normalizeCallId(call.id),
      toolName: call.tool ?? "tool",
      tspName: info.tspName,
      title: info.title,
      target: signal(info.target),
      targetKind: info.targetKind,
      command: info.command,
      path: info.path,
      startLine: info.startLine,
      codeContent: info.codeContent,
      codeLang: info.codeLang,
      meta: signal([...info.meta]),
      badges: signal([]),
      status: signal(status),
      startedAt: this.now(),
      tookMs: signal<number | undefined>(undefined),
      exitCode: signal<number | undefined>(undefined),
      note: signal<string | undefined>(undefined),
      stdout: signal(""),
      stderr: signal(""),
      truncated: signal(false),
      diff: signal<ToolModel["diff"] extends Signal<infer D> ? D : never>(null),
      collapsed: signal(!this.globalToolsExpanded()),
      children: signal<ToolModel[]>([]),
    };
    this.toolsByKey.set(key, model);
    return model;
  }

  private syncPlannedToolsFromStream(step: number, text: string): void {
    const snap = extractToolPlanSnapshot(text, TOOL_PLAN_PARSE_MAX_BYTES);
    if (snap.calls.length === 0) return;
    let order = this.plannedKeysByStep.get(step);
    if (!order) {
      order = [];
      this.plannedKeysByStep.set(step, order);
    }
    for (let i = 0; i < snap.calls.length; i++) {
      const call = snap.calls[i]!;
      const identity = canonicalToolIdentity(call, i);
      const key = `${step}:${identity}`;
      const existing = this.toolsByKey.get(key);
      if (existing) {
        const info = classifyToolCall(call);
        if (info.target) existing.target.set(info.target);
        continue;
      }
      const model = this.createToolModel(key, call, "pending", undefined, step);
      order.push(key);
      this.pushEntry({ kind: "tool", id: model.id, tool: model, settled: signal(false) });
    }
  }

  private onToolCalls(requestId: string, calls: DelegatedCall[], trackBatch: boolean): void {
    const step = stepFromRequestId(requestId);
    const plannedOrder = step !== null ? this.plannedKeysByStep.get(step) : undefined;
    const keys: string[] = [];

    if (plannedOrder && plannedOrder.length > 0) {
      this.requestsUsingPlanned.add(requestId);
      const seenPlanned = new Set<string>();
      for (let i = 0; i < calls.length; i++) {
        const call = calls[i]!;
        const callId = this.normalizeCallId(call.id);
        const runtimeKey = `${requestId}:${callId}`;
        const identity = canonicalToolIdentity(call, i);
        const plannedKey = `${step}:${identity}`;
        const existing = this.toolsByKey.get(plannedKey);
        if (existing) {
          this.runtimeToPlannedKey.set(runtimeKey, plannedKey);
          existing.status.set(trackBatch ? "pending" : "running");
          seenPlanned.add(plannedKey);
          keys.push(plannedKey);
        } else {
          const model = this.createToolModel(runtimeKey, call, trackBatch ? "pending" : "running", requestId, step ?? undefined);
          this.runtimeToPlannedKey.set(runtimeKey, runtimeKey);
          keys.push(runtimeKey);
          this.pushEntry({ kind: "tool", id: model.id, tool: model, settled: signal(false) });
        }
      }
      for (const pk of plannedOrder) {
        const entry = this.toolsByKey.get(pk);
        if (entry && entry.status() === "pending" && !seenPlanned.has(pk)) {
          entry.status.set("cancelled");
          entry.note.set("filtered");
        }
      }
    } else {
      const groupReads = shouldGroupReadFileCalls(calls);
      let readGroup: ToolModel | undefined;
      if (groupReads) {
        const readCount = calls.filter((c) => c.tool === "ReadFile").length;
        const groupKey = `${requestId}:ReadFileGroup`;
        readGroup = this.toolsByKey.get(groupKey);
        if (!readGroup) {
          readGroup = {
            id: this.mintId("tg"),
            key: groupKey,
            requestId,
            toolCallId: "ReadFileGroup",
            toolName: "ReadFile",
            tspName: "read",
            title: "Read",
            target: signal(`${readCount} files`),
            targetKind: "text",
            meta: signal([`0/${readCount}`]),
            badges: signal([]),
            status: signal(trackBatch ? "pending" : "running"),
            startedAt: this.now(),
            tookMs: signal<number | undefined>(undefined),
            exitCode: signal<number | undefined>(undefined),
            note: signal<string | undefined>(undefined),
            stdout: signal(""),
            stderr: signal(""),
            truncated: signal(false),
            diff: signal(null),
            collapsed: signal(false),
            children: signal<ToolModel[]>([]),
          };
          this.toolsByKey.set(groupKey, readGroup);
          this.pushEntry({ kind: "tool", id: readGroup.id, tool: readGroup, settled: signal(false) });
        }
      }

      for (const call of calls) {
        const callId = this.normalizeCallId(call.id);
        const key = `${requestId}:${callId}`;
        keys.push(key);
        const existing = this.toolsByKey.get(key);
        if (existing) {
          existing.status.set(trackBatch ? "pending" : "running");
          continue;
        }
        const model = this.createToolModel(key, call, trackBatch ? "pending" : "running", requestId, step ?? undefined);
        if (readGroup && call.tool === "ReadFile") {
          readGroup.children.set([...readGroup.children(), model]);
        } else {
          this.pushEntry({ kind: "tool", id: model.id, tool: model, settled: signal(false) });
        }
      }
    }

    if (trackBatch) {
      this.activeBatchId = requestId;
      this.toolBatches.set(requestId, { total: calls.length, done: 0, failed: 0, seen: new Set(), keys });
      this.toolBatchProgress.set({ done: 0, total: calls.length, failed: 0 });
    }
  }

  private applySingleToolResult(key: string, exitCode: number, stdout: string, stderr: string, truncated: boolean): void {
    const plannedKey = this.runtimeToPlannedKey.get(key);
    const targetKey = plannedKey ?? key;
    let model = this.toolsByKey.get(targetKey);
    if (!model) {
      model = this.createToolModel(targetKey, { id: targetKey, tool: "tool" }, exitCode === 0 ? "done" : "error");
      this.pushEntry({ kind: "tool", id: model.id, tool: model, settled: signal(false) });
    }
    const ok = exitCode === 0;
    model.status.set(ok ? "done" : "error");
    model.tookMs.set(this.now() - model.startedAt);
    model.exitCode.set(exitCode);
    model.stdout.set(stdout);
    model.stderr.set(stderr);
    model.truncated.set(truncated);
    if (truncated) model.note.set("truncated");

    if (isEditToolName(model.toolName)) {
      const diff = parseUnifiedDiffOutput(stdout);
      if (diff) {
        model.diff.set(diff);
        model.meta.set([formatDiffMetaStat(diff.additions, diff.deletions)]);
      }
    }
  }

  private refreshReadGroup(requestId: string): void {
    const group = this.toolsByKey.get(`${requestId}:ReadFileGroup`);
    if (!group) return;
    const kids = group.children();
    const total = kids.length;
    const done = kids.filter((k) => k.status() === "done").length;
    const failed = kids.filter((k) => k.status() === "error").length;
    group.meta.set([`${done + failed}/${total}`]);
    if (done + failed >= total) {
      group.status.set(failed > 0 ? "error" : "done");
      group.tookMs.set(this.now() - group.startedAt);
    }
  }

  private onToolResults(requestId: string, phase: "running" | "progress" | "done", results: DelegatedResult[]): void {
    const batchRec = this.toolBatches.get(requestId);
    if (phase === "running") {
      this.setRunState("tools_run");
      for (const k of batchRec?.keys ?? []) {
        const m = this.toolsByKey.get(k);
        if (m && m.status() === "pending") m.status.set("running");
      }
      return;
    }

    for (const r of results) {
      const callId = this.normalizeCallId(r.tool_call_id);
      const key = `${requestId}:${callId}`;
      this.applySingleToolResult(key, r.exit_code, r.stdout, r.stderr, r.truncated);
      if (batchRec && !batchRec.seen.has(callId)) {
        batchRec.seen.add(callId);
        if (r.exit_code === 0) batchRec.done += 1;
        else batchRec.failed += 1;
      }
    }

    if (batchRec) {
      this.toolBatchProgress.set({ done: batchRec.done, total: batchRec.total, failed: batchRec.failed });
    }
    this.refreshReadGroup(requestId);

    if (phase === "done") {
      this.toolBatchProgress.set(null);
      if (this.activeBatchId === requestId) this.activeBatchId = null;
      this.setRunState("thinking");
    }
  }

  private extractNativeResultStreams(r: NativeToolResult): { stdout: string; stderr: string; truncated: boolean } {
    const payload = r.payload;
    let stdout = r.stdout ?? "";
    let stderr = r.stderr ?? "";
    const truncated = Boolean(r.truncated || payload?.truncated === true);

    if (stdout.length === 0 && payload && typeof payload === "object") {
      if (typeof payload.diff === "string" && payload.diff.trim().length > 0) {
        stdout = payload.diff;
      } else if (typeof payload.content === "string" && payload.content.length > 0) {
        stdout = payload.content;
      } else if (Array.isArray(payload.matches) && payload.matches.length > 0) {
        const lines: string[] = [];
        for (const m of payload.matches) {
          if (!m || typeof m !== "object") continue;
          const rec = m as Record<string, unknown>;
          const p = typeof rec.path === "string" ? rec.path : "";
          const ln = typeof rec.line === "number" ? `:${rec.line}` : "";
          const txt = typeof rec.text === "string" ? rec.text : "";
          if (p || txt) lines.push(`${p}${ln}${p && txt ? ": " : ""}${txt}`);
        }
        stdout = lines.join("\n");
      } else if (typeof payload.stdout === "string" && payload.stdout.length > 0) {
        stdout = payload.stdout;
      }
    }

    if (stderr.length === 0 && payload && typeof payload === "object") {
      if (typeof payload.stderr === "string" && payload.stderr.length > 0) {
        stderr = payload.stderr;
      } else if (payload.error === true && typeof payload.message === "string" && payload.message.length > 0) {
        stderr = payload.message;
      }
    }

    return { stdout, stderr, truncated };
  }

  private onNativeToolResults(requestId: string, results: NativeToolResult[]): void {
    for (const r of results) {
      const callId = this.normalizeCallId(r.tool_call_id);
      const key = `${requestId}:${callId}`;
      const { stdout, stderr, truncated } = this.extractNativeResultStreams(r);
      this.applySingleToolResult(key, r.exit_code, stdout, stderr, truncated);
    }
    this.refreshReadGroup(requestId);
  }

  private onProposedCmd(event: Extract<AgentEvent, { type: "proposed_cmd" }>): void {
    const key = `proposed_cmd:${event.step}:${this.nextId}`;
    const model = this.createToolModel(key, { id: key, tool: "BashExec", exec: { cmd: event.cmd } }, "running", undefined, event.step);
    this.pushEntry({ kind: "tool", id: model.id, tool: model, settled: signal(false) });
  }

  private onProposedAilang(event: Extract<AgentEvent, { type: "proposed_ailang" }>): void {
    const key = `proposed_ailang:${event.step}`;
    const model: ToolModel = {
      id: this.mintId("t"),
      key,
      step: event.step,
      toolCallId: key,
      toolName: "AILANG",
      tspName: "eval",
      title: "AILANG",
      target: signal(`step ${event.step}`),
      targetKind: "text",
      codeContent: event.code,
      codeLang: "ailang",
      meta: signal([`${event.code.split("\n").length} lines`]),
      badges: signal([]),
      status: signal("running"),
      startedAt: this.now(),
      tookMs: signal<number | undefined>(undefined),
      exitCode: signal<number | undefined>(undefined),
      note: signal<string | undefined>(undefined),
      stdout: signal(""),
      stderr: signal(""),
      truncated: signal(false),
      diff: signal(null),
      collapsed: signal(false),
      children: signal([]),
    };
    this.toolsByKey.set(key, model);
    this.pushEntry({ kind: "tool", id: model.id, tool: model, settled: signal(false) });
  }

  private onAilangCheck(event: Extract<AgentEvent, { type: "ailang_check" }>): void {
    const model = this.toolsByKey.get(`proposed_ailang:${event.step}`);
    if (!model) return;
    model.status.set(event.passed ? "done" : "error");
    model.tookMs.set(this.now() - model.startedAt);
    model.badges.set([
      {
        text: event.passed ? "check passed" : `check failed (${event.attempt}/${event.max_attempts})`,
        tone: event.passed ? "success" : "error",
      },
    ]);
    if (!event.passed && event.errors) model.stderr.set(event.errors);
  }

  private onObs(event: Extract<AgentEvent, { type: "obs" }>): void {
    const key = `obs:${event.step}:${this.nextId}`;
    const model = this.createToolModel(
      key,
      { id: key, tool: "BashExec", exec: { cmd: event.cmd } },
      event.exit_code === 0 ? "done" : "error",
      undefined,
      event.step,
    );
    model.exitCode.set(event.exit_code);
    model.stdout.set(event.stdout);
    model.stderr.set(event.stderr);
    model.tookMs.set(0);
    this.pushEntry({ kind: "tool", id: model.id, tool: model, settled: signal(true) });
  }

  // ── Scratchpad ───────────────────────────────────────────────────────────

  private onScratchpadResult(event: Extract<AgentEvent, { type: "scratchpad_result" }>): void {
    const cells = parseScratchpadCellsJson(event.cells_json);
    if (!cells || cells.length === 0) return;

    const views: ScratchpadCellView[] = cells.map((cell) => {
      const images: ScratchpadImageView[] = [];
      for (const display of cell.displays) {
        if (display.type !== "image") continue;
        const mime = display.mime ?? "image/png";
        const blob = this.registerImage(display.data, mime, this.cwd);
        const rec = display.data && typeof display.data === "object" ? (display.data as Record<string, unknown>) : null;
        const fileLabel = typeof rec?.path === "string" ? rec.path : `${mime}`;
        images.push({
          title: cell.title || `Cell ${cell.index + 1}`,
          mime,
          blob,
          fallbackLabel: `[image: ${fileLabel}]`,
        });
      }
      return { cell, images };
    });

    const key = `${event.request_id}:${event.tool_call_id}`;
    const existing = this.scratchpadsByKey.get(key);
    if (existing) {
      existing.cells.set(views);
      if (shouldExpandScratchpadCard(cells)) existing.expanded.set(true);
      this.selectedScratchpadIdx = this.scratchpadOrder.indexOf(key);
      this.selectedComposeIdx = -1;
      return;
    }

    // Replace any generic scratchpad tool row created before scratchpad_result arrived
    const staleTool = this.toolsByKey.get(key);
    if (staleTool) {
      this.entries.set(this.entries().filter((e) => e.id !== staleTool.id));
      this.toolsByKey.delete(key);
    }

    const entry: Extract<TranscriptEntry, { kind: "scratchpad" }> = {
      kind: "scratchpad",
      id: this.mintId("sp"),
      key,
      toolCallId: event.tool_call_id,
      requestId: event.request_id,
      step: event.step,
      cells: signal(views),
      expanded: signal(shouldExpandScratchpadCard(cells)),
      at: this.now(),
      settled: signal(false),
    };
    this.scratchpadsByKey.set(key, entry);
    this.scratchpadOrder.push(key);
    this.selectedScratchpadIdx = this.scratchpadOrder.length - 1;
    this.selectedComposeIdx = -1;
    this.pushEntry(entry);
  }

  // ── Compose subagents ────────────────────────────────────────────────────

  private ensureComposeAttempt(composeId: string, attempt: number): ComposeAttemptView | null {
    const map = this.composeAttemptMap.get(composeId);
    if (!map) return null;
    let entry = map.get(attempt);
    if (!entry) {
      entry = { attempt, snippet: "", authorDelta: "", authorToolCalls: [], authorToolResults: [] };
      map.set(attempt, entry);
    }
    return entry;
  }

  private flushComposeAttempts(composeId: string): void {
    const model = this.composeById.get(composeId);
    const map = this.composeAttemptMap.get(composeId);
    if (!model || !map) return;
    const sorted = Array.from(map.values())
      .sort((a, b) => a.attempt - b.attempt)
      .map((a) => ({ ...a, authorToolCalls: [...a.authorToolCalls], authorToolResults: [...a.authorToolResults] }));
    model.attempts.set(sorted);
  }

  private pushComposeSpan(composeId: string, label: string, state: TapeSpan["state"] = "run"): void {
    let spans = this.composeSpans.get(composeId);
    if (!spans) {
      spans = [];
      this.composeSpans.set(composeId, spans);
    }
    const nowMs = this.now();
    const prev = spans.at(-1);
    if (prev && prev.t1 === undefined) {
      prev.t1 = nowMs;
      if (prev.state === "run") prev.state = "ok";
    }
    spans.push({ t0: nowMs, state, label });
  }

  private onComposeStart(event: Extract<AgentEvent, { type: "compose_start" }>): void {
    const model: ComposeModel = {
      id: this.mintId("cmp"),
      composeId: event.compose_id,
      step: event.step,
      intent: event.intent,
      intentKind: event.intent_kind,
      claimcheckEnabled: event.claimcheck_enabled === true,
      model: event.model,
      maxAttempts: event.max_attempts,
      startedAt: this.now(),
      finishedAt: signal<number | undefined>(undefined),
      phase: signal(`attempt 1/${event.max_attempts} · authoring…`),
      attempts: signal<ComposeAttemptView[]>([]),
      summary: signal(""),
      exitCode: signal<number | undefined>(undefined),
      resultAttempts: signal<number | undefined>(undefined),
      truncated: signal(false),
      sf5: signal<Sf5Summary | null>(null),
      expanded: signal(true),
    };
    this.composeById.set(event.compose_id, model);
    this.composeAttemptMap.set(event.compose_id, new Map());
    this.composeOrder.push(event.compose_id);
    this.selectedComposeIdx = this.composeOrder.length - 1;
    this.selectedScratchpadIdx = -1;
    this.pushComposeSpan(event.compose_id, `Author attempt 1`);
    this.composeFooterStatus.set(`compose · ${event.compose_id} · attempt 1/${event.max_attempts} · authoring…`);
    this.pushEntry({ kind: "compose", id: model.id, compose: model, settled: signal(false) });
  }

  private applyInternalComposeDelta(streamId: string, delta: string): void {
    const info = parseInternalComposeStream(streamId);
    if (!info) return;
    const model = this.composeById.get(info.composeId);
    if (!model) return;
    const attempt = this.ensureComposeAttempt(info.composeId, info.attempt);
    if (!attempt) return;
    if (info.phase === "author") {
      attempt.authorDelta += delta;
      attempt.authorStreamSeen = true;
      model.phase.set(`attempt ${info.attempt}/${model.maxAttempts} · authoring…`);
    } else if (info.phase === "summary") {
      model.summary.set(model.summary() + delta);
      model.phase.set("summarizing…");
    } else if (info.phase === "claimcheck_informalize") {
      attempt.claimcheckInformalizeDelta = (attempt.claimcheckInformalizeDelta ?? "") + delta;
      model.phase.set(`attempt ${info.attempt}/${model.maxAttempts} · claimcheck pass 1…`);
    } else {
      attempt.claimcheckCompareDelta = (attempt.claimcheckCompareDelta ?? "") + delta;
      model.phase.set(`attempt ${info.attempt}/${model.maxAttempts} · claimcheck pass 2…`);
    }
    this.flushComposeAttempts(info.composeId);
  }

  private onComposeAuthorDelta(event: Extract<AgentEvent, { type: "compose_author_delta" }>): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.authorDelta = attempt.authorStreamSeen
      ? mergeSnapshotWithStream(attempt.authorDelta, event.delta)
      : attempt.authorDelta + event.delta;
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · authoring…`);
    this.composeFooterStatus.set(`compose · ${event.compose_id} · attempt ${event.attempt}/${model.maxAttempts} · authoring…`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeAuthorError(event: Extract<AgentEvent, { type: "compose_author_error" }>): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.authorError = `${event.mode ?? "unknown"}: ${event.error}`;
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · author error`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeAuthorToolCall(event: Extract<AgentEvent, { type: "compose_author_tool_call" }>): void {
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!attempt) return;
    attempt.authorToolCalls.push(`${event.tool} ${String(event.args ?? "").slice(0, 140)}`.trim());
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeAuthorToolResult(event: Extract<AgentEvent, { type: "compose_author_tool_result" }>): void {
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!attempt) return;
    attempt.authorToolResults.push(
      `${event.tool} ${event.ok ? "ok" : "error"} (${event.bytes ?? 0}B) ${String(event.excerpt ?? "").slice(0, 120)}`.trim(),
    );
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeAuthorLedger(event: Extract<AgentEvent, { type: "compose_author_ledger_snapshot" }>): void {
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!attempt) return;
    attempt.authorLedgerSnapshot = `entries=${event.entries ?? 0} budget=${event.budget_used ?? 0}/${event.budget_cap ?? 0}`;
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeSnippet(event: Extract<AgentEvent, { type: "compose_snippet" }>): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.snippet = event.code;
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · checking…`);
    this.pushComposeSpan(event.compose_id, `Check attempt ${event.attempt}`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeCheck(event: Extract<AgentEvent, { type: "compose_check" }>): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.checkPassed = event.passed;
    attempt.checkErrors = event.errors ?? "";
    model.phase.set(
      event.passed
        ? `attempt ${event.attempt}/${model.maxAttempts} · executing…`
        : `attempt ${event.attempt}/${model.maxAttempts} · check failed`,
    );
    this.pushComposeSpan(
      event.compose_id,
      event.passed ? `Execute attempt ${event.attempt}` : `Check failed attempt ${event.attempt}`,
      event.passed ? "run" : "err",
    );
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeRetry(event: Extract<AgentEvent, { type: "compose_retry" }>): void {
    const model = this.composeById.get(event.compose_id);
    const prev = this.ensureComposeAttempt(event.compose_id, Math.max(1, event.attempt - 1));
    if (!model || !prev) return;
    prev.retryReason = event.reason;
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · retrying…`);
    this.pushComposeSpan(event.compose_id, `Author attempt ${event.attempt}`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeExec(event: Extract<AgentEvent, { type: "compose_exec" }>): void {
    const model = this.composeById.get(event.compose_id);
    const map = this.composeAttemptMap.get(event.compose_id);
    if (!model || !map) return;
    const latestNum = map.size > 0 ? Math.max(...map.keys()) : 1;
    const attempt = this.ensureComposeAttempt(event.compose_id, latestNum);
    if (!attempt) return;
    attempt.stdout = event.stdout;
    attempt.stderr = event.stderr;
    attempt.exitCode = event.exit_code;
    model.phase.set("summarizing…");
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeClaimcheckInformalizeDelta(
    event: Extract<AgentEvent, { type: "compose_claimcheck_informalize_delta" }>,
  ): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.claimcheckInformalizeDelta = mergeSnapshotWithStream(attempt.claimcheckInformalizeDelta ?? "", event.delta);
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · claimcheck pass 1…`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeClaimcheckInformalizeResult(
    event: Extract<AgentEvent, { type: "compose_claimcheck_informalize_result" }>,
  ): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.claimcheckInformalization = event.informalization;
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · claimcheck pass 2…`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeClaimcheckCompareDelta(
    event: Extract<AgentEvent, { type: "compose_claimcheck_compare_delta" }>,
  ): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.claimcheckCompareDelta = mergeSnapshotWithStream(attempt.claimcheckCompareDelta ?? "", event.delta);
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · claimcheck pass 2…`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeClaimcheckCompareResult(
    event: Extract<AgentEvent, { type: "compose_claimcheck_compare_result" }>,
  ): void {
    const model = this.composeById.get(event.compose_id);
    const attempt = this.ensureComposeAttempt(event.compose_id, event.attempt);
    if (!model || !attempt) return;
    attempt.claimcheckVerdict = event.verdict;
    attempt.claimcheckConfidence = event.confidence;
    attempt.claimcheckReason = event.reason;
    if ((event.informalization ?? "").trim() !== "") attempt.claimcheckInformalization = event.informalization;
    model.phase.set(`attempt ${event.attempt}/${model.maxAttempts} · claimcheck ${event.verdict}`);
    this.flushComposeAttempts(event.compose_id);
  }

  private onComposeSummaryDelta(event: Extract<AgentEvent, { type: "compose_summary_delta" }>): void {
    const model = this.composeById.get(event.compose_id);
    if (!model) return;
    model.summary.set(mergeSnapshotWithStream(model.summary(), event.delta));
    model.phase.set("summarizing…");
  }

  private onComposeResult(event: Extract<AgentEvent, { type: "compose_result" }>): void {
    const model = this.composeById.get(event.compose_id);
    if (!model) return;
    const nowMs = this.now();
    model.summary.set(event.summary);
    model.exitCode.set(event.exit_code);
    model.resultAttempts.set(event.attempts);
    model.truncated.set(event.truncated);
    model.sf5.set(extractSf5Summary(event.telemetry_json));
    model.finishedAt.set(nowMs);
    model.phase.set(event.exit_code === 0 ? "done" : `failed (exit ${event.exit_code})`);
    if (this.composeAutoCollapse && !this.composeVerbose) model.expanded.set(false);
    this.composeFooterStatus.set("");

    const spans = this.composeSpans.get(event.compose_id);
    const lastSpan = spans?.at(-1);
    if (lastSpan && lastSpan.t1 === undefined) {
      lastSpan.t1 = nowMs;
      lastSpan.state = event.exit_code === 0 ? "ok" : "err";
    }

    const tookMs = nowMs - model.startedAt;
    const tookStr = tookMs >= 1000 ? `${(tookMs / 1000).toFixed(1)}s` : `${tookMs}ms`;
    const meta = [`${event.attempts} ${event.attempts === 1 ? "attempt" : "attempts"}`, tookStr];
    if (event.exit_code !== 0) meta.push(`exit ${event.exit_code}`);
    const oneLine = (event.summary || model.intent).split("\n").find((l) => l.trim().length > 0) ?? "";

    this.pushEntry({
      kind: "receipt",
      id: this.mintId("rc"),
      ref: `compose:${event.compose_id}`,
      name: event.compose_id,
      status: event.exit_code === 0 ? "done" : "failed",
      verb: event.exit_code === 0 ? "finished" : "failed",
      meta,
      summary: oneLine,
      targetEntryId: model.id,
      settled: signal(true),
    });
  }

  // ── Parked waits (Herdr delegates / timers / operator) ───────────────────

  private trackWaits(requestId: string, waits: readonly WaitDescriptor[]): void {
    const existing = new Map(this.trackedWaits().map((w) => [w.ref, w]));
    const nowMs = this.now();
    for (const w of waits) {
      const kind = waitKind(w);
      const ref = `wait:${requestId}:${w.id}`;
      if (existing.has(ref)) continue;
      let label = w.id;
      if (kind === "delegate") {
        const d = w as DelegateWait;
        label = `${d.delegate_kind}:${d.locator.pane}`;
      } else if (kind === "timer") {
        label = `timer:${w.id}`;
      } else {
        label = "operator";
      }
      existing.set(ref, {
        requestId,
        descriptor: w,
        kind,
        ref,
        label,
        startedAt: nowMs,
        status: "running",
      });
    }
    this.trackedWaits.set(Array.from(existing.values()));
  }

  /** Clear transcript, tray, and per-run bookkeeping for a clean new replay/session. */
  resetSession(): void {
    batch(() => {
      this.entries.set([]);
      this.trackedWaits.set([]);
      this.trayPeekRef.set(null);
      this.tapeOpen.set(false);
      this.picker.set(null);
      this.contextOverlay.set(null);
      this.contextSelectedId.set("systemPrompt");
      this.completion.set(null);
      this.toastMessage.set(null);
      this.contextUsage.set(undefined);
      this.contextLimit.set(0);
      this.memoryLabel.set("");
      this.slowHint.set(null);
      this.composeFooterStatus.set("");
      this.toolBatchProgress.set(null);
      this.step.set(0);
      this.taskDone.set(false);
      this.awaitingTask.set(true);
      this.suspendedChild = undefined;
      this.streamBuffers.clear();
      this.streamedSteps.clear();
      this.streamRenderedSteps.clear();
      this.toolsByKey.clear();
      this.plannedKeysByStep.clear();
      this.runtimeToPlannedKey.clear();
      this.requestsUsingPlanned.clear();
      this.toolBatches.clear();
      this.activeBatchId = null;
      this.scratchpadsByKey.clear();
      this.composeById.clear();
      this.composeSpans.clear();
      this.composeAttemptMap.clear();
      this.composeOrder.length = 0;
      this.scratchpadOrder.length = 0;
      this.selectedComposeIdx = -1;
      this.selectedScratchpadIdx = -1;
      this.allThoughts.length = 0;
      this.selectedThoughtIdx = -1;
      this.resumePending = false;
      this.resumeSeedMessages = null;
      this.missingDelegatedRequestId = null;
      this.missingNativeRequestId = null;
      this.setRunState("idle");
    });
  }

  private settleRunningWaits(reason: string): void {
    const waits = this.trackedWaits();
    if (!waits.some((w) => w.status === "running")) return;
    const nowMs = this.now();
    this.trackedWaits.set(
      waits.map((w) =>
        w.status === "running"
          ? { ...w, finishedAt: nowMs, status: "stopped", outcome: reason, detail: w.detail || `Ended on ${reason}` }
          : w,
      ),
    );
  }

  private onWakeReceived(event: Extract<AgentEvent, { type: "wake_received" }>): void {
    const nowMs = this.now();
    const updated = this.trackedWaits().map((w) => {
      if (w.requestId !== event.request_id) return w;
      if (w.descriptor.id !== event.wait_id && event.wait_id !== "") {
        // Any-of wake semantics: once one wait resolves the park request,
        // sibling waits on the same request_id are superseded.
        if (w.status === "running") {
          return {
            ...w,
            finishedAt: nowMs,
            status: "stopped" as TspTrayStatus,
            outcome: "superseded",
            detail: `Superseded by ${event.wait_id || event.outcome}`,
          };
        }
        return w;
      }
      const status: TspTrayStatus =
        event.outcome === "settled" || event.outcome === "operator_input"
          ? "done"
          : event.outcome === "aborted"
            ? "stopped"
            : "failed";
      return { ...w, finishedAt: nowMs, status, outcome: event.outcome, detail: event.detail };
    });
    this.trackedWaits.set(updated);

    const matched = updated.find((w) => w.requestId === event.request_id && w.descriptor.id === event.wait_id);
    if (matched && matched.kind === "delegate") {
      const tookMs = (matched.finishedAt ?? nowMs) - matched.startedAt;
      const tookStr = tookMs >= 1000 ? `${(tookMs / 1000).toFixed(1)}s` : `${tookMs}ms`;
      this.pushEntry({
        kind: "receipt",
        id: this.mintId("rc"),
        ref: matched.ref,
        name: matched.label,
        status: matched.status === "done" ? "done" : matched.status === "stopped" ? "stopped" : "failed",
        verb: event.outcome,
        meta: [tookStr],
        summary: event.detail || `Wake received (${event.outcome})`,
        targetEntryId: matched.ref,
        settled: signal(true),
      });
    }

    if (event.outcome !== "aborted") {
      this.setRunState("thinking");
    }
  }
}
