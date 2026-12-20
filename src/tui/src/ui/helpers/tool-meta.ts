// src/tui/src/ui/helpers/tool-meta.ts
//
// Semantic classification of Motoko tool calls, file paths, unified diffs,
// and tool-JSON stripping for the reactive UI store and TSP <tool> cards.

import { resolveDelegatedExec, type DelegatedCall } from "../../runtime-process.js";

export type TspTargetKind = "command" | "path" | "pattern" | "query" | "text";

export interface ClassifiedToolCall {
  readonly tspName: string;
  readonly title: string;
  readonly target?: string;
  readonly targetKind: TspTargetKind;
  readonly command?: string;
  readonly path?: string;
  readonly startLine?: number;
  readonly codeContent?: string;
  readonly codeLang?: string;
  readonly meta: string[];
}

export interface ParsedUnifiedDiff {
  readonly text: string;
  readonly fileCount: number;
  readonly hunkCount: number;
  readonly additions: number;
  readonly deletions: number;
}

const EXT_TO_TSP_LANG: Record<string, string> = {
  ail: "ailang",
  lean: "lean",
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rs: "rust",
  go: "go",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  json: "json",
  jsonc: "json",
  md: "markdown",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  css: "css",
  html: "html",
  sql: "sql",
  lua: "lua",
  luau: "lua",
};

export function inferLangFromPath(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const clean = filePath.split(":")[0] ?? filePath;
  const dot = clean.lastIndexOf(".");
  if (dot < 0 || dot === clean.length - 1) return undefined;
  const ext = clean.slice(dot + 1).toLowerCase();
  return EXT_TO_TSP_LANG[ext];
}

export function isEditToolName(toolName?: string): boolean {
  if (!toolName) return false;
  const normalized = toolName.trim().toLowerCase();
  return normalized === "editfile" || normalized === "writefile" || normalized === "edit" || normalized === "write";
}

/** Detect and summarize a unified diff in tool output. */
export function parseUnifiedDiffOutput(text: string): ParsedUnifiedDiff | null {
  if (!text || text.trim().length === 0) return null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const hasDiffMarkers = lines.some(
    (l) => l.startsWith("@@ ") || l.startsWith("diff --git ") || l.startsWith("--- ") || l.startsWith("+++ "),
  );
  if (!hasDiffMarkers) return null;

  let fileCount = 0;
  let hunkCount = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.startsWith("+++ ")) fileCount += 1;
    else if (line.startsWith("@@")) hunkCount += 1;
    else if (line.startsWith("+") && !line.startsWith("+++ ")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("--- ")) deletions += 1;
  }
  if (hunkCount === 0 && additions === 0 && deletions === 0) return null;
  return {
    text: text.replace(/\r\n/g, "\n"),
    fileCount: Math.max(1, fileCount),
    hunkCount,
    additions,
    deletions,
  };
}

/** Format diff additions/deletions in Tern's `.sf-tool-meta` grammar (`+N −M`). */
export function formatDiffMetaStat(additions: number, deletions: number): string {
  const parts: string[] = [];
  if (additions > 0) parts.push(`+${additions}`);
  if (deletions > 0) parts.push(`−${deletions}`);
  return parts.length > 0 ? parts.join(" ") : "+0 −0";
}

function argString(call: DelegatedCall, key: string): string | undefined {
  const direct = (call as unknown as Record<string, unknown>)[key];
  if (typeof direct === "string" && direct.length > 0) return direct;
  const nested = call.arguments?.[key];
  if (typeof nested === "string" && nested.length > 0) return nested;
  return undefined;
}

function argNumber(call: DelegatedCall, key: string): number | undefined {
  const direct = (call as unknown as Record<string, unknown>)[key];
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  const nested = call.arguments?.[key];
  if (typeof nested === "number" && Number.isFinite(nested)) return nested;
  return undefined;
}

function scratchpadCellCount(call: DelegatedCall): number | null {
  const cells = call.arguments?.cells;
  return Array.isArray(cells) ? cells.length : null;
}

