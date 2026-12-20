// src/tui/src/ui/context-breakdown.ts
//
// Pure context-window breakdown calculator for Motoko's /context overlay.
// Mirrors omp's context inspector structure while reflecting Motoko's real
// runtime sources: SYSTEM.md, discovered AGENTS.md files, skills, built-in and
// extension tool schemas, live transcript messages/thoughts/tool calls/outputs,
// and profile compaction thresholds (compaction_ai / compaction_structural).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { TspMeterMark, TspMeterPart } from "@oh-my-pi/pi-wire";
import { loadModelsConfig } from "../models.js";
import { resolveProfileConfigPath } from "../profiles.js";
import type { TranscriptEntry } from "./store-types.js";

export type ContextCategoryId =
  | "systemPrompt"
  | "instructionFiles"
  | "skills"
  | "builtinTools"
  | "extensionTools"
  | "userMessages"
  | "assistantMessages"
  | "assistantThinking"
  | "toolCalls"
  | "toolOutput"
  | "autoCompactBuffer"
  | "freeSpace";

export interface ContextDetailItem {
  readonly label: string;
  readonly detail?: string;
  readonly tokens: number;
}

export interface ContextCategory {
  readonly id: ContextCategoryId;
  readonly label: string;
  readonly kind: "used" | "buffer" | "free";
  /** Token color name understood by Tern's `tokens.rs` & `<meter parts>`. */
  readonly token: string;
  /** Swatch glyph used in the category row (`■`, `▨`, `□`). */
  readonly swatch: string;
  readonly hatch?: boolean;
  /** Reconciled (or estimated) token count for this category. */
  readonly tokens: number;
  /** Fraction of the full context window (0..1), or 0 when window is unknown. */
  readonly share: number;
  /** Optional drilldown entries explaining what lives inside this category. */
  readonly items: readonly ContextDetailItem[];
}

export interface ContextBreakdown {
  readonly model: string;
  readonly profile: string;
  readonly usedTokens: number;
  /** Resolved context window size (0 when unknown or disabled). */
  readonly limitTokens: number;
  readonly limitDisabled: boolean;
  /** Auto-compaction trigger percentage (e.g. 75 for compaction_ai), or null if no compactor. */
  readonly autoCompactPct: number | null;
  readonly compactorName: string | null;
  readonly thresholdTokens: number;
  readonly bufferTokens: number;
  readonly freeTokens: number;
  /** Tokens remaining before auto-compaction triggers (or before limit if no compactor). */
  readonly roomTokens: number;
  /** True when category totals were scaled to match core's authoritative `context_usage`. */
  readonly reconciled: boolean;
  readonly categories: readonly ContextCategory[];
  readonly meterParts: readonly TspMeterPart[];
  readonly meterMarks: readonly TspMeterMark[];
}

export interface ContextBreakdownInput {
  readonly model: string;
  readonly profile: string;
  readonly cwd: string;
  readonly loadedExtensions: readonly string[];
  readonly entries: readonly TranscriptEntry[];
  readonly runtimeTokensEst?: number;
  readonly runtimeLimit?: number;
  readonly env?: NodeJS.ProcessEnv;
  /** Optional static workspace snapshot override (for deterministic unit/DST tests). */
  readonly staticProbe?: StaticContextProbe;
}

export interface StaticContextProbe {
  readonly systemPromptItems: readonly ContextDetailItem[];
  readonly instructionItems: readonly ContextDetailItem[];
  readonly skillItems: readonly ContextDetailItem[];
  readonly profileContextLimit: number | "disabled" | null;
  readonly autoCompactPct: number | null;
  readonly compactorName: string | null;
  readonly catalogLimit: number;
}

/** Match `src/core/context_usage.ail` `estimate_tokens`: ceil(chars / 4). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.floor((text.length + 3) / 4);
}

/** Compact human-readable token formatting matching omp (`0`, `620`, `4.4K`, `11K`, `1M`). */
export function formatCompactTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) {
    const val = n / 1_000_000;
    return `${(val >= 10 ? val.toFixed(0) : val.toFixed(1)).replace(/\.0$/, "")}M`;
  }
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

