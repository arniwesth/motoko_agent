// tui/src/ui.ts
//
// pi-tui terminal UI for Motoko.
//
// Layout (top to bottom):
//   1. History pane  — Box containing Text/Markdown children; grows in height
//   2. Status bar    — Text showing step count + model
  // 3. Command input — Editor (not Input) for slash-command tab-complete
//
// Styling approach: pi-tui components carry no colour options.  We apply
// ANSI via chalk's bgFn parameter where colouring is useful; plain Text is
// left unstyled so it inherits the terminal default.
//
// Model selection:
//   /model <name>   → switchModel() immediately
//   /model          → showModelPicker() opens a SelectList overlay
//
// Overlay lifecycle: showOverlay() returns an OverlayHandle; we store it and
// call handle.hide() on cancel.  A new handle is created each time the
// picker is shown.

import { theme } from "../../theme.js";
import type { AgentEvent } from "../../runtime-process.js";
import type { DelegatedCall, DelegatedResult, NativeToolResult } from "../../runtime-process.js";
import type { WakeReply } from "../../wake-waiter.js";
import { resolveDelegatedExec } from "../../runtime-process.js";
import { normalizeJsonLang, segmentStreamMarkdown, trimSegmentsForLiveRender } from "../../stream-markdown.js";
import { highlightJsonLines } from "../../json-highlight.js";
import type {
  AilangCellMetadata,
  AilangCheckStatus,
  AilangFnVerify,
  AilangVerifyStatus,
  ScratchpadCellResult,
  ScratchpadDisplayBundle,
  LeanCellMetadata,
  LeanProofStatus,
  LeanTheoremProof,
} from "../../scratchpad/frames.js";
import { type ScratchpadSegment, scratchpadImageCapabilityLabel, scratchpadImageExitSequence, makeImageSegment } from "../../scratchpad/image-segment.js";
// NOTE: The ASCII-art banner is printed unconditionally in main() before the 
// TUI starts here — ANSI escapes in Text children corrupt the layout system.

type TsState = {
  inBlockComment: boolean;
};

type PyState = {
  inTripleQuote: '"""' | "'''" | null;
};

type AilangState = {
  inEffectBlock: boolean;
  awaitEffectBrace: boolean;
};

type DiffInnerLang = "ts" | "py" | "ail" | "lean" | "sh" | null;

type DiffState = {
  innerLang: DiffInnerLang;
  tsState: TsState;
  pyState: PyState;
  ailangState: AilangState;
  oldLine: number | null;
  newLine: number | null;
  inHunk: boolean;
};

const TS_KEYWORDS = new Set<string>([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "declare", "default", "delete", "do", "else", "enum", "export",
  "extends", "finally", "for", "from", "function", "if", "implements", "import",
  "in", "instanceof", "interface", "let", "new", "null", "package", "private",
  "protected", "public", "readonly", "return", "satisfies", "static", "super",
  "switch", "this", "throw", "try", "type", "typeof", "undefined", "var", "void",
  "while", "with", "yield",
]);

const TS_BUILTINS = new Set<string>([
  "Array", "Boolean", "Date", "Error", "JSON", "Map", "Math", "Number", "Object",
  "Promise", "RegExp", "Set", "String", "Symbol", "console", "process",
]);

const PY_KEYWORDS = new Set<string>([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "False", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass",
  "raise", "return", "True", "try", "while", "with", "yield", "match", "case",
]);

const PY_BUILTINS = new Set<string>([
  "dict", "float", "int", "len", "list", "print", "set", "str", "tuple",
]);

export const AILANG_RESERVED_KEYWORDS = [
  "if", "then", "else", "match", "with", "select", "timeout",
  "func", "pure", "let", "letrec", "in",
  "type", "class", "instance", "forall", "exists", "deriving",
  "module", "import", "export", "extern", "as",
  "test", "tests", "property", "properties", "assert",
  "requires", "ensures", "invariant",
  "spawn", "parallel", "channel", "send", "recv",
  "true", "false", "and", "or", "not",
] as const;

const AILANG_KEYWORDS = new Set<string>(AILANG_RESERVED_KEYWORDS);
const AILANG_EFFECTS = new Set<string>([
  "AI", "Debug", "Env", "FS", "IO", "Net", "Process", "SharedMem", "Stream",
]);
const AILANG_PRIMITIVE_TYPES = new Set<string>(["int", "float", "bool", "string", "char", "unit"]);
const AILANG_STDLIB_TYPES = new Set<string>(["Option", "Result", "List", "Tuple", "Array", "Json"]);
const AILANG_PRELUDE_FUNCS = new Set<string>(["print", "println", "show", "intToFloat", "floatToInt"]);

const SHELL_KEYWORDS = new Set<string>([
  "if", "then", "else", "fi", "for", "while", "do", "done", "case", "esac",
  "function", "in",
]);

const EXT_TO_LANG: Record<string, DiffInnerLang> = {
  ts: "ts",
  tsx: "ts",
  js: "ts",
  jsx: "ts",
  mjs: "ts",
  cjs: "ts",
  py: "py",
  ail: "ail",
  lean: "lean",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
};

const DIFF_ADD_BG = (text: string): string => theme.diffAddBg(text);
const DIFF_DEL_BG = (text: string): string => theme.diffDelBg(text);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isPyIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isPyIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

function isAilangIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isAilangIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

function isAilangConstructor(word: string): boolean {
  return /^[A-Z][A-Za-z0-9_]*$/.test(word);
}

function highlightTsLine(line: string, state: TsState): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const next = i + 1 < line.length ? line[i + 1] : "";

    if (state.inBlockComment) {
      const end = line.indexOf("*/", i);
      if (end === -1) return out + theme.gray(line.slice(i));
      out += theme.gray(line.slice(i, end + 2));
      i = end + 2;
      state.inBlockComment = false;
      continue;
    }

    if (ch === "/" && next === "/") return out + theme.gray(line.slice(i));

    if (ch === "/" && next === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end === -1) {
        state.inBlockComment = true;
        return out + theme.gray(line.slice(i));
      }
      out += theme.gray(line.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      let j = i + 1;
      let escaped = false;
      while (j < line.length) {
        const c = line[j];
        if (escaped) {
          escaped = false;
          j += 1;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          j += 1;
          continue;
        }
        if (c === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += theme.green(line.slice(i, j));
      i = j;
      continue;
    }

    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < line.length && isIdentPart(line[j])) j += 1;
      const word = line.slice(i, j);
      if (TS_KEYWORDS.has(word)) out += theme.blueBright(word);
      else if (TS_BUILTINS.has(word)) out += theme.cyanBright(word);
      else out += word;
      i = j;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[0-9A-Fa-f_xobn.]/.test(line[j])) j += 1;
      out += theme.magentaBright(line.slice(i, j));
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