/** Classify a Motoko DelegatedCall into semantic TSP `<tool>` head properties. */
export function classifyToolCall(call: DelegatedCall): ClassifiedToolCall {
  const rawTool = (call.tool ?? "tool").trim() || "tool";
  const lower = rawTool.toLowerCase();
  const filePath = argString(call, "path");

  if (lower === "readfile" || lower === "read") {
    const start = argNumber(call, "start");
    const end = argNumber(call, "end");
    const lineRange = start !== undefined ? (end !== undefined ? `:${start}-${end}` : `:${start}`) : "";
    const target = filePath ? `${filePath}${lineRange}` : undefined;
    return {
      tspName: "read",
      title: "Read",
      target,
      targetKind: "path",
      path: filePath,
      startLine: start ?? 1,
      codeLang: inferLangFromPath(filePath),
      meta: [],
    };
  }

  if (lower === "editfile" || lower === "edit") {
    const edits = Array.isArray(call.edits)
      ? call.edits.length
      : Array.isArray(call.arguments?.edits)
        ? (call.arguments!.edits as unknown[]).length
        : 0;
    const meta: string[] = [];
    if (edits > 0) meta.push(`${edits} ${edits === 1 ? "edit" : "edits"}`);
    if (call.dry_run || call.arguments?.dry_run === true) meta.push("dry-run");
    return {
      tspName: "edit",
      title: "Edit",
      target: filePath,
      targetKind: "path",
      path: filePath,
      codeLang: inferLangFromPath(filePath),
      meta,
    };
  }

  if (lower === "writefile" || lower === "write") {
    const content = argString(call, "content");
    const lineCount = content !== undefined ? content.split("\n").length : undefined;
    const meta = lineCount !== undefined ? [`${lineCount} ${lineCount === 1 ? "line" : "lines"}`] : [];
    return {
      tspName: "write",
      title: "Write",
      target: filePath,
      targetKind: "path",
      path: filePath,
      codeContent: content,
      codeLang: inferLangFromPath(filePath),
      meta,
    };
  }

  if (lower === "search" || lower === "grep" || lower === "glob") {
    const pattern = argString(call, "pattern") ?? argString(call, "query");
    const dir = argString(call, "dir");
    return {
      tspName: lower === "glob" ? "glob" : "grep",
      title: "Search",
      target: pattern ?? dir,
      targetKind: pattern ? "pattern" : "path",
      meta: dir && dir !== "." ? [dir] : [],
    };
  }

  const exec = resolveDelegatedExec(call);
  if (exec || lower === "bashexec" || lower === "runtests" || lower === "bash" || lower === "shell") {
    const cmdLine = exec
      ? [exec.cmd, ...(exec.args ?? [])].join(" ").trim()
      : (argString(call, "cmd") ?? argString(call, "command") ?? "");
    return {
      tspName: "bash",
      title: lower === "runtests" ? "Test" : "Run",
      target: cmdLine || rawTool,
      targetKind: cmdLine ? "command" : "text",
      command: cmdLine || undefined,
      meta: exec?.cwd ? [exec.cwd] : [],
    };
  }

  if (lower === "scratchpad") {
    const n = scratchpadCellCount(call);
    return {
      tspName: "eval",
      title: "Scratchpad",
      target: n !== null ? `${n} ${n === 1 ? "cell" : "cells"}` : undefined,
      targetKind: "text",
      meta: [],
    };
  }

  if (lower.includes("web") || lower.includes("exa") || lower.includes("fetch")) {
    const query = argString(call, "query") ?? argString(call, "url");
    return {
      tspName: "web",
      title: rawTool,
      target: query,
      targetKind: argString(call, "query") ? "query" : "text",
      meta: [],
    };
  }

  if (lower.includes("delegate") || lower.includes("compose") || lower.includes("herdr")) {
    const target = argString(call, "intent") ?? argString(call, "task") ?? argString(call, "name") ?? filePath;
    return {
      tspName: "task",
      title: rawTool,
      target,
      targetKind: "text",
      meta: [],
    };
  }

  // Generic / MCP tool
  const fallbackTarget = filePath ?? argString(call, "query") ?? argString(call, "name") ?? argString(call, "id");
  return {
    tspName: lower,
    title: rawTool,
    target: fallbackTarget,
    targetKind: filePath ? "path" : "text",
    path: filePath,
    meta: [],
  };
}