export function formatExactTokens(tokens: number): string {
  return Math.max(0, Math.round(tokens)).toLocaleString("en-US");
}

export function formatSharePct(tokens: number, limit: number): string {
  if (limit <= 0) return "—";
  return `${((Math.max(0, tokens) / limit) * 100).toFixed(1)}%`;
}

// Built-in Motoko tool schemas from `src/core/tool_catalog.ail` (`tools()`).
// Token counts reflect the serialized JSON name + description + parameter schema.
const BUILTIN_TOOL_ITEMS: readonly ContextDetailItem[] = [
  { label: "ReadFile", detail: "built-in schema", tokens: 85 },
  { label: "WriteFile", detail: "built-in schema", tokens: 80 },
  { label: "EditFile", detail: "built-in schema", tokens: 120 },
  { label: "BashExec", detail: "built-in schema", tokens: 105 },
  { label: "RunTests", detail: "built-in schema", tokens: 85 },
  { label: "Search", detail: "built-in schema", tokens: 95 },
  { label: "MotokoRuntimeStatus", detail: "built-in schema", tokens: 75 },
];

// Tool-providing extensions in `packages/motoko-ext-*` and their approximate
// advertised tool schema sizes. Non-tool hooks (guards/compactors) add 0 tool schema tokens.
const EXTENSION_TOOL_MAP: Readonly<Record<string, readonly ContextDetailItem[]>> = {
  scratchpad: [{ label: "Scratchpad", detail: "extension: scratchpad", tokens: 260 }],
  context_mode: [
    { label: "ContextExecute", detail: "extension: context_mode", tokens: 140 },
    { label: "ContextSearch", detail: "extension: context_mode", tokens: 110 },
  ],
  exa_search: [{ label: "WebSearch", detail: "extension: exa_search", tokens: 115 }],
  herdr: [
    { label: "Delegate", detail: "extension: herdr", tokens: 195 },
    { label: "DelegateCheck", detail: "extension: herdr", tokens: 125 },
  ],
  compose: [{ label: "Compose", detail: "extension: compose", tokens: 240 }],
  skills: [{ label: "Skill", detail: "extension: skills", tokens: 95 }],
  mcp: [{ label: "MCP Tools", detail: "extension: mcp", tokens: 180 }],
  a2a: [{ label: "A2A Delegate", detail: "extension: a2a", tokens: 150 }],
  omnigraph: [{ label: "OmniGraph", detail: "extension: omnigraph", tokens: 160 }],
  agentcli: [{ label: "AgentCLI", detail: "extension: agentcli", tokens: 130 }],
  ailang_tools: [{ label: "AilangCheck / Verify", detail: "extension: ailang_tools", tokens: 145 }],
  microrag: [{ label: "MicroRAG", detail: "extension: microrag", tokens: 115 }],
};

function readFileSafe(filePath: string): string | null {
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size > 2_000_000) return null;
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  const raw = readFileSafe(filePath);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function resolveProfileDir(
  workdir: string,
  profile: string,
  env: NodeJS.ProcessEnv,
): string | null {
  const explicit = (env.MOTOKO_PROFILE_DIR ?? "").trim();
  if (explicit && existsSync(explicit)) return explicit;

  const cfgPath = resolveProfileConfigPath(workdir, profile, env.MOTOKO_REPO ?? "");
  if (cfgPath) return path.dirname(cfgPath);

  const fallbackRepo = path.resolve(workdir, ".motoko", "config", profile);
  if (existsSync(fallbackRepo)) return fallbackRepo;
  return null;
}

