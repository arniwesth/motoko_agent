// src/tui/src/ui/git-inspect.ts
//
// Pure read-only Git repository inspection helpers for Motoko's composer branch
// chip and native Tern Git / Branch overlay (`/git`, `/branch`, branch chip click).
// All git invocations use execFileSync with argv arrays (never a shell) and
// bounded timeouts/output caps so large repos or lockfiles cannot stall the UI.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export type GitFileSection = "staged" | "unstaged" | "untracked";
export type GitOverlayTab = "changes" | "commits" | "branches";

export interface GitChangedFile {
  readonly id: string;
  readonly path: string;
  readonly origPath?: string;
  readonly section: GitFileSection;
  readonly code: string;
  readonly added?: number;
  readonly removed?: number;
}

export interface GitCommitInfo {
  readonly hash: string;
  readonly fullHash: string;
  readonly subject: string;
  readonly author: string;
  readonly relativeDate: string;
  readonly refs: string;
}

export interface GitBranchInfo {
  readonly name: string;
  readonly current: boolean;
  readonly upstream?: string;
  readonly ahead: number;
  readonly behind: number;
  readonly gone: boolean;
  readonly commit: string;
  readonly subject: string;
}

export interface GitSummary {
  readonly branch: string;
  readonly detached: boolean;
  readonly commit: string;
  readonly upstream?: string;
  readonly ahead: number;
  readonly behind: number;
  readonly stagedCount: number;
  readonly modifiedCount: number;
  readonly untrackedCount: number;
  readonly conflictedCount: number;
}

export interface GitSnapshot extends GitSummary {
  readonly available: boolean;
  readonly repoRoot: string;
  readonly files: readonly GitChangedFile[];
  readonly commits: readonly GitCommitInfo[];
  readonly branches: readonly GitBranchInfo[];
  readonly capturedAt: number;
  readonly error?: string;
}

export interface GitInspectDeps {
  readonly execGit?: (args: readonly string[], cwd: string) => string;
  readonly readFile?: (absPath: string) => Buffer;
  readonly statPath?: (absPath: string) => { isDirectory: () => boolean; size: number };
  readonly listDir?: (absPath: string) => string[];
  readonly now?: () => number;
}

const GIT_TIMEOUT_MS = 2500;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const MAX_DIFF_LINES = 500;
const MAX_DIFF_BYTES = 48 * 1024;
const MAX_UNTRACKED_LINES = 300;
const MAX_UNTRACKED_BYTES = 48 * 1024;
const MAX_COMMITS = 25;

function defaultExecGit(args: readonly string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function defaultReadFile(absPath: string): Buffer {
  return fs.readFileSync(absPath);
}

function defaultStatPath(absPath: string): { isDirectory: () => boolean; size: number } {
  const st = fs.statSync(absPath);
  return { isDirectory: () => st.isDirectory(), size: st.size };
}

function defaultListDir(absPath: string): string[] {
  return fs.readdirSync(absPath);
}

/** Map a file path to a syntax language id understood by Tern's `<diff>`. */
export function gitLangForPath(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".ail":
      return "ailang";
    case ".ts":
    case ".tsx":
    case ".mts":
    case ".cts":
      return "typescript";
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".json":
    case ".jsonc":
      return "json";
    case ".md":
    case ".mdx":
      return "markdown";
    case ".rs":
      return "rust";
    case ".py":
      return "python";
    case ".go":
      return "go";
    case ".sh":
    case ".bash":
    case ".zsh":
      return "bash";
    case ".css":
      return "css";
    case ".html":
    case ".htm":
      return "html";
    case ".toml":
      return "toml";
    case ".yml":
    case ".yaml":
      return "yaml";
    default:
      return undefined;
  }
}

export function isGitSummaryDirty(s: GitSummary | null | undefined): boolean {
  if (!s) return false;
  return s.stagedCount > 0 || s.modifiedCount > 0 || s.untrackedCount > 0 || s.conflictedCount > 0;
}