function highlightPyLine(line: string, state: PyState): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (state.inTripleQuote) {
      const q = state.inTripleQuote;
      const end = line.indexOf(q, i);
      if (end === -1) return out + theme.green(line.slice(i));
      out += theme.green(line.slice(i, end + 3));
      i = end + 3;
      state.inTripleQuote = null;
      continue;
    }

    const ch = line[i];
    const next3 = line.slice(i, i + 3);
    if (ch === "#") return out + theme.gray(line.slice(i));

    if (next3 === '"""' || next3 === "'''") {
      const quote = next3 as '"""' | "'''";
      const end = line.indexOf(quote, i + 3);
      if (end === -1) {
        state.inTripleQuote = quote;
        return out + theme.green(line.slice(i));
      }
      out += theme.green(line.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let escaped = false;
      while (j < line.length) {
        const c = line[j];
        if (escaped) {
          escaped = false;
          j += 1;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          j += 1;
          continue;
        }
        if (c === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += theme.green(line.slice(i, j));
      i = j;
      continue;
    }

    if (isPyIdentStart(ch)) {
      let j = i + 1;
      while (j < line.length && isPyIdentPart(line[j])) j += 1;
      const word = line.slice(i, j);
      if (PY_KEYWORDS.has(word)) out += theme.blueBright(word);
      else if (PY_BUILTINS.has(word)) out += theme.cyanBright(word);
      else out += word;
      i = j;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[0-9A-Fa-f_xob.]/.test(line[j])) j += 1;
      out += theme.magentaBright(line.slice(i, j));
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

function highlightAilangLine(line: string, state: AilangState): string {
  let out = "";
  let i = 0;
  const ops = ["<-", "->", "=>", "::", "++", "&&", "||", "==", "!=", "<=", ">=", "<<", ">>", "**"];
  while (i < line.length) {
    const ch = line[i];
    const next = i + 1 < line.length ? line[i + 1] : "";

    if ((ch === "-" && next === "-") || (ch === "/" && next === "/")) return out + theme.gray(line.slice(i));

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let escaped = false;
      while (j < line.length) {
        const c = line[j];
        if (escaped) {
          escaped = false;
          j += 1;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          j += 1;
          continue;
        }
        if (c === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += theme.green(line.slice(i, j));
      i = j;
      continue;
    }

    let opMatched = false;
    for (const op of ops) {
      if (line.startsWith(op, i)) {
        out += theme.yellow(op);
        i += op.length;
        opMatched = true;
        break;
      }
    }
    if (opMatched) continue;

    if (ch === "!" || ch === "|" || ch === "\\") {
      out += theme.yellow(ch);
      if (ch === "!") state.awaitEffectBrace = true;
      i += 1;
      continue;
    }

    if (ch === "(" && next === ")") {
      out += theme.magentaBright("()");
      i += 2;
      continue;
    }

    if (ch === "{") {
      out += ch;
      if (state.awaitEffectBrace) {
        state.inEffectBlock = true;
        state.awaitEffectBrace = false;
      }
      i += 1;
      continue;
    }

    if (ch === "}") {
      out += ch;
      state.inEffectBlock = false;
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }

    if (isAilangIdentStart(ch)) {
      let j = i + 1;
      while (j < line.length && isAilangIdentPart(line[j])) j += 1;
      const word = line.slice(i, j);
      if (AILANG_KEYWORDS.has(word)) out += theme.blueBright(word);
      else if (state.inEffectBlock && AILANG_EFFECTS.has(word)) out += theme.cyanBright(word);
      else if (AILANG_PRIMITIVE_TYPES.has(word)) out += theme.cyanBright(word);
      else if (AILANG_PRELUDE_FUNCS.has(word)) out += theme.yellowBright(word);
      else if (word.startsWith("_")) out += theme.yellow(word);
      else if (AILANG_STDLIB_TYPES.has(word)) out += theme.cyan(word);
      else if (isAilangConstructor(word)) out += theme.cyan(word);
      else out += word;
      i = j;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[0-9.]/.test(line[j])) j += 1;
      out += theme.magentaBright(line.slice(i, j));
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

function highlightShellLine(line: string): string {
  let out = "";
  let i = 0;
  let commandStyled = false;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "#") return out + theme.gray(line.slice(i));
    if (ch === "$" && line[i + 1] === "{") {
      const end = line.indexOf("}", i + 2);
      if (end !== -1) {
        out += theme.cyanBright(line.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    if (ch === "$") {
      const m = line.slice(i).match(/^\$[A-Za-z_][A-Za-z0-9_]*/);
      if (m) {
        out += theme.cyanBright(m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_/-]/.test(line[j])) j += 1;
      const word = line.slice(i, j);
      if (SHELL_KEYWORDS.has(word)) out += theme.blueBright(word);
      else if (!commandStyled && out.trim().length === 0) {
        out += theme.yellowBright(word);
        commandStyled = true;
      } else out += word;
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function getStylePrefix(styleFn: (text: string) => string): string {
  const sentinel = "\u0000";
  const styled = styleFn(sentinel);
  const idx = styled.indexOf(sentinel);
  return idx >= 0 ? styled.slice(0, idx) : "";
}

function applyBackgroundPreserveAnsi(line: string, bgStyle: (text: string) => string): string {
  const prefix = getStylePrefix(bgStyle);
  if (!prefix) return bgStyle(line);
  const withReappliedBg = line.replace(/\x1b\[0m/g, `\x1b[0m${prefix}`);
  return bgStyle(withReappliedBg);
}

function inferDiffLangFromHeader(headerLine: string): DiffInnerLang {
  const pathRaw = headerLine.slice(4).trim();
  if (!pathRaw || pathRaw === "/dev/null") return null;
  const path = pathRaw.replace(/^[ab]\//, "").split("\t")[0];
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  return EXT_TO_LANG[ext] ?? null;
}

function isDiffFileHeaderLine(line: string, prefix: "--- " | "+++ "): boolean {
  if (!line.startsWith(prefix)) return false;
  const pathRaw = line.slice(4).trim();
  if (!pathRaw) return false;
  const path = pathRaw.split("\t")[0];
  return path === "/dev/null" || path.startsWith("a/") || path.startsWith("b/");
}

function formatDiffGutter(oldLine: number | null, newLine: number | null): string {
  const oldText = oldLine === null ? " ".repeat(4) : String(oldLine).padStart(4, " ");
  const newText = newLine === null ? " ".repeat(4) : String(newLine).padStart(4, " ");
  return theme.dim(`${oldText} ${newText} │ `);
}

function highlightInnerDiffLine(content: string, state: DiffState): string {
  switch (state.innerLang) {
    case "ts":
      return highlightTsLine(content, state.tsState);
    case "py":
      return highlightPyLine(content, state.pyState);
    case "ail":
      return highlightAilangLine(content, state.ailangState);
    case "lean":
      return content.replace(/\b(theorem|lemma|def|abbrev|instance|example|axiom|import|by|where|match|with|if|then|else|let|have|show|calc|induction|cases|constructor|exact|apply|intro|intros|simp|omega|decide|rfl|native_decide)\b/g, (m) => theme.cyan(m));
    case "sh":
      return highlightShellLine(content);
    default:
      return content;
  }
}

function resetDiffInnerState(state: DiffState): void {
  state.tsState = { inBlockComment: false };
  state.pyState = { inTripleQuote: null };
  state.ailangState = { inEffectBlock: false, awaitEffectBrace: false };
}

function highlightDiffLine(line: string, state: DiffState): string {
  if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("new file mode") || line.startsWith("deleted file mode")) {
    state.inHunk = false;
    state.oldLine = null;
    state.newLine = null;
    return formatDiffGutter(null, null) + theme.dim(line);
  }
  if (!state.inHunk && isDiffFileHeaderLine(line, "+++ ")) {
    const inferred = inferDiffLangFromHeader(line);
    if (inferred !== null) state.innerLang = inferred;
    state.inHunk = false;
    state.oldLine = null;
    state.newLine = null;
    resetDiffInnerState(state);
    return formatDiffGutter(null, null) + theme.greenBright.bold(line);
  }
  if (!state.inHunk && isDiffFileHeaderLine(line, "--- ")) {
    const inferred = inferDiffLangFromHeader(line);
    if (inferred !== null) state.innerLang = inferred;
    state.inHunk = false;
    state.oldLine = null;
    state.newLine = null;
    resetDiffInnerState(state);
    return formatDiffGutter(null, null) + theme.redBright.bold(line);
  }
  if (line.startsWith("@@")) {
    state.inHunk = true;
    const m = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
    if (m) {
      state.oldLine = Number(m[1]);
      state.newLine = Number(m[2]);
    } else {
      state.oldLine = null;
      state.newLine = null;
    }
    return formatDiffGutter(null, null) + theme.cyanBright(line);
  }
  if (line.startsWith("+")) {
    const old = null;
    const neu = state.newLine;
    if (state.newLine !== null) state.newLine += 1;
    const inner = highlightInnerDiffLine(line.slice(1), state);
    const prefixed = `${theme.greenBright.bold("+")}${inner}`;
    return formatDiffGutter(old, neu) + applyBackgroundPreserveAnsi(prefixed, DIFF_ADD_BG);
  }
  if (line.startsWith("-")) {
    const old = state.oldLine;
    const neu = null;
    if (state.oldLine !== null) state.oldLine += 1;
    const inner = highlightInnerDiffLine(line.slice(1), state);
    const prefixed = `${theme.redBright.bold("-")}${inner}`;
    return formatDiffGutter(old, neu) + applyBackgroundPreserveAnsi(prefixed, DIFF_DEL_BG);
  }
  if (line.startsWith(" ")) {
    const old = state.oldLine;
    const neu = state.newLine;
    if (state.oldLine !== null) state.oldLine += 1;
    if (state.newLine !== null) state.newLine += 1;
    const inner = highlightInnerDiffLine(line.slice(1), state);
    return formatDiffGutter(old, neu) + ` ${inner}`;
  }
  return formatDiffGutter(null, null) + line;
}

export function highlightCodeLines(code: string, lang?: string): string[] {
  const lines = code.split("\n");
  const normalized = (lang ?? "").trim().toLowerCase();
  if (["ts", "tsx", "typescript", "js", "jsx", "javascript", "mjs", "cjs"].includes(normalized)) {
    const state: TsState = { inBlockComment: false };
    return lines.map((line) => highlightTsLine(line, state));
  }
  if (["py", "python"].includes(normalized)) {
    const state: PyState = { inTripleQuote: null };
    return lines.map((line) => highlightPyLine(line, state));
  }
  if (["ail", "ailang"].includes(normalized)) {
    const state: AilangState = { inEffectBlock: false, awaitEffectBrace: false };
    return lines.map((line) => highlightAilangLine(line, state));
  }
  if (["lean", "lean4"].includes(normalized)) {
    const kw = /\b(theorem|lemma|def|abbrev|instance|example|axiom|import|by|where|match|with|if|then|else|let|have|show|calc|induction|cases|constructor|exact|apply|intro|intros|simp|omega|decide|rfl|native_decide)\b/g;
    return lines.map((line) => {
      const commentAt = line.indexOf("--");
      const codePart = commentAt >= 0 ? line.slice(0, commentAt) : line;
      const comment = commentAt >= 0 ? line.slice(commentAt) : "";
      const str = codePart.replace(/"([^"\\]|\\.)*"/g, (m) => theme.green(m));
      return str.replace(kw, (m) => theme.cyan(m)) + (comment ? theme.dim(comment) : "");
    });
  }
  if (["bash", "sh", "zsh", "shell"].includes(normalized)) {
    return lines.map((line) => highlightShellLine(line));
  }
  if (["json", "jsonc", "application/json"].includes(normalized)) {
    return highlightJsonLines(code);
  }
  if (["diff", "patch"].includes(normalized)) {
    const state: DiffState = {
      innerLang: null,
      tsState: { inBlockComment: false },
      pyState: { inTripleQuote: null },
      ailangState: { inEffectBlock: false, awaitEffectBrace: false },
      oldLine: null,
      newLine: null,
      inHunk: false,
    };
    return lines.map((line) => highlightDiffLine(line, state));
  }
  return lines.map((line) => theme.dim(line));
}

function stripLikelyInlineToolBlob(text: string): string {
  const m = text.match(/^\s*json\s*\{/i);
  if (!m || m.index === undefined) return text;
  const start = m.index + m[0].toLowerCase().indexOf("json");
  const tail = text.slice(start);
  const looksLikeToolBlob =
    tail.includes("\"tool_calls\"") &&
    tail.includes("\"tool\"") &&
    tail.includes("\"id\"") &&
    tail.length >= 400;
  if (!looksLikeToolBlob) return text;
  return text.slice(0, start).trimEnd();
}

function isInternalComposeStream(streamId: string): boolean {
  const id = (streamId ?? "").trim();
  return id.startsWith("compose-");
}

type InternalComposeStreamPhase =
  | "author"
  | "summary"
  | "claimcheck_informalize"
  | "claimcheck_compare";

interface InternalComposeStreamInfo {
  phase: InternalComposeStreamPhase;
  composeId: string;
  attempt: number;
}

function stripRetrySuffix(streamTail: string): string {
  return streamTail.replace(/-r\d+$/, "");
}

function parseInternalComposeStream(streamId: string): InternalComposeStreamInfo | undefined {
  const id = (streamId ?? "").trim();
  const candidates: Array<{ prefix: string; phase: InternalComposeStreamPhase }> = [
    { prefix: "compose-author-", phase: "author" },
    { prefix: "compose-summary-", phase: "summary" },
    { prefix: "compose-claimcheck-informalize-", phase: "claimcheck_informalize" },
    { prefix: "compose-claimcheck-compare-repair-", phase: "claimcheck_compare" },
    { prefix: "compose-claimcheck-compare-", phase: "claimcheck_compare" },
  ];
  for (const candidate of candidates) {
    if (!id.startsWith(candidate.prefix)) continue;
    const rawTail = id.slice(candidate.prefix.length);
    const tail = stripRetrySuffix(rawTail);
    const sep = tail.lastIndexOf("-");
    if (sep <= 0 || sep >= tail.length - 1) return undefined;
    const composeId = tail.slice(0, sep);
    const attempt = Number.parseInt(tail.slice(sep + 1), 10);
    if (!Number.isFinite(attempt) || attempt <= 0) return undefined;
    return { phase: candidate.phase, composeId, attempt };
  }
  return undefined;
}

function mergeSnapshotWithStream(current: string, incoming: string): string {
  if (incoming.trim() === "") return current;
  if (current.trim() === "") return incoming;
  if (incoming === current) return current;
  if (incoming.startsWith(current)) return incoming;
  if (current.startsWith(incoming)) return current;
  if (incoming.endsWith(current)) return incoming;
  if (current.endsWith(incoming)) return current;
  return current + incoming;
}

function formatTimestamp(now: Date = new Date()): string {
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const mmm = String(now.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${mmm}`;
}

/**
 * ADR-003 v6.1 D2 adds `suspended`: a run that reached its step budget stopped, but it is holding
 * the exhausted turn's history and the operator's next line CONTINUES it. It is deliberately
 * neither `idle` (which means nothing is held and the next line starts a fresh run) nor `error`
 * (ADR-003's whole point is that the budget is no longer a failure), and it is not an
 * `isWaitingState` — nothing is running, so there is no spinner and nothing for ESC to abort.
 */
/**
 * PLAN-003 P4 Part 6 (ADR-003 D7) adds the durable park's three named states, from the table in
 * `runtime-process.ts` (`abortSuspendedChild`'s header): `parked` — the live child is blocked on its
 * open waits; `suspended_child` — the child exited on that park under `--park-exits` and the host
 * holds it (the plan's `suspended-child`); `resuming` — the `wake` is written and the `--resume`
 * respawn is up, until its `session_resumed`. They are distinct from `suspended` (ADR-003 D2's step
 * budget): a parked run holds nothing exhausted, and its next line answers the park, not the run.
 */
export type RunState = "idle" | "thinking" | "tools_wait" | "tools_run" | "error" | "suspended" | "done" | "parked" | "suspended_child" | "resuming";
type HintPhase = "thinking" | "tools";
type ToolRowStatus = "queued" | "running" | "done" | "failed";
type PlannedToolStatus = "planned" | "running" | "done" | "error" | "planned_unexecuted" | "runtime_only" | "filtered";
type StatusLineIcon = "queued" | "running" | "done" | "failed" | "warning" | "info" | "background";

const STREAM_TEXT_MAX_BYTES = 128 * 1024;
const TOOL_PLAN_PARSE_MAX_BYTES = 64 * 1024;
const STREAM_VISIBLE_MAX_CHARS = 6000;
const STREAM_RENDER_THROTTLE_MS = 50;
const TOOL_JSON_PREVIEW_MIN_CHARS = 1200;
const TOOL_JSON_PREVIEW_MIN_LINES = 18;

export interface StatusLineFields {
  icon: StatusLineIcon;
  title: string;
  description?: string;
  badge?: string;
  meta?: string[];
}

export interface ToolRenderCtx {
  describeToolCall: (call: DelegatedCall) => string;
}

export interface ToolRenderer {
  renderCall: (call: DelegatedCall, ctx: ToolRenderCtx) => string;
}

interface ToolBatchState {
  total: number;
  running: number;
  done: number;
  failed: number;
  active: boolean;
  seen: Set<string>;
}

type ToolRowRenderStatus = ToolRowStatus | "warning";
type ToolRowKind = "default" | "readfile_group_child";

export interface ToolRowDetails {
  status: ToolRowRenderStatus;
  stdout: string;
  stderr: string;
  truncated: boolean;
  exitCode?: number;
}

interface ToolDetailRenderOptions {
  toolName?: string;
}

/**
 * Cached render state for one image bundle, keyed by `${cellIndex}:…`. Holds
 * either a reusable Kitty/iTerm2 `Image` (graphics terminals) or the computed
 * half-block / text fallback lines (so we don't re-decode the PNG on every
 * re-render or Ctrl+O toggle).
 */
interface ScratchpadCardImageEntry {
  image: Extract<ScratchpadSegment, { kind: "image" }>["image"];
  base64: string;
  fallbackWidth?: number;
  fallbackMaxRows?: number;
  fallbackLines?: string[];
}

type ToolEnvelopeConfidence = "confident_strict" | "confident_heuristic" | "not_confident";

export interface ToolBatchCounters {
  total: number;
  running: number;
  done: number;
  failed: number;
  seen: Set<string>;
}

const GENERIC_TOOL_RENDERER: ToolRenderer = {
  renderCall: (call, ctx) => ctx.describeToolCall(call),
};

// Tool-specific renderers are registered here as phases add special behavior.
// Keep fallback deterministic by always routing missing/throwing renderers
// through renderToolCallMetaWithFallback().
const TOOL_RENDERERS: Record<string, ToolRenderer> = {};
const TOOL_STDOUT_PREVIEW_LINES = 8;
const TOOL_STDERR_PREVIEW_LINES = 4;
const TOOL_DIFF_PREVIEW_LINES = 40;
const TOOL_RENDER_COALESCE_MS = 50;
const STAMP_PREFIX_WIDTH = 15; // "[hh:mm:ss.mmm] "

const STATUS_ICON_TAG: Record<ToolRowStatus, StatusLineIcon> = {
  queued: "queued",
  running: "running",
  done: "done",
  failed: "failed",
};

export function formatStatusLine(fields: StatusLineFields, statusTag?: ToolRowStatus): string {
  const parts: string[] = [];
  if (statusTag) parts.push(`[${statusTag}]`);
  parts.push(fields.title);
  if (fields.description) parts.push(fields.description);
  if (fields.meta && fields.meta.length > 0) parts.push(...fields.meta);
  if (fields.badge) parts.push(fields.badge);
  return parts.join(" ");
}

function toolHeaderFields(requestId: string, description: string): StatusLineFields {
  return {
    icon: "background",
    title: `[tools] ${requestId}`,
    description,
  };
}

function toolRowFields(status: ToolRowStatus, meta: string, extraMeta: string[] = [], badge?: string): StatusLineFields {
  return {
    icon: STATUS_ICON_TAG[status],
    title: meta,
    meta: extraMeta.length > 0 ? extraMeta : undefined,
    badge,
  };
}

export function formatToolHeaderQueued(requestId: string, totalCalls: number): string {
  return formatStatusLine(toolHeaderFields(requestId, `queued (${totalCalls} call(s))`));
}

export function formatToolHeaderRunning(requestId: string, done: number, total: number, failed: number): string {
  return formatStatusLine(toolHeaderFields(requestId, `running (${done}/${total} done, failed=${failed})`));
}

export function formatToolHeaderDone(requestId: string, resultCount: number): string {
  return formatStatusLine(toolHeaderFields(requestId, `done (${resultCount} result(s))`));
}

export function formatToolRow(
  status: ToolRowStatus,
  meta: string,
  exitCode?: number,
  truncated = false,
  extraBadge?: string,
): string {
  const extraMeta = typeof exitCode === "number" ? [`exit=${exitCode}`] : [];
  const badges = [truncated ? "[truncated]" : "", extraBadge ?? ""].filter((x) => x.trim().length > 0);
  const badge = badges.length > 0 ? badges.join(" ") : undefined;
  return `  ${formatStatusLine(toolRowFields(status, meta, extraMeta, badge), status)}`;
}

function formatPlannedToolRow(status: PlannedToolStatus, meta: string): string {
  const label = status === "error" ? "failed" : status;
  const raw = `  [${label}] ${meta}`;
  return colorizeStatusTags(raw);
}

function stepFromRequestId(requestId: string): number | null {
  const m = requestId.match(/(\d+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function colorizeStatusTags(text: string): string {
  return text
    .replaceAll("[done]", theme.green("[done]"))
    .replaceAll("[failed]", theme.red("[failed]"));
}

export function describeToolCallMeta(call: DelegatedCall): string {
  const id = call.id ?? "unknown";
  const tool = call.tool ?? "unknown";
  if (tool === "ReadFile") {
    const start = call.start ?? 1;
    const end = call.end ?? 200;
    return `${id} ${tool} ${call.path ?? ""} lines ${start}-${end}`.trim();
  }
  if (tool === "Search") {
    return `${id} ${tool} pattern="${call.pattern ?? ""}" dir=${call.dir ?? "."}`.trim();
  }
  if (tool === "WriteFile") {
    return `${id} ${tool} ${call.path ?? ""}`.trim();
  }
  if (tool === "EditFile") {
    const edits = Array.isArray(call.edits) ? call.edits.length : 0;
    const flags = [call.dry_run ? "dry_run" : "", call.expected_sha256 ? "sha_guard" : ""]
      .filter((x) => x.length > 0)
      .join(",");
    const suffix = flags ? ` (${flags})` : "";
    return `${id} ${tool} ${call.path ?? ""} edits=${edits}${suffix}`.trim();
  }
  const exec = resolveDelegatedExec(call);
  if (exec) {
    const args = exec.args?.length ? " " + exec.args.join(" ") : "";
    return `${id} ${tool} ${exec.cmd}${args}`.trim();
  }
  return `${id} ${tool}`;
}

function formatRendererError(tool: string, err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return `tool renderer fallback: ${tool} (${msg})`;
}

export function renderToolCallMetaWithFallback(
  call: DelegatedCall,
  onDebug?: (message: string) => void,
  registry: Record<string, ToolRenderer> = TOOL_RENDERERS,
): string {
  const tool = call.tool ?? "unknown";
  const renderer = registry[tool];
  if (!renderer) {
    onDebug?.(`tool renderer fallback: ${tool} (missing renderer)`);
    return GENERIC_TOOL_RENDERER.renderCall(call, { describeToolCall: describeToolCallMeta });
  }
  try {
    return renderer.renderCall(call, { describeToolCall: describeToolCallMeta });
  } catch (err) {
    onDebug?.(formatRendererError(tool, err));
    return GENERIC_TOOL_RENDERER.renderCall(call, { describeToolCall: describeToolCallMeta });
  }
}

function scratchpadCallCellCount(call: DelegatedCall): number {
  const args = recordValue(call.arguments);
  const cells = args?.cells;
  return Array.isArray(cells) ? cells.length : 0;
}

TOOL_RENDERERS.scratchpad = {
  renderCall: (call) => {
    const id = call.id ?? "unknown";
    const count = scratchpadCallCellCount(call);
    return `${id} scratchpad ${count} cell${count === 1 ? "" : "s"}`;
  },
};
TOOL_RENDERERS.Scratchpad = TOOL_RENDERERS.scratchpad;

function splitOutputLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

function hardTruncateLine(line: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (line.length <= maxWidth) return line;
  if (maxWidth <= 3) return ".".repeat(maxWidth);
  return `${line.slice(0, maxWidth - 3)}...`;
}

function formatHighContrastErrorBox(
  rawText: string,
  indent = "",
  maxLines = 5,
  maxContentWidth = 110,
): string[] {
  const raw = splitOutputLines(rawText)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (raw.length === 0) return [];

  const columns = process.stdout.columns || 80;
  const innerCapByTerm = Math.max(16, columns - STAMP_PREFIX_WIDTH - indent.length - 4);
  const innerWidth = Math.max(10, Math.min(maxContentWidth, innerCapByTerm));
  const chunkLine = (line: string): string[] => {
    if (line.length <= innerWidth) return [line];
    const out: string[] = [];
    let i = 0;
    while (i < line.length) {
      out.push(line.slice(i, i + innerWidth));
      i += innerWidth;
    }
    return out;
  };

  const body: string[] = [];
  const maxBodyLines = Math.max(1, maxLines);
  for (const line of raw) {
    for (const part of chunkLine(line)) {
      if (body.length >= maxBodyLines) break;
      body.push(part);
    }
    if (body.length >= maxBodyLines) break;
  }
  const omitted = Math.max(0, raw.length - maxBodyLines);
  if (omitted > 0 && body.length > 0) {
    body[body.length - 1] = hardTruncateLine(`${body[body.length - 1]}  ... (${omitted} more lines)`, innerWidth);
  }

  const width = body.reduce((m, line) => Math.max(m, line.length), 0);
  const top = `${indent}+${"-".repeat(width + 2)}+`;
  const rows = body.map((line) => `${indent}| ${line.padEnd(width, " ")} |`);
  const bot = `${indent}+${"-".repeat(width + 2)}+`;
  const paint = (s: string): string => theme.errorBox(s);
  return [paint(top), ...rows.map((r) => paint(r)), paint(bot)];
}

function isEditToolFamily(toolName: string | undefined): boolean {
  if (!toolName) return false;
  return toolName === "WriteFile" || toolName === "EditFile" || toolName === "ApplyPatch";
}

type DiffStats = {
  fileCount: number;
  hunkCount: number;
  additions: number;
  deletions: number;
  lines: string[];
};

function parseUnifiedDiff(text: string): DiffStats | null {
  const lines = splitOutputLines(text);
  if (lines.length === 0) return null;
  const hasHunk = lines.some((line) => line.startsWith("@@"));
  const hasFileHeaders = lines.some((line) => isDiffFileHeaderLine(line, "--- ")) && lines.some((line) => isDiffFileHeaderLine(line, "+++ "));
  if (!hasHunk || !hasFileHeaders) return null;
  let fileCount = 0;
  let hunkCount = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (isDiffFileHeaderLine(line, "+++ ")) fileCount += 1;
    else if (line.startsWith("@@")) hunkCount += 1;
    else if (line.startsWith("+") && !line.startsWith("+++ ")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("--- ")) deletions += 1;
  }
  return { fileCount, hunkCount, additions, deletions, lines };
}

function formatCollapsedDiffSummary(stats: DiffStats): string {
  return `  [diff] files=${stats.fileCount} hunks=${stats.hunkCount} +${stats.additions} -${stats.deletions} (Ctrl+O to expand)`;
}

function formatExpandedDiffLines(stats: DiffStats, maxWidth: number): string[] {
  const previewRaw = stats.lines.slice(0, TOOL_DIFF_PREVIEW_LINES).map((line) => hardTruncateLine(line, Math.max(10, maxWidth - 2)));
  // Reuse the existing LLM markdown diff highlighter so tool-row and markdown
  // diff visuals stay consistent.
  const colored = highlightCodeLines(previewRaw.join("\n"), "diff").map((line) => `  ${line}`);
  const hidden = Math.max(0, stats.lines.length - previewRaw.length);
  if (hidden > 0) {
    colored.push(theme.dim(`  ... ${hidden} more diff lines (Ctrl+O to collapse)`));
  }
  return colored;
}

export function formatToolDetailLines(
  details: ToolRowDetails,
  expanded: boolean,
  maxLineWidth: number,
  options: ToolDetailRenderOptions = {},
): string[] {
  const stdoutLines = splitOutputLines(details.stdout);
  const stderrLines = splitOutputLines(details.stderr);
  const hasOutput = stdoutLines.length > 0 || stderrLines.length > 0;
  if (!hasOutput) return [];

  const maxWidth = Math.max(8, maxLineWidth);
  const diffStats = isEditToolFamily(options.toolName) ? parseUnifiedDiff(details.stdout) : null;
  if (!expanded) {
    if (diffStats) return [theme.dim(formatCollapsedDiffSummary(diffStats))];
    return ["  ... output hidden (Ctrl+O to expand)"];
  }

  if (diffStats) {
    const rendered = formatExpandedDiffLines(diffStats, maxWidth);
    const errPreview = stderrLines.slice(0, TOOL_STDERR_PREVIEW_LINES);
    const hiddenErr = Math.max(0, stderrLines.length - errPreview.length);
    for (const line of errPreview) {
      rendered.push(theme.red.dim(`  [stderr] ${hardTruncateLine(line, maxWidth - 11)}`));
    }
    if (hiddenErr > 0) {
      rendered.push(theme.dim(`  ... ${hiddenErr} more stderr lines (Ctrl+O to collapse)`));
    }
    return rendered;
  }

  const outPreview = stdoutLines.slice(0, TOOL_STDOUT_PREVIEW_LINES);
  const errPreview = stderrLines.slice(0, TOOL_STDERR_PREVIEW_LINES);
  const hiddenCount = Math.max(0, stdoutLines.length - outPreview.length) + Math.max(0, stderrLines.length - errPreview.length);

  const rendered: string[] = [];
  for (const line of outPreview) {
    rendered.push(theme.dim(`  ${hardTruncateLine(line, maxWidth - 2)}`));
  }
  for (const line of errPreview) {
    rendered.push(theme.red.dim(`  [stderr] ${hardTruncateLine(line, maxWidth - 11)}`));
  }
  if (hiddenCount > 0) {
    rendered.push(theme.dim(`  ... ${hiddenCount} more lines (Ctrl+O to collapse)`));
  }
  return rendered;
}

function recordValue(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

function stringValue(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function numberValue(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function boolValue(v: unknown, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function normalizeScratchpadDisplayBundle(v: unknown): ScratchpadDisplayBundle | null {
  const rec = recordValue(v);
  if (!rec) return null;
  const rawType = stringValue(rec.type, "text");
  const type = ["json", "image", "markdown", "status", "text"].includes(rawType) ? rawType as ScratchpadDisplayBundle["type"] : "text";
  return {
    type,
    mime: typeof rec.mime === "string" ? rec.mime : undefined,
    data: rec.data,
    width: typeof rec.width === "number" ? rec.width : undefined,
    height: typeof rec.height === "number" ? rec.height : undefined,
  };
}

function normalizeAilangMetadata(v: unknown): AilangCellMetadata | undefined {
  const rec = recordValue(v);
  if (!rec) return undefined;
  const ail = recordValue(rec.ailang);
  if (!ail) return undefined;
  const checkRaw = stringValue(ail.check, "skipped");
  const check: AilangCheckStatus =
    checkRaw === "passed" || checkRaw === "failed" ? checkRaw : "skipped";
  const verifyRaw = stringValue(ail.verify, "skipped");
  const verify: AilangVerifyStatus =
    (["verified", "failed", "unknown", "timeout", "skipped"] as const).includes(verifyRaw as AilangVerifyStatus)
      ? (verifyRaw as AilangVerifyStatus)
      : "skipped";
  const functions: AilangFnVerify[] | undefined = Array.isArray(ail.functions)
    ? ail.functions
        .map((f) => recordValue(f))
        .filter((f): f is Record<string, unknown> => f !== null)
        .map((f) => ({
          function: stringValue(f.function, "<anon>"),
          status: stringValue(f.status, "unknown") as AilangVerifyStatus,
        }))
    : undefined;
  return {
    check,
    verify,
    verifyAvailable: boolValue(ail.verifyAvailable, false),
    committed: boolValue(ail.committed, false),
    ran: boolValue(ail.ran, false),
    functions: functions && functions.length > 0 ? functions : undefined,
    teachPrompt: typeof ail.teachPrompt === "string" ? ail.teachPrompt : undefined,
    notice: typeof ail.notice === "string" ? ail.notice : undefined,
  };
}

function normalizeLeanMetadata(v: unknown): LeanCellMetadata | undefined {
  const rec = recordValue(v);
  if (!rec) return undefined;
  const lean = recordValue(rec.lean);
  if (!lean) return undefined;
  const elaboratedRaw = stringValue(lean.elaborated, "error");
  const elaborated: LeanCellMetadata["elaborated"] =
    elaboratedRaw === "passed" || elaboratedRaw === "failed" || elaboratedRaw === "error" ? elaboratedRaw : "error";
  const proofRaw = stringValue(lean.proof, "error");
  const proof: LeanProofStatus =
    (["verified", "sorry", "axiom_tainted", "failed", "skipped", "error"] as const).includes(proofRaw as LeanProofStatus)
      ? (proofRaw as LeanProofStatus)
      : "error";
  const theorems: LeanTheoremProof[] | undefined = Array.isArray(lean.theorems)
    ? lean.theorems
        .map((t) => recordValue(t))
        .filter((t): t is Record<string, unknown> => t !== null)
        .map((t) => ({
          name: stringValue(t.name, "<anon>"),
          status: stringValue(t.status, "error") as LeanProofStatus,
          axioms: Array.isArray(t.axioms) ? t.axioms.filter((x): x is string => typeof x === "string") : undefined,
        }))
    : undefined;
  return {
    elaborated,
    proof,
    committed: boolValue(lean.committed, false),
    theorems: theorems && theorems.length > 0 ? theorems : undefined,
    sorries: typeof lean.sorries === "number" ? lean.sorries : undefined,
    unexpectedAxioms: Array.isArray(lean.unexpectedAxioms)
      ? lean.unexpectedAxioms.filter((x): x is string => typeof x === "string")
      : undefined,
    teachPrompt: typeof lean.teachPrompt === "string" ? lean.teachPrompt : undefined,
    notice: typeof lean.notice === "string" ? lean.notice : undefined,
  };
}

function normalizeScratchpadCellResult(v: unknown): ScratchpadCellResult | null {
  const rec = recordValue(v);
  if (!rec) return null;
  const language = stringValue(rec.language, "py");
  if (language !== "py" && language !== "js" && language !== "ail" && language !== "lean") return null;
  const ailang = normalizeAilangMetadata(rec.metadata);
  const lean = normalizeLeanMetadata(rec.metadata);
  const displaysRaw = Array.isArray(rec.displays)
    ? rec.displays
    : Array.isArray(rec.display)
      ? rec.display
      : [];
  const displays = displaysRaw
    .map(normalizeScratchpadDisplayBundle)
    .filter((x): x is ScratchpadDisplayBundle => x !== null);
  const result = normalizeScratchpadDisplayBundle(rec.result);
  const errorRec = recordValue(rec.error);
  return {
    index: numberValue(rec.index, 0),
    language: language as ScratchpadCellResult["language"],
    title: stringValue(rec.title, `${language} cell ${numberValue(rec.index, 0) + 1}`),
    code: stringValue(rec.code, ""),
    durationMs: typeof rec.durationMs === "number" ? rec.durationMs : typeof rec.duration_ms === "number" ? rec.duration_ms : undefined,
    exit_code: numberValue(rec.exit_code ?? rec.exitCode, 0),
    stdout: stringValue(rec.stdout, ""),
    stderr: stringValue(rec.stderr, ""),
    displays,
    result: result ?? undefined,
    error: errorRec ? {
      ename: stringValue(errorRec.ename, "Error"),
      evalue: stringValue(errorRec.evalue, ""),
      traceback: Array.isArray(errorRec.traceback) ? errorRec.traceback.filter((x): x is string => typeof x === "string") : [],
    } : undefined,
    executionCount: numberValue(rec.executionCount ?? rec.execution_count, 0),
    cancelled: boolValue(rec.cancelled, false),
    truncated: boolValue(rec.truncated, false),
    metadata: ailang || lean ? { ...(ailang ? { ailang } : {}), ...(lean ? { lean } : {}) } : undefined,
  };
}

export function parseScratchpadCellsJson(cellsJson: string): ScratchpadCellResult[] | null {
  try {
    const parsed = JSON.parse(cellsJson) as unknown;
    if (!Array.isArray(parsed)) return null;
    const cells = parsed
      .map(normalizeScratchpadCellResult)
      .filter((x): x is ScratchpadCellResult => x !== null);
    return cells.length === parsed.length ? cells : null;
  } catch {
    return null;
  }
}

// Color a check/verify status word: green for the "good" outcome, red for a
// definitive failure, yellow for inconclusive (unknown/timeout/skipped).
function colorAilangStatus(status: string): string {
  if (status === "passed" || status === "verified") return theme.green(status);
  if (status === "failed") return theme.red(status);
  return theme.yellow(status);
}

function ailangStatusLines(meta: AilangCellMetadata): string[] {
  // Only blame Z3 when the check passed — when check fails, ai-check never runs
  // the verifier, so "Z3 unavailable" would be misleading.
  const z3Unavailable = !meta.verifyAvailable && meta.check === "passed";
  const verifyCell = z3Unavailable
    ? theme.yellow(`${meta.verify} (Z3 unavailable)`)
    : colorAilangStatus(meta.verify);
  const parts = [
    `check ${colorAilangStatus(meta.check)}`,
    `verify ${verifyCell}`,
    `committed ${meta.committed ? theme.green("yes") : theme.dim("no")}`,
  ];
  if (meta.ran) parts.push(`ran ${theme.green("yes")}`);
  const lines = [theme.dim("ailang: ") + parts.join(theme.dim(" · "))];
  if (meta.functions && meta.functions.length > 0) {
    for (const f of meta.functions) {
      lines.push(theme.dim(`  ${f.function}: `) + colorAilangStatus(f.status));
    }
  }
  if (meta.notice) lines.push(theme.yellow(`  ${meta.notice}`));
  if (meta.teachPrompt) lines.push(theme.dim("  (AILANG teaching guide loaded — see output)"));
  return lines;
}

function colorLeanStatus(status: string): string {
  if (status === "passed" || status === "verified") return theme.green(status);
  if (status === "failed" || status === "error" || status === "sorry") return theme.red(status);
  return theme.yellow(status);
}

function leanStatusLines(meta: LeanCellMetadata): string[] {
  const parts = [
    `elaboration ${colorLeanStatus(meta.elaborated)}`,
    `proof ${colorLeanStatus(meta.proof)}`,
    `committed ${meta.committed ? theme.green("yes") : theme.dim("no")}`,
  ];
  const lines = [theme.dim("lean: ") + parts.join(theme.dim(" · "))];
  if (meta.theorems && meta.theorems.length > 0) {
    for (const t of meta.theorems) {
      const ax = t.axioms && t.axioms.length > 0 ? theme.dim(` axioms=[${t.axioms.join(", ")}]`) : "";
      lines.push(theme.dim(`  ${t.name}: `) + colorLeanStatus(t.status) + ax);
    }
  }
  if (meta.unexpectedAxioms && meta.unexpectedAxioms.length > 0) {
    lines.push(theme.yellow(`  unexpected axioms: ${meta.unexpectedAxioms.join(", ")}`));
  }
  if (typeof meta.sorries === "number" && meta.sorries > 0) lines.push(theme.red(`  sorries: ${meta.sorries}`));
  if (meta.notice) lines.push(theme.yellow(`  ${meta.notice}`));
  if (meta.teachPrompt) lines.push(theme.dim("  (Lean 4 teaching guide loaded - see output)"));
  return lines;
}

function scratchpadStatusIcon(cell: ScratchpadCellResult): string {
  return cell.exit_code === 0 && !cell.error ? "✓" : "✗";
}

function scratchpadDurationSuffix(cell: ScratchpadCellResult): string {
  return typeof cell.durationMs === "number" ? ` (${Math.max(0, Math.round(cell.durationMs))}ms)` : "";
}

function formatScratchpadOutputLines(
  lines: string[],
  maxLines: number,
  expanded: boolean,
  indent: string,
  maxWidth: number,
  color: (s: string) => string,
  label?: string,
): string[] {
  if (lines.length === 0) return [];
  const limit = expanded ? lines.length : maxLines;
  const shown = lines.slice(0, limit);
  const hidden = Math.max(0, lines.length - shown.length);
  const labelPrefix = label ? `[${label}] ` : "";
  const rendered = shown.map((line) => color(`${indent}${labelPrefix}${hardTruncateLine(line, maxWidth - indent.length - labelPrefix.length)}`));
  if (hidden > 0) rendered.push(theme.dim(`${indent}... ${hidden} more lines (Ctrl+O to ${expanded ? "collapse" : "expand"})`));
  return rendered;
}

function renderScratchpadMarkdownLines(text: string, maxWidth: number, expanded: boolean): string[] {
  const trimmed = trimSegmentsForLiveRender(segmentStreamMarkdown(text), expanded ? 80 : 12);
  const lines: string[] = [];
  for (const seg of trimmed.segments) {
    if (seg.kind === "json_bare" || normalizeJsonLang(seg.lang) === "json") {
      lines.push(...highlightJsonLines(seg.text));
    } else if (seg.kind === "code_complete" || seg.kind === "code_open") {
      lines.push(...highlightCodeLines(seg.text, seg.lang));
    } else {
      lines.push(...splitOutputLines(seg.text).map((line) => hardTruncateLine(line, maxWidth)));
    }
  }
  if (trimmed.truncated) lines.push(theme.dim(`... more markdown (Ctrl+O to ${expanded ? "collapse" : "expand"})`));
  return lines;
}

function renderScratchpadDisplayBundle(bundle: ScratchpadDisplayBundle, maxWidth: number, expanded: boolean): string[] {
  if (bundle.type === "json") {
    return highlightJsonLines(JSON.stringify(bundle.data, null, 2));
  }
  if (bundle.type === "markdown") {
    return renderScratchpadMarkdownLines(String(bundle.data ?? ""), maxWidth, expanded);
  }
  if (bundle.type === "image") {
    const rec = recordValue(bundle.data);
    const path = stringValue(rec?.path, typeof bundle.data === "string" ? bundle.data : "<inline>");
    const mime = bundle.mime ?? stringValue(rec?.mime, "image/*");
    const width = bundle.width ?? numberValue(rec?.width, 0);
    const height = bundle.height ?? numberValue(rec?.height, 0);
    const dims = width > 0 && height > 0 ? ` (${width}x${height} ${mime})` : ` (${mime})`;
    return [theme.dim(`[image: ${path}${dims}]`)];
  }
  if (bundle.type === "status") return [theme.dim(String(bundle.data ?? ""))];
  return splitOutputLines(String(bundle.data ?? "")).map((line) => hardTruncateLine(line, maxWidth));
}

/** True when any cell carries an image display/result bundle. */
export function scratchpadCellsHaveImage(cells: ScratchpadCellResult[]): boolean {
  return cells.some(
    (cell) => cell.displays.some((d) => d.type === "image") || cell.result?.type === "image",
  );
}

const SCRATCHPAD_DEFAULT_EXPANDED_CELL_LIMIT = 2;

/** A card defaults to expanded when it is small, errored, or emitted an image. */
export function shouldExpandScratchpadCard(cells: ScratchpadCellResult[]): boolean {
  return (
    cells.length <= SCRATCHPAD_DEFAULT_EXPANDED_CELL_LIMIT ||
    cells.some((cell) => cell.exit_code !== 0 || Boolean(cell.error)) ||
    scratchpadCellsHaveImage(cells)
  );
}

export function formatScratchpadCardHeader(cells: ScratchpadCellResult[]): string {
  const passed = cells.filter((cell) => cell.exit_code === 0 && !cell.error).length;
  const failed = Math.max(0, cells.length - passed);
  const totalDuration = cells.reduce((sum, cell) => sum + (typeof cell.durationMs === "number" ? cell.durationMs : 0), 0);
  const duration = totalDuration > 0 ? ` · ${Math.round(totalDuration)}ms` : "";
  return `SCRATCHPAD · ${cells.length} cell${cells.length === 1 ? "" : "s"} · ✓${passed} ✗${failed}${duration}`;
}

export function scratchpadImageMaxRowsForTerminal(terminalRows: number | undefined): number | undefined {
  if (!Number.isFinite(terminalRows) || !terminalRows || terminalRows <= 0) return undefined;
  return Math.max(1, terminalRows - 8);
}

/**
 * Build the ordered segment list for a scratchpad card body (header excluded — the
 * caller prepends it). Text runs accumulate the existing highlighted/dim lines;
 * an image bundle becomes an `image` segment (real pixels) when the terminal
 * supports it, otherwise its text fallback stays inline within a text segment.
 *
 * When `images` is provided, `Image` instances are reused by stable id so
 * redraws replace rather than stack. Tests may omit it.
 */
export function renderScratchpadCardLines(
  cells: ScratchpadCellResult[],
  expanded: boolean,
  maxLineWidth: number,
  images?: Map<string, ScratchpadCardImageEntry>,
  maxImageRows?: number,
): ScratchpadSegment[] {
  const maxWidth = Math.max(8, maxLineWidth);
  const imageRows = maxImageRows && maxImageRows > 0 ? Math.floor(maxImageRows) : undefined;
  const visibleCells = expanded ? cells : cells.slice(0, 1);
  const segments: ScratchpadSegment[] = [];
  let buf: string[] = [];
  const pushLines = (...ls: string[]) => { for (const l of ls) buf.push(l); };
  const flush = () => {
    while (buf.length > 0 && buf[buf.length - 1] === "") buf.pop();
    if (buf.length > 0) segments.push({ kind: "text", lines: buf });
    buf = [];
  };

  const emitBundle = (bundle: ScratchpadDisplayBundle, idKey: string) => {
    if (bundle.type !== "image") {
      for (const line of renderScratchpadDisplayBundle(bundle, maxWidth - 2, expanded)) pushLines(`  ${line}`);
      return;
    }
    // Collapsed cards never draw pixels — a compact one-liner stands in. Image
    // cards default to expanded (see upsertScratchpadCard), so this is only seen after
    // a deliberate collapse.
    if (!expanded) {
      pushLines(theme.dim("  [image — Ctrl+O to expand]"));
      return;
    }
    // Inline base64 is the real-image path; a record-shaped `data` (artifact
    // path reference, no inline bytes) keeps the existing text placeholder.
    const base64 = typeof bundle.data === "string" ? bundle.data : "";
    if (!base64) {
      for (const line of renderScratchpadDisplayBundle(bundle, maxWidth - 2, expanded)) pushLines(`  ${line}`);
      return;
    }
    const mime = bundle.mime ?? "image/png";
    const existing = images?.get(idKey);
    const sameData = existing != null && existing.base64 === base64;
    // Reuse cached fallback art (non-graphics terminals): re-decoding the PNG on
    // every render/Ctrl+O would be wasteful, and it's deterministic per width.
    if (
      sameData &&
      !existing.image &&
      existing.fallbackLines &&
      existing.fallbackWidth === maxWidth &&
      existing.fallbackMaxRows === imageRows
    ) {
      for (const line of existing.fallbackLines) pushLines(`  ${line}`);
      return;
    }
    const reuse = sameData && existing.image ? existing.image : null;
    const seg = makeImageSegment(base64, mime, {
      cardWidth: maxWidth,
      maxRows: imageRows,
      imageId: existing?.image?.getImageId(),
      reuse,
    });
    if (seg.kind === "image" && seg.image) {
      images?.set(idKey, { image: seg.image, base64 });
      flush();              // close the preceding text run
      segments.push(seg);   // image is its own atomic segment (never sliced)
    } else if (seg.kind === "image") {
      // No graphics protocol → half-block art or a text placeholder, inline as
      // text. Cache it keyed by width so we don't re-decode next render.
      images?.set(idKey, { image: null, base64, fallbackWidth: maxWidth, fallbackMaxRows: imageRows, fallbackLines: seg.fallback });
      for (const line of seg.fallback) pushLines(`  ${line}`);
    }
  };

  for (const cell of visibleCells) {
    const idx = Math.max(1, cell.index + 1);
    const title = cell.title || `${cell.language} cell ${idx}`;
    pushLines(`${scratchpadStatusIcon(cell)} [${idx}/${cells.length}] ${title}${scratchpadDurationSuffix(cell)}`);
    const ailMeta = cell.metadata?.ailang;
    if (ailMeta) {
      for (const line of ailangStatusLines(ailMeta)) pushLines(`  ${line}`);
    }
    const leanMeta = cell.metadata?.lean;
    if (leanMeta) {
      for (const line of leanStatusLines(leanMeta)) pushLines(`  ${line}`);
    }
    const code = cell.code ?? "";
    if (code.trim() !== "") {
      for (const line of highlightCodeLines(code, cell.language)) pushLines(`  ${line}`);
    }
    pushLines(theme.dim("  ─ Output"));
    pushLines(...formatScratchpadOutputLines(splitOutputLines(cell.stdout), TOOL_STDOUT_PREVIEW_LINES, expanded, "  ", maxWidth, theme.dim));
    pushLines(...formatScratchpadOutputLines(splitOutputLines(cell.stderr), TOOL_STDERR_PREVIEW_LINES, expanded, "  ", maxWidth, theme.red.dim, "stderr"));
    cell.displays.forEach((display, di) => emitBundle(display, `${cell.index}:d${di}`));
    if (cell.result) emitBundle(cell.result, `${cell.index}:r`);
    if (cell.error) {
      pushLines(theme.red.dim(`  [error] ${cell.error.ename}: ${cell.error.evalue}`));
      const traceback = expanded ? cell.error.traceback : cell.error.traceback.slice(0, 4);
      for (const line of traceback) pushLines(theme.red.dim(`  ${hardTruncateLine(line, maxWidth - 2)}`));
      const hidden = Math.max(0, cell.error.traceback.length - traceback.length);
      if (hidden > 0) pushLines(theme.dim(`  ... ${hidden} more lines (Ctrl+O to expand)`));
    }
    if (cell.truncated) pushLines(theme.dim("  [truncated]"));
    pushLines("");
  }
  if (!expanded && cells.length > visibleCells.length) {
    pushLines(theme.dim(`... ${cells.length - visibleCells.length} more cells (Ctrl+O to expand)`));
  }
  flush();
  return segments;
}

/**
 * Flatten a segment list back to plain text lines (image segments contribute
 * their text fallback, real `Image` segments contribute nothing). Used by tests
 * and the regression assertion that text-only cards are byte-identical to the
 * old flattened output.
 */
export function scratchpadSegmentsToText(segments: ScratchpadSegment[]): string[] {
  const out: string[] = [];
  for (const seg of segments) {
    if (seg.kind === "text") out.push(...seg.lines);
    else if (!seg.image) out.push(...seg.fallback);
  }
  return out;
}

export function shouldCoalesceToolRowRender(
  lastRenderMs: number | undefined,
  nowMs: number,
  status: ToolRowRenderStatus,
  intervalMs = TOOL_RENDER_COALESCE_MS,
): boolean {
  if (status === "done" || status === "failed") return false;
  if (lastRenderMs === undefined) return false;
  return nowMs - lastRenderMs < intervalMs;
}

export function shouldGroupReadFileCalls(calls: DelegatedCall[]): boolean {
  let count = 0;
  for (const call of calls) {
    if (call.tool === "ReadFile") count += 1;
    if (count >= 2) return true;
  }
  return false;
}

function readFileTargetMeta(call: DelegatedCall): string {
  const start = call.start ?? 1;
  const end = call.end ?? 200;
  return `${call.path ?? "unknown"} lines ${start}-${end}`.trim();
}

export function formatGroupedReadFileChildRow(
  status: ToolRowStatus,
  target: string,
  exitCode?: number,
  truncated = false,
  extraBadge?: string,
): string {
  const extraMeta = typeof exitCode === "number" ? ` exit=${exitCode}` : "";
  const badgeParts = [truncated ? "[truncated]" : "", extraBadge ?? ""].filter((x) => x.trim().length > 0);
  const badge = badgeParts.length > 0 ? ` ${badgeParts.join(" ")}` : "";
  return `    [${status}] ${target}${extraMeta}${badge}`;
}

export function formatReadFileGroupHeader(total: number, done: number, failed: number): string {
  const base = `  [group] ReadFile (${total})`;
  if (done + failed <= 0) return base;
  if (done + failed < total) return `${base} running (${done}/${total} done, failed=${failed})`;
  if (failed > 0) return `${base} failed (${done}/${total} done, failed=${failed})`;
  return `${base} done`;
}

export function computeMissingDoneResultIds(expectedIds: string[], seenIds: Set<string>): string[] {
  const missing: string[] = [];
  for (const id of expectedIds) {
    if (!seenIds.has(id)) missing.push(id);
  }
  return missing;
}

interface WaitStateSnapshot {
  state: RunState;
  sinceMs: number;
}

function isWaitingState(state: RunState): boolean {
  // `resuming` spins: a respawned child is folding the journal. A park does not: nothing runs here.
  return state === "thinking" || state === "tools_wait" || state === "tools_run" || state === "resuming";
}

export function shouldLockPlainInput(
  awaitingTask: boolean,
  taskDone: boolean,
  value: string,
): boolean {
  return !awaitingTask && !taskDone && value.length > 0 && !value.startsWith("/");
}

/**
 * Where a non-slash line goes. `wake_reply` first (PLAN-002 W4 Part 5's parked input route): while
 * a `wake_request` is outstanding, plain input answers it as `operator_input` and bypasses
 * `shouldLockPlainInput`. The other routes are handleCommand's existing branches, in their order.
 */
export type PlainInputRoute = "wake_reply" | "initial_task" | "follow_up" | "locked" | "other";

export function plainInputRoute(
  awaitingTask: boolean,
  taskDone: boolean,
  parkedRequestId: string | null,
  value: string,
): PlainInputRoute {
  const plain = value.length > 0 && !value.startsWith("/");
  if (parkedRequestId !== null && plain) return "wake_reply";
  if (awaitingTask && plain) return "initial_task";
  if (taskDone && plain) return "follow_up";
  if (shouldLockPlainInput(awaitingTask, taskDone, value)) return "locked";
  return "other";
}

/** The `wake_reply` an operator's line becomes while parked. */
export function operatorInputReply(requestId: string, content: string): WakeReply {
  return { request_id: requestId, wait_id: "", outcome: "operator_input", detail: content };
}

function initialExtensionsFromEnv(): string {
  const raw = (process.env.CORE_EXT_ORDER ?? "").trim();
  if (raw === "") return "";
  const names = raw
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  if (names.length === 0) return "";
  return names.join(", ");
}

function extensionNamesFromEnv(): string[] {
  const raw = (process.env.CORE_EXT_ORDER ?? "").trim();
  if (raw === "") return [];
  return raw
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

export function hasScratchpadExtension(extensions?: string[]): boolean {
  const names = extensions ?? extensionNamesFromEnv();
  return names.some((name) => {
    const clean = name.trim();
    return clean === "scratchpad" || clean.startsWith("scratchpad#");
  });
}

export function shouldRenderThinkingAfterStream(streamedSteps: Set<number>, step: number): boolean {
  return !streamedSteps.has(step);
}

interface TaggedSplit {
  think: string;
  answer: string;
}

export function extractTaggedThinkAnswer(text: string): TaggedSplit | null {
  const raw = text ?? "";
  const lower = raw.toLowerCase();
  // <plan> is the same convention under a different name. SYSTEM.md mandates
  // <plan> rather than <thinking> because Anthropic's ToS classifier blocks a
  // system prompt that instructs the model to emit its internal reasoning in a
  // <thinking> block — measured 2026-11-04 on claude-opus-5.5 via OpenRouter,
  // which refused every request with the old preamble (native_finish_reason
  // "refusal"). A plan is the same pre-answer material, so it folds into the
  // same "think" panel; nothing here distinguishes the two.
  const tags: Array<{ open: string; close: string }> = [
    { open: "<thinking>", close: "</thinking>" },
    { open: "<think>", close: "</think>" },
    { open: "<plan>", close: "</plan>" },
  ];
  let best: { openIdx: number; bodyStart: number; closeIdx: number; closeLength: number } | null = null;
  for (const tag of tags) {
    let searchFrom = 0;
    while (searchFrom < lower.length) {
      const openIdx = lower.indexOf(tag.open, searchFrom);
      if (openIdx < 0) break;
      const bodyStart = openIdx + tag.open.length;
      const closeIdx = lower.indexOf(tag.close, bodyStart);
      if (closeIdx < 0) break;
      if (!best || openIdx > best.openIdx) {
        best = { openIdx, bodyStart, closeIdx, closeLength: tag.close.length };
      }
      searchFrom = bodyStart;
    }
  }
  if (!best) return null;
  const think = raw.slice(best.bodyStart, best.closeIdx).trim();
  const answer = raw.slice(best.closeIdx + best.closeLength).trim();
  return { think, answer };
}

export function stripThinkTags(text: string): string {
  return text
    .replace(/<\/?\s*(?:think(?:ing)?|plan)\s*>/gi, "")
    .replace(/(?:^|[\s`])<\/?(?:t|th|thi|thin|think|thinki|thinkin|thinking|pl|pla|plan)>/gi, (m) => m.match(/^\s/) ? m[0]! : "")
    .replace(/^(?:hinking|inking|nking|king|ing|ng|g|lan|an)>/i, "");
}

// Strip BOTH the tags AND the body content of <thinking>...</thinking>
// blocks. Used for live streaming render so the user sees just the answer
// (or a placeholder) instead of the model's reasoning leaking through
// before the closing tag arrives.
//
// Handles three states:
//   - Closed block: <thinking>foo</thinking>bar → "[thinking]\nbar"
//   - Open block (mid-stream): <thinking>foo → "[thinking…]"
//   - No block: foo → "foo" (after standard tag-strip)
//
// Returns the visible portion only; the full thinking content is still
// preserved in the underlying buffer for the final render path
// (extractTaggedThinkAnswer at thinking_stream_end).
export function stripThinkBlocksForLive(text: string): string {
  if (!text) return "";
  // Strip closed <thinking>...</thinking> blocks (case-insensitive,
  // tolerant of <think>/<thinking>/<plan>). Replace with a single placeholder
  // so the user knows reasoning is happening but not what it says.
  let out = text.replace(/<(?:think(?:ing)?|plan)\s*>[\s\S]*?<\/(?:think(?:ing)?|plan)\s*>/gi, "[thinking]\n");
  // Strip an unclosed trailing <thinking>... — anything from the open
  // tag to end-of-buffer. This is the in-flight case where the model
  // hasn't emitted </thinking> yet. Show a thinking placeholder.
  const openMatch = out.match(/<(?:think(?:ing)?|plan)\s*>[\s\S]*$/i);
  if (openMatch) {
    out = out.slice(0, openMatch.index!) + "[thinking…]";
  }
  // Final pass: strip any orphan tag fragments left behind by
  // partial-token mid-stream parsing.
  return stripThinkTags(out);
}

export function applyToolProgressCounters(
  counters: ToolBatchCounters,
  results: DelegatedResult[],
): ToolBatchCounters {
  const nextSeen = new Set(counters.seen);
  let done = counters.done;
  let failed = counters.failed;
  for (const result of results) {
    if (nextSeen.has(result.tool_call_id)) continue;
    nextSeen.add(result.tool_call_id);
    if (result.exit_code === 0) done += 1;
    else failed += 1;
  }
  return {
    total: counters.total,
    done,
    failed,
    running: Math.max(0, counters.total - done - failed),
    seen: nextSeen,
  };
}

export function formatCount(n: number): string {
  if (n < 1_000) return `${n}`;
  if (n < 1_000_000) {
    const k = (n / 1_000).toFixed(1);
    if (n >= 100_000) return `${k.replace(/\.0$/, "")}k`;
    return `${k}k`;
  }
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function formatContextUsage(tokensEst: number, limit: number): string {
  if (limit <= 0) return `ctx: ${formatCount(tokensEst)}`;
  const pct = Math.round((tokensEst * 100) / limit);
  return `ctx: ${formatCount(tokensEst)}/${formatCount(limit)} (${pct}%)`;
}

export function colorizeContextUsageSegment(
  segment: string,
  tokensEst: number,
  limit: number,
  baseColor: (s: string) => string,
): string {
  if (limit > 0) {
    const ratio = tokensEst / limit;
    if (ratio >= 0.9) return theme.red(segment);
    if (ratio >= 0.75) return theme.yellow(segment);
  }
  return baseColor(segment);
}

// ---------------------------------------------------------------------------
// AgentUI
// ---------------------------------------------------------------------------


type ResumeView = Extract<AgentEvent, { type: "session_resume_view" }>;

function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/**
 * The folded history and D6's marker line, as text (PLAN-003 P3 Part 5). Pure so it is testable
 * without a terminal. The marker names what ADR-003 D6 says the TUI names: the resume count, the
 * last boundary's reason, both profiles on a switch, and the dangling tool calls a crash left — plus
 * the provider calls carried, which is the step count continuing across the process.
 *
 * The system prompt is summarised, not printed: it is the profile's, it can be thousands of lines,
 * and the operator did not write it. Tool results are one clipped line each.
 */
export function formatResumedHistory(
  messages: unknown[],
  view: ResumeView,
): { history: Array<{ text: string; dim: boolean }>; marker: string } {
  const history: Array<{ text: string; dim: boolean }> = [];
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    const role = typeof m.role === "string" ? m.role : "";
    const content = typeof m.content === "string" ? m.content : "";
    if (role === "system") {
      history.push({ text: `[system prompt, ${content.length} chars]`, dim: true });
    } else if (role === "user") {
      history.push({ text: `> ${clip(content, 400)}`, dim: false });
    } else if (role === "assistant") {
      if (content.trim() !== "") history.push({ text: clip(content, 400), dim: false });
      const calls = Array.isArray(m.tool_calls) ? (m.tool_calls as Array<Record<string, unknown>>) : [];
      for (const c of calls) {
        const name = typeof c.name === "string" ? c.name : "?";
        const args = typeof c.arguments === "string" ? c.arguments : "";
        history.push({ text: `→ ${name}(${clip(args, 120)})`, dim: true });
      }
    } else if (role === "tool") {
      history.push({ text: `  ${clip(content, 160)}`, dim: true });
    }
  }
  const parts = [`── resumed session #${view.resume_count}`, `last boundary: ${view.boundary_detail}`];
  if (view.profile_from !== view.profile_to) parts.push(`profile ${view.profile_from} → ${view.profile_to}`);
  if (view.head_replaced) parts.push("system prompt replaced");
  if (view.forced) parts.push("forced");
  if (view.profile_from !== view.profile_to && view.ext_artifacts_empty) parts.push("extension artifacts reset");
  if (view.dangling.length > 0) {
    parts.push(`stripped ${view.dangling.length} dangling tool call(s): ${view.dangling.join(", ")}`);
  }
  parts.push(`${view.messages} messages, ${view.provider_calls_completed} provider call(s) carried`);
  parts.push(view.suspended ? "the suspended run is held — send a message to continue it" : "send a message to continue");
  return { history, marker: `${parts.join(" · ")} ──` };
}