/** Lookup `model` in `.motoko/model-catalog.json`, stripping `openrouter/` just like `context_usage.ail`. */
export function resolveCatalogContextLimit(
  model: string,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const m = model.trim();
  if (!m) return 0;
  const { context_limits } = loadModelsConfig(env);
  const direct = context_limits[m];
  if (typeof direct === "number" && direct > 0) return direct;
  if (m.startsWith("openrouter/")) {
    const stripped = context_limits[m.slice("openrouter/".length)];
    if (typeof stripped === "number" && stripped > 0) return stripped;
  }
  return 0;
}

function discoverInstructionFiles(workdir: string): ContextDetailItem[] {
  const found: Array<{ filePath: string; content: string }> = [];
  const seen = new Set<string>();
  let dir = path.resolve(workdir || process.cwd());

  for (let depth = 0; depth < 32; depth++) {
    const candidate = path.join(dir, "AGENTS.md");
    if (!seen.has(candidate)) {
      seen.add(candidate);
      const content = readFileSafe(candidate);
      if (content !== null) {
        found.push({ filePath: candidate, content });
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  // Root-first order matches `src/core/agents_md.ail`.
  found.reverse();
  const absWorkdir = path.resolve(workdir || process.cwd());
  return found.map(({ filePath, content }) => {
    const rel = path.relative(absWorkdir, filePath);
    const display = rel && !rel.startsWith("..") ? rel : filePath;
    return {
      label: display,
      detail: `${content.length.toLocaleString("en-US")} bytes`,
      tokens: estimateTokens(content),
    };
  });
}

function discoverSkillIndexItems(
  workdir: string,
  loadedExtensions: readonly string[],
): ContextDetailItem[] {
  if (!loadedExtensions.includes("skills")) return [];
  const roots = [
    path.join(workdir, ".claude", "skills"),
    path.join(workdir, ".motoko", "skills"),
  ];
  const items: ContextDetailItem[] = [];
  const seen = new Set<string>();

  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || seen.has(entry.name)) continue;
      const skillFile = path.join(root, entry.name, "SKILL.md");
      const content = readFileSafe(skillFile);
      if (content === null) continue;
      seen.add(entry.name);
      // Only the frontmatter/index summary enters the system prompt until loaded.
      const frontmatterMatch = content.match(/^---\s*\n([\s\S]*?)\n---/);
      const indexedText = frontmatterMatch ? frontmatterMatch[1] ?? "" : content.slice(0, 240);
      items.push({
        label: entry.name,
        detail: "skill index",
        tokens: Math.max(12, estimateTokens(indexedText)),
      });
    }
  }
  return items.sort((a, b) => b.tokens - a.tokens);
}