export function describeGitSummary(s: GitSummary): string {
  const parts: string[] = [s.branch || (s.commit ? `detached@${s.commit}` : "git")];
  const counts: string[] = [];
  if (s.conflictedCount > 0) counts.push(`${s.conflictedCount} conflicted`);
  if (s.stagedCount > 0) counts.push(`${s.stagedCount} staged`);
  if (s.modifiedCount > 0) counts.push(`${s.modifiedCount} modified`);
  if (s.untrackedCount > 0) counts.push(`${s.untrackedCount} untracked`);
  if (counts.length > 0) {
    parts.push(counts.join(", "));
  } else {
    parts.push("clean");
  }
  if (s.upstream) {
    if (s.ahead > 0 && s.behind > 0) {
      parts.push(`${s.ahead} ahead, ${s.behind} behind ${s.upstream}`);
    } else if (s.ahead > 0) {
      parts.push(`${s.ahead} ahead of ${s.upstream}`);
    } else if (s.behind > 0) {
      parts.push(`${s.behind} behind ${s.upstream}`);
    }
  }
  return parts.join(" · ");
}

interface ParsedStatusV2 {
  summary: GitSummary;
  files: GitChangedFile[];
}

/** Parse `git status --porcelain=v2 --branch` output into summary + changed files. */
export function parsePorcelainV2(raw: string): ParsedStatusV2 {
  let branch = "";
  let detached = false;
  let commit = "";
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  let stagedCount = 0;
  let modifiedCount = 0;
  let untrackedCount = 0;
  let conflictedCount = 0;
  const files: GitChangedFile[] = [];

  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# ")) {
      if (line.startsWith("# branch.oid ")) {
        const oid = line.slice("# branch.oid ".length).trim();
        commit = oid === "(initial)" ? "" : oid.slice(0, 7);
      } else if (line.startsWith("# branch.head ")) {
        const head = line.slice("# branch.head ".length).trim();
        if (head === "(detached)") {
          detached = true;
        } else {
          branch = head;
        }
      } else if (line.startsWith("# branch.upstream ")) {
        upstream = line.slice("# branch.upstream ".length).trim() || undefined;
      } else if (line.startsWith("# branch.ab ")) {
        const m = /^\+(\d+)\s+-(\d+)$/.exec(line.slice("# branch.ab ".length).trim());
        if (m) {
          ahead = Number.parseInt(m[1]!, 10) || 0;
          behind = Number.parseInt(m[2]!, 10) || 0;
        }
      }
      continue;
    }

    // Ordinary changed entry:
    // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    if (line.startsWith("1 ")) {
      const m = /^1 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/.exec(line);
      if (!m) continue;
      const x = m[1]!;
      const y = m[2]!;
      const filePath = m[3]!;
      if (x !== ".") {
        stagedCount += 1;
        files.push({ id: `staged:${filePath}`, path: filePath, section: "staged", code: x });
      }
      if (y !== ".") {
        modifiedCount += 1;
        files.push({ id: `unstaged:${filePath}`, path: filePath, section: "unstaged", code: y });
      }
      continue;
    }

    // Renamed or copied entry:
    // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <Xscore> <path>\t<origPath>
    if (line.startsWith("2 ")) {
      const m = /^2 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/.exec(line);
      if (!m) continue;
      const x = m[1]!;
      const y = m[2]!;
      const rest = m[3]!;
      const tabIdx = rest.indexOf("\t");
      const filePath = tabIdx >= 0 ? rest.slice(0, tabIdx) : rest;
      const origPath = tabIdx >= 0 ? rest.slice(tabIdx + 1) : undefined;
      if (x !== ".") {
        stagedCount += 1;
        files.push({
          id: `staged:${filePath}`,
          path: filePath,
          origPath,
          section: "staged",
          code: x,
        });
      }
      if (y !== ".") {
        modifiedCount += 1;
        files.push({
          id: `unstaged:${filePath}`,
          path: filePath,
          origPath,
          section: "unstaged",
          code: y,
        });
      }
      continue;
    }

    // Unmerged / conflicted entry:
    // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    if (line.startsWith("u ")) {
      const m = /^u (..)\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line);
      if (!m) continue;
      const filePath = m[2]!;
      conflictedCount += 1;
      files.push({
        id: `unstaged:${filePath}`,
        path: filePath,
        section: "unstaged",
        code: "U",
      });
      continue;
    }

    // Untracked entry: `? <path>`
    if (line.startsWith("? ")) {
      const filePath = line.slice(2);
      if (!filePath) continue;
      untrackedCount += 1;
      files.push({
        id: `untracked:${filePath}`,
        path: filePath,
        section: "untracked",
        code: "?",
      });
    }
  }

  if (detached && !branch) {
    branch = commit ? `detached@${commit}` : "detached";
  }

  // Order cleanly: staged first, then unstaged/modified, then untracked.
  const sectionRank: Record<GitFileSection, number> = { staged: 0, unstaged: 1, untracked: 2 };
  files.sort((a, b) => sectionRank[a.section] - sectionRank[b.section] || a.path.localeCompare(b.path));

  return {
    summary: {
      branch,
      detached,
      commit,
      upstream,
      ahead,
      behind,
      stagedCount,
      modifiedCount,
      untrackedCount,
      conflictedCount,
    },
    files,
  };
}