function findJsonFenceClose(hay: string, pos: number): number {
  let inStr = false;
  let escaped = false;
  while (pos < hay.length) {
    const ch = hay[pos];
    if (escaped) {
      escaped = false;
    } else if (inStr) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === "`" && hay[pos + 1] === "`" && hay[pos + 2] === "`") return pos;
      if (ch === '"') inStr = true;
    }
    pos++;
  }
  return -1;
}

function isLikelyToolCallBody(body: string): boolean {
  const compact = body.trim();
  if (compact.length === 0) return false;
  try {
    const parsed = JSON.parse(compact) as unknown;
    return Boolean(parsed && typeof parsed === "object" && Array.isArray((parsed as { tool_calls?: unknown }).tool_calls));
  } catch {
    return compact.includes('"tool_calls"') && compact.includes('"tool"') && compact.includes('"id"');
  }
}

function stripLikelyInlineToolBlob(text: string): string {
  const start = text.search(/\{\s*"tool_calls"\s*:/);
  if (start === -1) return text;
  const tail = text.slice(start);
  const looksLikeEnvelope =
    tail.includes('"tool"') ||
    tail.includes('"id"') ||
    tail.includes('"exec"') ||
    tail.includes('"path"');
  if (!looksLikeEnvelope) return text;
  return text.slice(0, start).trimEnd();
}

/** Remove fenced or bare inline `{"tool_calls": ...}` envelopes from assistant prose. */
export function stripToolJsonBlocks(text: string): string {
  const openRe = /```(?:json|JSON|Json|jsonc|JSONC|Jsonc)?[ \t]*\n/g;
  const toRemove: Array<{ start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(text)) !== null) {
    const openStart = m.index;
    const bodyStart = openRe.lastIndex;
    const closeIdx = findJsonFenceClose(text, bodyStart);
    if (closeIdx === -1) break;
    const body = text.slice(bodyStart, closeIdx).trim();
    if (isLikelyToolCallBody(body)) {
      toRemove.push({ start: openStart, end: closeIdx + 3 });
    }
    openRe.lastIndex = closeIdx + 3;
  }
  let result = text;
  for (let i = toRemove.length - 1; i >= 0; i--) {
    const { start, end } = toRemove[i]!;
    result = result.slice(0, start) + result.slice(end);
  }
  return stripLikelyInlineToolBlob(result);
}

export interface InternalComposeStreamInfo {
  readonly phase: "author" | "summary" | "claimcheck_informalize" | "claimcheck_compare";
  readonly composeId: string;
  readonly attempt: number;
}

export function isInternalComposeStream(streamId: string): boolean {
  return (streamId ?? "").trim().startsWith("compose-");
}

export function parseInternalComposeStream(streamId: string): InternalComposeStreamInfo | undefined {
  const id = (streamId ?? "").trim();
  const candidates: Array<{ prefix: string; phase: InternalComposeStreamInfo["phase"] }> = [
    { prefix: "compose-author-", phase: "author" },
    { prefix: "compose-summary-", phase: "summary" },
    { prefix: "compose-claimcheck-informalize-", phase: "claimcheck_informalize" },
    { prefix: "compose-claimcheck-compare-repair-", phase: "claimcheck_compare" },
    { prefix: "compose-claimcheck-compare-", phase: "claimcheck_compare" },
  ];
  for (const candidate of candidates) {
    if (!id.startsWith(candidate.prefix)) continue;
    const tail = id.slice(candidate.prefix.length).replace(/-r\d+$/, "");
    const sep = tail.lastIndexOf("-");
    if (sep <= 0 || sep >= tail.length - 1) return undefined;
    const composeId = tail.slice(0, sep);
    const attempt = Number.parseInt(tail.slice(sep + 1), 10);
    if (!Number.isFinite(attempt) || attempt <= 0) return undefined;
    return { phase: candidate.phase, composeId, attempt };
  }
  return undefined;
}

export function mergeSnapshotWithStream(current: string, incoming: string): string {
  const cur = current ?? "";
  const inc = incoming ?? "";
  if (inc === "") return cur;
  if (cur === "") return inc;
  if (inc.startsWith(cur)) return inc;
  if (cur.endsWith(inc)) return cur;
  return cur + inc;
}