/** Probe disk for SYSTEM.md, AGENTS.md, skills, profile overrides, and compaction threshold. */
export function probeStaticContext(
  workdir: string,
  profile: string,
  model: string,
  loadedExtensions: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): StaticContextProbe {
  const absWorkdir = path.resolve(workdir || process.cwd());
  const profileDir = resolveProfileDir(absWorkdir, profile, env);
  const profileConfig = profileDir ? readJsonSafe(path.join(profileDir, "config.json")) : null;
  const agent =
    profileConfig && typeof profileConfig.agent === "object" && profileConfig.agent !== null
      ? (profileConfig.agent as Record<string, unknown>)
      : null;

  // Profile context limit override
  let profileContextLimit: number | "disabled" | null = null;
  if (agent) {
    if (typeof agent.context_limit === "number" && Number.isFinite(agent.context_limit) && agent.context_limit > 0) {
      profileContextLimit = Math.round(agent.context_limit);
    } else if (agent.context_limit === "disabled") {
      profileContextLimit = "disabled";
    }
  }

  // System prompt file (SYSTEM_MD env -> profile agent.system_prompt -> workdir/SYSTEM.md -> repo/SYSTEM.md)
  const systemPromptItems: ContextDetailItem[] = [];
  const configuredSys =
    (env.SYSTEM_MD ?? "").trim() ||
    (typeof agent?.system_prompt === "string" ? agent.system_prompt.trim() : "");
  const sysCandidates: string[] = [];
  if (configuredSys) {
    sysCandidates.push(path.isAbsolute(configuredSys) ? configuredSys : path.resolve(absWorkdir, configuredSys));
  }
  sysCandidates.push(path.join(absWorkdir, "SYSTEM.md"));
  const repoEnv = (env.MOTOKO_REPO ?? "").trim();
  if (repoEnv) sysCandidates.push(path.join(path.resolve(repoEnv), "SYSTEM.md"));

  for (const candidate of sysCandidates) {
    const content = readFileSafe(candidate);
    if (content !== null) {
      const rel = path.relative(absWorkdir, candidate);
      systemPromptItems.push({
        label: rel && !rel.startsWith("..") ? rel : path.basename(candidate),
        detail: `${content.length.toLocaleString("en-US")} bytes`,
        tokens: estimateTokens(content),
      });
      break;
    }
  }

  // Compaction threshold from profile extensions
  let autoCompactPct: number | null = null;
  let compactorName: string | null = null;
  if (loadedExtensions.includes("compaction_ai")) {
    compactorName = "compaction_ai";
    autoCompactPct = 75; // packages/motoko-ext-compaction-ai/types.ail default
    if (profileDir) {
      const compCfg = readJsonSafe(path.join(profileDir, "compaction_ai.json"));
      const pct = compCfg?.threshold_pct;
      if (typeof pct === "number" && Number.isFinite(pct) && pct >= 1 && pct <= 99) {
        autoCompactPct = Math.round(pct);
      }
    }
  } else if (loadedExtensions.includes("compaction_structural")) {
    compactorName = "compaction_structural";
    autoCompactPct = 70; // packages/motoko-ext-compaction-structural elide_tier_pct default
    if (profileDir) {
      const compCfg = readJsonSafe(path.join(profileDir, "compaction_structural.json"));
      const pct = compCfg?.elide_tier_pct;
      if (typeof pct === "number" && Number.isFinite(pct) && pct >= 1 && pct <= 99) {
        autoCompactPct = Math.round(pct);
      }
    }
  }

  return {
    systemPromptItems,
    instructionItems: discoverInstructionFiles(absWorkdir),
    skillItems: discoverSkillIndexItems(absWorkdir, loadedExtensions),
    profileContextLimit,
    autoCompactPct,
    compactorName,
    catalogLimit: resolveCatalogContextLimit(model, env),
  };
}