/** Parse `git diff --numstat` output into a map of path -> { added, removed }. */
export function parseNumstat(raw: string): Map<string, { added?: number; removed?: number }> {
  const map = new Map<string, { added?: number; removed?: number }>();
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const addRaw = parts[0]!;
    const delRaw = parts[1]!;
    // Handle rename syntax `old => new` or plain path
    const pathField = parts.slice(2).join("\t");
    const added = addRaw === "-" ? undefined : Number.parseInt(addRaw, 10);
    const removed = delRaw === "-" ? undefined : Number.parseInt(delRaw, 10);
    map.set(pathField, {
      added: Number.isFinite(added) ? added : undefined,
      removed: Number.isFinite(removed) ? removed : undefined,
    });
  }
  return map;
}

/** Parse `git log --format=%h%x1f%H%x1f%s%x1f%an%x1f%ar%x1f%D`. */
export function parseCommits(raw: string): GitCommitInfo[] {
  const commits: GitCommitInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const fields = line.split("\x1f");
    if (fields.length < 5) continue;
    commits.push({
      hash: fields[0] ?? "",
      fullHash: fields[1] ?? fields[0] ?? "",
      subject: fields[2] ?? "",
      author: fields[3] ?? "",
      relativeDate: fields[4] ?? "",
      refs: (fields[5] ?? "").trim(),
    });
  }
  return commits;
}

/**
 * Parse `git branch --sort=-committerdate --format=%(HEAD)%x1f%(refname:short)%x1f%(upstream:short)%x1f%(upstream:track,nobracket)%x1f%(objectname:short)%x1f%(contents:subject)`.
 */
export function parseBranches(raw: string): GitBranchInfo[] {
  const branches: GitBranchInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const fields = line.split("\x1f");
    if (fields.length < 5) continue;
    const current = (fields[0] ?? "").trim() === "*";
    const name = (fields[1] ?? "").trim();
    if (!name) continue;
    const upstream = (fields[2] ?? "").trim() || undefined;
    const track = (fields[3] ?? "").trim();
    const aheadMatch = /ahead\s+(\d+)/.exec(track);
    const behindMatch = /behind\s+(\d+)/.exec(track);
    const gone = track.includes("gone");
    branches.push({
      name,
      current,
      upstream,
      ahead: aheadMatch ? Number.parseInt(aheadMatch[1]!, 10) : 0,
      behind: behindMatch ? Number.parseInt(behindMatch[1]!, 10) : 0,
      gone,
      commit: (fields[4] ?? "").trim(),
      subject: (fields[5] ?? "").trim(),
    });
  }
  // Pin the checked-out branch first while preserving committerdate order for the rest.
  branches.sort((a, b) => (a.current === b.current ? 0 : a.current ? -1 : 1));
  return branches;
}

/** Fast branch + working-tree counts summary for the composer bar chip. */
export function collectGitSummary(
  cwd: string = process.cwd(),
  deps: GitInspectDeps = {},
): GitSummary | null {
  const execGit = deps.execGit ?? defaultExecGit;
  try {
    const raw = execGit(["status", "--porcelain=v2", "--branch"], cwd);
    return parsePorcelainV2(raw).summary;
  } catch {
    return null;
  }
}

