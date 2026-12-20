// src/tui/src/ui/store-types.ts
//
// Reactive view-model types owned by MotokoUIStore and rendered by ui/views/*.

import type { Signal } from "@oh-my-pi/pi-tui";
import type { TspTone, TspTrayStatus } from "@oh-my-pi/pi-wire";
import type { AutocompleteItem } from "../commands.js";
import type { ScratchpadCellResult } from "../scratchpad/frames.js";
import type { WaitDescriptor } from "../wake-waiter.js";
import type { ParsedUnifiedDiff, TspTargetKind } from "./helpers/tool-meta.js";
import type { RegisteredImageBlob } from "./blobs.js";

export interface ThoughtEntry {
  readonly id: string;
  readonly kind: "reason" | "think";
  readonly step: number;
  readonly text: Signal<string>;
  readonly live: Signal<boolean>;
  readonly collapsed: Signal<boolean>;
  readonly startedAt: number;
  readonly tookMs: Signal<number | undefined>;
}

export type ToolStatus = "pending" | "running" | "done" | "error" | "cancelled";

export interface ToolModel {
  readonly id: string;
  readonly key: string;
  readonly requestId?: string;
  readonly step?: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly tspName: string;
  readonly title: string;
  readonly target: Signal<string | undefined>;
  readonly targetKind: TspTargetKind;
  readonly command?: string;
  readonly path?: string;
  readonly startLine?: number;
  readonly codeContent?: string;
  readonly codeLang?: string;
  readonly meta: Signal<string[]>;
  readonly badges: Signal<Array<{ text: string; tone?: TspTone; title?: string }>>;
  readonly status: Signal<ToolStatus>;
  readonly startedAt: number;
  readonly tookMs: Signal<number | undefined>;
  readonly exitCode: Signal<number | undefined>;
  readonly note: Signal<string | undefined>;
  readonly stdout: Signal<string>;
  readonly stderr: Signal<string>;
  readonly truncated: Signal<boolean>;
  readonly diff: Signal<ParsedUnifiedDiff | null>;
  readonly collapsed: Signal<boolean>;
  readonly children: Signal<ToolModel[]>;
}

export interface ScratchpadImageView {
  readonly title: string;
  readonly mime: string;
  readonly blob: RegisteredImageBlob | null;
  readonly fallbackLabel: string;
}

export interface ScratchpadCellView {
  readonly cell: ScratchpadCellResult;
  readonly images: readonly ScratchpadImageView[];
}

export interface ComposeAttemptView {
  readonly attempt: number;
  snippet: string;
  authorDelta: string;
  authorStreamSeen?: boolean;
  authorError?: string;
  authorToolCalls: string[];
  authorToolResults: string[];
  authorLedgerSnapshot?: string;
  checkPassed?: boolean;
  checkErrors?: string;
  retryReason?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  claimcheckInformalizeDelta?: string;
  claimcheckInformalization?: string;
  claimcheckCompareDelta?: string;
  claimcheckVerdict?: "confirmed" | "disputed" | "vacuous" | "surprising_restriction" | "inconclusive";
  claimcheckConfidence?: "high" | "low";
  claimcheckReason?: string;
}

export interface Sf5Summary {
  readonly status: "not_run" | "pass" | "issues";
  readonly invocations: number;
  readonly confirmed: number;
  readonly disputed: number;
  readonly vacuous: number;
  readonly narrow: number;
  readonly inconclusive: number;
}

export interface ComposeModel {
  readonly id: string;
  readonly composeId: string;
  readonly step: number;
  readonly intent: string;
  readonly intentKind?: string;
  readonly claimcheckEnabled: boolean;
  readonly model: string;
  readonly maxAttempts: number;
  readonly startedAt: number;
  readonly finishedAt: Signal<number | undefined>;
  readonly phase: Signal<string>;
  readonly attempts: Signal<ComposeAttemptView[]>;
  readonly summary: Signal<string>;
  readonly exitCode: Signal<number | undefined>;
  readonly resultAttempts: Signal<number | undefined>;
  readonly truncated: Signal<boolean>;
  readonly sf5: Signal<Sf5Summary | null>;
  readonly expanded: Signal<boolean>;
}

export type TranscriptEntry =
  | {
      readonly kind: "prompt";
      readonly id: string;
      readonly text: string;
      readonly at: number;
      readonly settled: Signal<boolean>;
    }
  | {
      readonly kind: "reply";
      readonly id: string;
      readonly step: number;
      readonly streamId?: string;
      readonly thoughts: Signal<ThoughtEntry[]>;
      readonly text: Signal<string>;
      readonly streaming: Signal<boolean>;
      readonly interrupted: Signal<boolean>;
      readonly at: number;
      readonly settled: Signal<boolean>;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly tool: ToolModel;
      readonly settled: Signal<boolean>;
    }
  | {
      readonly kind: "scratchpad";
      readonly id: string;
      readonly key: string;
      readonly toolCallId: string;
      readonly requestId: string;
      readonly step: number;
      readonly cells: Signal<ScratchpadCellView[]>;
      readonly expanded: Signal<boolean>;
      readonly at: number;
      readonly settled: Signal<boolean>;
    }
  | {
      readonly kind: "compose";
      readonly id: string;
      readonly compose: ComposeModel;
      readonly settled: Signal<boolean>;
    }
  | {
      readonly kind: "receipt";
      readonly id: string;
      readonly ref: string;
      readonly name: string;
      readonly status: "done" | "failed" | "stopped";
      readonly verb: string;
      readonly meta: readonly string[];
      readonly summary: string;
      readonly targetEntryId: string;
      readonly settled: Signal<boolean>;
    }
  | {
      readonly kind: "notice";
      readonly id: string;
      readonly tone: "info" | "warning" | "error" | "success" | "muted";
      readonly title?: string;
      readonly text: string;
      readonly at: number;
      readonly settled: Signal<boolean>;
    };

export interface TapeSpan {
  readonly t0: number;
  t1?: number;
  state: "run" | "ok" | "err";
  label: string;
}

export interface TrayItemModel {
  readonly ref: string;
  readonly item: "agent" | "job";
  readonly name: string;
  readonly status: TspTrayStatus;
  readonly doingTool: string;
  readonly doingText: string;
  readonly model?: string;
  readonly meta?: string;
  readonly why?: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly toolsCount?: number;
  readonly detailLines: readonly string[];
  readonly spans: readonly TapeSpan[];
  readonly targetEntryId?: string;
}

export interface TrackedWait {
  readonly requestId: string;
  readonly descriptor: WaitDescriptor;
  readonly kind: "delegate" | "operator" | "timer";
  readonly ref: string;
  readonly label: string;
  readonly startedAt: number;
  finishedAt?: number;
  status: TspTrayStatus;
  outcome?: string;
  detail?: string;
}

export interface PickerOption {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly badges?: readonly { text: string; tone?: TspTone }[];
}

export interface PickerState {
  readonly kind: "model" | "profile";
  readonly title: string;
  readonly noun: string;
  readonly items: readonly PickerOption[];
  readonly query: string;
  readonly selectedId: string | null;
  readonly currentId: string | null;
  readonly loading: boolean;
}

export interface CompletionState {
  readonly items: readonly AutocompleteItem[];
  readonly prefix: string;
  readonly selectedIndex: number;
}