function summarizeSnippet(text: string, maxLen = 44): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen - 1)}…`;
}

/** Compute the full context-window breakdown for Motoko's `/context` overlay. */
export function computeContextBreakdown(input: ContextBreakdownInput): ContextBreakdown {
  const env = input.env ?? process.env;
  const probe =
    input.staticProbe ??
    probeStaticContext(input.cwd, input.profile, input.model, input.loadedExtensions, env);

  // Resolve effective window: profile explicit disabled > profile override > runtime limit > catalog
  const limitDisabled = probe.profileContextLimit === "disabled";
  let limitTokens = 0;
  if (!limitDisabled) {
    if (typeof probe.profileContextLimit === "number" && probe.profileContextLimit > 0) {
      limitTokens = probe.profileContextLimit;
    } else if (typeof input.runtimeLimit === "number" && input.runtimeLimit > 0) {
      limitTokens = Math.round(input.runtimeLimit);
    } else if (probe.catalogLimit > 0) {
      limitTokens = probe.catalogLimit;
    }
  }

  // Extension tool items
  const extensionToolItems: ContextDetailItem[] = [];
  for (const ext of input.loadedExtensions) {
    const tools = EXTENSION_TOOL_MAP[ext];
    if (tools) extensionToolItems.push(...tools);
  }

  // Transcript message & tool breakdown
  const userItems: ContextDetailItem[] = [];
  const assistantItems: ContextDetailItem[] = [];
  const thinkingItems: ContextDetailItem[] = [];
  const toolCallItems: ContextDetailItem[] = [];
  const toolOutputItems: ContextDetailItem[] = [];

  let userIdx = 0;
  let assistantIdx = 0;
  let thoughtIdx = 0;

  for (const entry of input.entries) {
    if (entry.kind === "prompt") {
      userIdx += 1;
      const tokens = estimateTokens(entry.text);
      if (tokens > 0) {
        userItems.push({
          label: `Prompt #${userIdx}`,
          detail: summarizeSnippet(entry.text),
          tokens,
        });
      }
      continue;
    }

    if (entry.kind === "reply") {
      const prose = entry.text();
      const proseTokens = estimateTokens(prose);
      if (proseTokens > 0) {
        assistantIdx += 1;
        assistantItems.push({
          label: `Reply #${assistantIdx}`,
          detail: summarizeSnippet(prose),
          tokens: proseTokens,
        });
      }
      for (const thought of entry.thoughts()) {
        const thoughtTokens = estimateTokens(thought.text());
        if (thoughtTokens > 0) {
          thoughtIdx += 1;
          thinkingItems.push({
            label: `${thought.kind === "reason" ? "Reasoning" : "Thinking"} #${thoughtIdx}`,
            detail: summarizeSnippet(thought.text()),
            tokens: thoughtTokens,
          });
        }
      }
      continue;
    }

    if (entry.kind === "tool") {
      const recordTool = (t: (typeof entry)["tool"]): void => {
        const target = t.target() ?? t.path ?? t.command ?? "";
        const callText = [t.toolName, target, t.command ?? "", t.codeContent ?? ""].filter(Boolean).join(" ");
        const callTokens = estimateTokens(callText);
        if (callTokens > 0) {
          toolCallItems.push({
            label: t.toolName,
            detail: target ? summarizeSnippet(target, 36) : undefined,
            tokens: callTokens,
          });
        }
        const diffText = t.diff()?.text ?? "";
        const outText = [t.stdout(), t.stderr(), diffText].filter(Boolean).join("\n");
        const outTokens = estimateTokens(outText);
        if (outTokens > 0) {
          toolOutputItems.push({
            label: t.toolName,
            detail: target ? summarizeSnippet(target, 36) : undefined,
            tokens: outTokens,
          });
        }
        for (const child of t.children()) {
          recordTool(child);
        }
      };
      recordTool(entry.tool);
      continue;
    }

    if (entry.kind === "scratchpad") {
      const cells = entry.cells();
      const codeText = cells.map((c) => c.cell.code ?? "").join("\n");
      const outText = cells
        .map((c) =>
          [
            c.cell.stdout ?? "",
            c.cell.stderr ?? "",
            c.cell.result ? JSON.stringify(c.cell.result.data ?? "") : "",
          ].join("\n"),
        )
        .join("\n");
      const callTokens = estimateTokens(codeText) + 20;
      const outTokens = estimateTokens(outText);
      toolCallItems.push({
        label: "Scratchpad",
        detail: `${cells.length} cell${cells.length === 1 ? "" : "s"}`,
        tokens: callTokens,
      });
      if (outTokens > 0) {
        toolOutputItems.push({
          label: "Scratchpad",
          detail: `${cells.length} cell${cells.length === 1 ? "" : "s"}`,
          tokens: outTokens,
        });
      }
      continue;
    }

    if (entry.kind === "compose") {
      const comp = entry.compose;
      const label = comp.intentKind ? `Compose (${comp.intentKind})` : "Compose";
      const callTokens = estimateTokens(`${comp.intentKind ?? ""} ${comp.intent}`);
      toolCallItems.push({
        label,
        detail: summarizeSnippet(comp.intent, 36),
        tokens: callTokens,
      });
      const attemptText = comp
        .attempts()
        .map((a) => [a.snippet, a.stdout ?? "", a.stderr ?? "", a.claimcheckReason ?? ""].filter(Boolean).join("\n"))
        .join("\n");
      const outText = [comp.summary(), attemptText].filter(Boolean).join("\n");
      const outTokens = estimateTokens(outText);
      if (outTokens > 0) {
        toolOutputItems.push({
          label,
          detail: summarizeSnippet(comp.intent, 36),
          tokens: outTokens,
        });
      }
    }
  }

  // Sort drilldowns largest-first so heavy consumers surface immediately.
  toolCallItems.sort((a, b) => b.tokens - a.tokens);
  toolOutputItems.sort((a, b) => b.tokens - a.tokens);

  const sumItems = (items: readonly ContextDetailItem[]): number =>
    items.reduce((acc, item) => acc + item.tokens, 0);

  interface RawUsedCategory {
    id: ContextCategoryId;
    label: string;
    token: string;
    rawTokens: number;
    items: readonly ContextDetailItem[];
  }

  const rawUsed: RawUsedCategory[] = [
    { id: "systemPrompt", label: "System Prompt", token: "accent", rawTokens: sumItems(probe.systemPromptItems), items: probe.systemPromptItems },
    { id: "instructionFiles", label: "Instruction Files", token: "muted", rawTokens: sumItems(probe.instructionItems), items: probe.instructionItems },
    { id: "skills", label: "Skills", token: "success", rawTokens: sumItems(probe.skillItems), items: probe.skillItems },
    { id: "builtinTools", label: "Built-in Tools", token: "warning", rawTokens: sumItems(BUILTIN_TOOL_ITEMS), items: BUILTIN_TOOL_ITEMS },
    { id: "extensionTools", label: "Extension Tools", token: "info", rawTokens: sumItems(extensionToolItems), items: extensionToolItems },
    { id: "userMessages", label: "User Messages", token: "statusLinePath", rawTokens: sumItems(userItems), items: userItems },
    { id: "assistantMessages", label: "Assistant Messages", token: "text", rawTokens: sumItems(assistantItems), items: assistantItems },
    { id: "assistantThinking", label: "Assistant Thinking", token: "customMessageLabel", rawTokens: sumItems(thinkingItems), items: thinkingItems },
    { id: "toolCalls", label: "Tool Calls", token: "bashMode", rawTokens: sumItems(toolCallItems), items: toolCallItems },
    { id: "toolOutput", label: "Tool Output", token: "dim", rawTokens: sumItems(toolOutputItems), items: toolOutputItems },
  ];

  const rawTotal = rawUsed.reduce((acc, c) => acc + c.rawTokens, 0);
  const runtimeEst = typeof input.runtimeTokensEst === "number" && input.runtimeTokensEst > 0
    ? Math.round(input.runtimeTokensEst)
    : 0;
  const reconciled = runtimeEst > 0;
  const usedTokens = reconciled ? runtimeEst : rawTotal;

  // Scale category totals proportionally to authoritative `runtimeTokensEst` when available
  // (matching omp's "Category totals split Used by estimated share" model).
  const scaledTokens: number[] = rawUsed.map((c) => {
    if (!reconciled) return c.rawTokens;
    if (rawTotal <= 0) return 0;
    return Math.round((c.rawTokens / rawTotal) * usedTokens);
  });

  // Fix rounding drift on the largest non-zero category so displayed totals sum cleanly.
  if (reconciled && rawTotal > 0) {
    const sumScaled = scaledTokens.reduce((a, b) => a + b, 0);
    const drift = usedTokens - sumScaled;
    if (drift !== 0) {
      let maxIdx = 0;
      for (let i = 1; i < scaledTokens.length; i++) {
        if (scaledTokens[i]! > scaledTokens[maxIdx]!) maxIdx = i;
      }
      scaledTokens[maxIdx] = Math.max(0, scaledTokens[maxIdx]! + drift);
    }
  }

  const autoCompactPct = !limitDisabled && limitTokens > 0 ? probe.autoCompactPct : null;
  const thresholdTokens =
    autoCompactPct !== null && limitTokens > 0
      ? Math.round((limitTokens * autoCompactPct) / 100)
      : limitTokens;
  const bufferTokens =
    autoCompactPct !== null && limitTokens > 0
      ? Math.max(0, limitTokens - thresholdTokens)
      : 0;
  const freeTokens =
    limitTokens > 0 ? Math.max(0, limitTokens - usedTokens - bufferTokens) : 0;
  const roomTokens =
    limitTokens > 0 ? Math.max(0, thresholdTokens - usedTokens) : 0;

  const shareOf = (t: number): number => (limitTokens > 0 ? Math.max(0, Math.min(1, t / limitTokens)) : 0);

  const categories: ContextCategory[] = rawUsed.map((c, idx) => {
    const tokens = scaledTokens[idx] ?? 0;
    return {
      id: c.id,
      label: c.label,
      kind: "used",
      token: c.token,
      swatch: "■",
      tokens,
      share: shareOf(tokens),
      items: c.items,
    };
  });

  if (bufferTokens > 0) {
    categories.push({
      id: "autoCompactBuffer",
      label: "Auto-Compact Buffer",
      kind: "buffer",
      token: "warning",
      swatch: "▨",
      hatch: true,
      tokens: bufferTokens,
      share: shareOf(bufferTokens),
      items: probe.compactorName
        ? [
            {
              label: probe.compactorName,
              detail: `triggers at ${autoCompactPct}% (${formatCompactTokens(thresholdTokens)})`,
              tokens: bufferTokens,
            },
          ]
        : [],
    });
  }

  if (limitTokens > 0) {
    categories.push({
      id: "freeSpace",
      label: "Free Space",
      kind: "free",
      token: "dim",
      swatch: "□",
      tokens: freeTokens,
      share: shareOf(freeTokens),
      items: [],
    });
  }

  // Build stacked <meter> parts in visual left-to-right order:
  // [used segments...] [free track] [hatched auto-compact buffer on the right]
  const meterParts: TspMeterPart[] = [];
  if (limitTokens > 0) {
    let allocated = 0;
    for (const cat of categories) {
      if (cat.kind !== "used" || cat.tokens <= 0) continue;
      const frac = Math.min(Math.max(0, 1 - allocated), cat.tokens / limitTokens);
      if (frac <= 0) continue;
      allocated += frac;
      meterParts.push({
        value: frac,
        token: cat.token,
        label: `${cat.label} · ${formatCompactTokens(cat.tokens)} tokens (${formatSharePct(cat.tokens, limitTokens)})`,
      });
    }
    const bufferFrac = bufferTokens > 0 ? Math.min(Math.max(0, 1 - allocated), bufferTokens / limitTokens) : 0;
    const freeFrac = Math.max(0, 1 - allocated - bufferFrac);
    if (freeFrac > 0) {
      meterParts.push({
        value: freeFrac,
        token: "track",
        label: `Free Space · ${formatCompactTokens(freeTokens)} tokens (${formatSharePct(freeTokens, limitTokens)})`,
      });
    }
    if (bufferFrac > 0) {
      meterParts.push({
        value: bufferFrac,
        token: "warning",
        hatch: true,
        label: `Auto-Compact Buffer · ${formatCompactTokens(bufferTokens)} tokens (${formatSharePct(bufferTokens, limitTokens)})`,
      });
    }
  }

  const meterMarks: TspMeterMark[] =
    autoCompactPct !== null && limitTokens > 0
      ? [
          {
            at: autoCompactPct / 100,
            tone: "warning",
            title: `Auto-compaction at ${autoCompactPct}% · ${formatCompactTokens(thresholdTokens)} tokens`,
          },
        ]
      : [];

  return {
    model: input.model,
    profile: input.profile,
    usedTokens,
    limitTokens,
    limitDisabled,
    autoCompactPct,
    compactorName: probe.compactorName,
    thresholdTokens,
    bufferTokens,
    freeTokens,
    roomTokens,
    reconciled,
    categories,
    meterParts,
    meterMarks,
  };
}