/** Full read-only repository snapshot for Motoko's Git / Branch overlay. */
export function collectGitSnapshot(
  cwd: string = process.cwd(),
  deps: GitInspectDeps = {},
): GitSnapshot {
  const execGit = deps.execGit ?? defaultExecGit;
  const now = deps.now ?? (() => Date.now());

  let repoRoot = "";
  try {
    repoRoot = execGit(["rev-parse", "--show-toplevel"], cwd).trim();
  } catch {
    return {
      available: false,
      repoRoot: "",
      branch: "",
      detached: false,
      commit: "",
      ahead: 0,
      behind: 0,
      stagedCount: 0,
      modifiedCount: 0,
      untrackedCount: 0,
      conflictedCount: 0,
      files: [],
      commits: [],
      branches: [],
      capturedAt: now(),
      error: "Not inside a git repository",
    };
  }

  let parsedStatus: ParsedStatusV2 = {
    summary: {
      branch: "",
      detached: false,
      commit: "",
      ahead: 0,
      behind: 0,
      stagedCount: 0,
      modifiedCount: 0,
      untrackedCount: 0,
      conflictedCount: 0,
    },
    files: [],
  };

  try {
    parsedStatus = parsePorcelainV2(execGit(["status", "--porcelain=v2", "--branch"], repoRoot));
  } catch (err) {
    return {
      available: true,
      repoRoot,
      ...parsedStatus.summary,
      files: [],
      commits: [],
      branches: [],
      capturedAt: now(),
      error: err instanceof Error ? err.message : String(err),
    };
  }

  let unstagedStats = new Map<string, { added?: number; removed?: number }>();
  let stagedStats = new Map<string, { added?: number; removed?: number }>();
  try {
    unstagedStats = parseNumstat(execGit(["diff", "--numstat"], repoRoot));
  } catch {
    // non-fatal
  }
  try {
    stagedStats = parseNumstat(execGit(["diff", "--cached", "--numstat"], repoRoot));
  } catch {
    // non-fatal
  }

  const files: GitChangedFile[] = parsedStatus.files.map((f) => {
    const lookup = f.section === "staged" ? stagedStats : f.section === "unstaged" ? unstagedStats : undefined;
    const stats = lookup?.get(f.path);
    if (!stats) return f;
    return { ...f, added: stats.added, removed: stats.removed };
  });

  let commits: GitCommitInfo[] = [];
  try {
    commits = parseCommits(
      execGit(
        ["log", `-n${MAX_COMMITS}`, "--format=%h%x1f%H%x1f%s%x1f%an%x1f%ar%x1f%D"],
        repoRoot,
      ),
    );
  } catch {
    // unborn branch / no commits yet
  }

  let branches: GitBranchInfo[] = [];
  try {
    branches = parseBranches(
      execGit(
        [
          "branch",
          "--sort=-committerdate",
          "--format=%(HEAD)%1f%(refname:short)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(objectname:short)%1f%(contents:subject)",
        ],
        repoRoot,
      ),
    );
  } catch {
    // non-fatal
  }

  return {
    available: true,
    repoRoot,
    ...parsedStatus.summary,
    files,
    commits,
    branches,
    capturedAt: now(),
  };
}

/** Cap a large unified diff so huge generated/lock files never flood the wire. */
export function truncateDiffText(raw: string): { text: string; truncated: boolean } {
  const trimmed = raw.trimEnd();
  if (!trimmed) return { text: "", truncated: false };
  const lines = trimmed.split("\n");
  let outLines = lines;
  let truncated = false;
  if (outLines.length > MAX_DIFF_LINES) {
    outLines = outLines.slice(0, MAX_DIFF_LINES);
    truncated = true;
  }
  let text = outLines.join("\n");
  if (Buffer.byteLength(text, "utf8") > MAX_DIFF_BYTES) {
    text = text.slice(0, MAX_DIFF_BYTES);
    const lastNl = text.lastIndexOf("\n");
    if (lastNl > 0) text = text.slice(0, lastNl);
    truncated = true;
  }
  return { text, truncated };
}

export interface LoadedGitDiff {
  readonly text: string;
  readonly isUnifiedDiff: boolean;
  readonly truncated: boolean;
  readonly note?: string;
}

/** Load unified diff text on demand for a staged, unstaged, or untracked file. */
export function loadGitFileDiff(
  repoRoot: string,
  file: GitChangedFile,
  deps: GitInspectDeps = {},
): LoadedGitDiff {
  const execGit = deps.execGit ?? defaultExecGit;
  const readFile = deps.readFile ?? defaultReadFile;
  const statPath = deps.statPath ?? defaultStatPath;
  const listDir = deps.listDir ?? defaultListDir;

  if (file.section === "untracked") {
    const absPath = path.resolve(repoRoot, file.path);
    try {
      const st = statPath(absPath);
      if (st.isDirectory()) {
        const entries = listDir(absPath).slice(0, 40);
        return {
          text: entries.length > 0 ? entries.map((e) => `  ${e}`).join("\n") : "(empty directory)",
          isUnifiedDiff: false,
          truncated: false,
          note: `Untracked directory (${entries.length} shown)`,
        };
      }
      if (st.size === 0) {
        return { text: "", isUnifiedDiff: false, truncated: false, note: "Empty untracked file" };
      }
      const buf = readFile(absPath);
      // Detect NUL bytes in first 8KB as binary
      const probeLen = Math.min(buf.length, 8192);
      for (let i = 0; i < probeLen; i++) {
        if (buf[i] === 0) {
          return {
            text: "",
            isUnifiedDiff: false,
            truncated: false,
            note: `Binary untracked file (${st.size.toLocaleString()} bytes)`,
          };
        }
      }
      const rawText = buf.subarray(0, MAX_UNTRACKED_BYTES).toString("utf8");
      const rawLines = rawText.split(/\r?\n/);
      // Trim trailing empty element from final newline
      if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
        rawLines.pop();
      }
      const truncated = rawLines.length > MAX_UNTRACKED_LINES || buf.length > MAX_UNTRACKED_BYTES;
      const shown = rawLines.slice(0, MAX_UNTRACKED_LINES);
      const diffLines = [
        `--- /dev/null`,
        `+++ b/${file.path}`,
        `@@ -0,0 +1,${shown.length} @@`,
        ...shown.map((l) => `+${l}`),
      ];
      return {
        text: diffLines.join("\n"),
        isUnifiedDiff: true,
        truncated,
        note: truncated ? `Preview capped at ${shown.length} lines` : undefined,
      };
    } catch (err) {
      return {
        text: "",
        isUnifiedDiff: false,
        truncated: false,
        note: err instanceof Error ? err.message : "Could not read untracked file",
      };
    }
  }

  try {
    const args =
      file.section === "staged"
        ? ["diff", "--cached", "--no-color", "--unified=3", "--", file.path]
        : ["diff", "--no-color", "--unified=3", "--", file.path];
    const raw = execGit(args, repoRoot);
    if (!raw.trim()) {
      return {
        text: "",
        isUnifiedDiff: false,
        truncated: false,
        note: "No textual diff (mode change, rename only, or binary file)",
      };
    }
    const { text, truncated } = truncateDiffText(raw);
    return {
      text,
      isUnifiedDiff: text.includes("@@ "),
      truncated,
      note: truncated ? `Diff truncated to ${MAX_DIFF_LINES} lines` : undefined,
    };
  } catch (err) {
    return {
      text: "",
      isUnifiedDiff: false,
      truncated: false,
      note: err instanceof Error ? err.message : "Failed to load diff",
    };
  }
}

export interface LoadedCommitDetail {
  readonly stat: string;
  readonly diffText: string;
  readonly isUnifiedDiff: boolean;
  readonly truncated: boolean;
  readonly note?: string;
}

/** Load stat + patch for a commit on demand. */
export function loadGitCommitDiff(
  repoRoot: string,
  fullHash: string,
  deps: GitInspectDeps = {},
): LoadedCommitDetail {
  const execGit = deps.execGit ?? defaultExecGit;
  let stat = "";
  try {
    stat = execGit(["show", "--no-color", "--format=", "--shortstat", fullHash], repoRoot).trim();
  } catch {
    // non-fatal
  }
  try {
    const raw = execGit(["show", "--no-color", "--format=", "--patch", "--unified=3", fullHash], repoRoot);
    if (!raw.trim()) {
      return { stat, diffText: "", isUnifiedDiff: false, truncated: false, note: "Empty commit patch" };
    }
    const { text, truncated } = truncateDiffText(raw);
    return {
      stat,
      diffText: text,
      isUnifiedDiff: text.includes("@@ "),
      truncated,
      note: truncated ? `Patch truncated to ${MAX_DIFF_LINES} lines` : undefined,
    };
  } catch (err) {
    return {
      stat,
      diffText: "",
      isUnifiedDiff: false,
      truncated: false,
      note: err instanceof Error ? err.message : "Failed to load commit diff",
    };
  }
}
