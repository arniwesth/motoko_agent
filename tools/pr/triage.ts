#!/usr/bin/env bun
/**
 * pr-triage — gather facts across open PRs and record PR-level dispositions.
 *
 *   GitHub + git ──scan──> .agent/github/cache/<alias>-<n>/triage.json   (gitignored, regenerable)
 *                                              │
 *              session reviews diffs ──set──> prs/<alias>-<n>/triage.yaml (git-versioned judgment)
 *                                              │
 *                                          ──report──> grouped merge / close / needs-review view
 *
 * Follows ADR-001 D3's invariant:
 *
 *     Scan only adds facts; only explicit triage calls change judgments.
 *
 * `scan` never modifies `triage.yaml`. When a PR receives new commits after a
 * verdict was recorded (`head_sha !== reviewed_head_sha`), or turns conflicting
 * after a `merge` verdict, `report` flags it as STALE rather than erasing the
 * previous disposition. Automation stays at degree 1: this tool never merges or
 * closes PRs on GitHub.
 *
 * Usage:
 *   pr-triage scan [--remote origin] [--pr <n>] [--dry-run] [--json] [--no-fetch]
 *   pr-triage show <pr> [--remote origin] [--diff]
 *   pr-triage set <pr> --verdict <merge|close|needs-review|pending> --reason "<text>"
 *                      [--confidence <high|medium|low>] [--blockers "<text>"] [--remote origin]
 *   pr-triage report [--remote origin] [--format table|md|json] [--out <path>] [--only <filter>]
 *
 * Options:
 *   --remote <name>       Target GitHub remote (default: origin)
 *   --pr <n>              Only this PR number (for scan)
 *   --dry-run             Fetch and print without writing cache files
 *   --no-fetch            Skip `git fetch <remote> <base>` before drift checks
 *   --diff                Include unified diff in `show`
 *   --verdict <v>         merge | close | needs-review | pending
 *   --confidence <c>      high | medium | low (default: medium)
 *   --reason <text>       Mandatory for merge, close, and needs-review
 *   --blockers <text>     Concrete blockers or open questions (for needs-review / close)
 *   --format <fmt>        table (default) | md | json
 *   --out <path>          Write report output to a file in addition to stdout
 *   --only <filter>       Filter report: merge | close | needs-review | pending | stale
 *   --as-operator         Use operator `gh auth` instead of the bot token
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { get, readState, scalar, unquote } from "./state.ts";
import {
  CACHE_DIR,
  type Identity,
  PRS_DIR,
  REPO_ROOT,
  cacheDir,
  die,
  gh,
  ghJson,
  prDir,
  rel,
  reportIdentity,
  repoSlug,
  setProgramName,
  ticketFromBranch,
  usageFrom,
  writeFileMkdir,
} from "./lib.ts";

setProgramName("pr-triage");

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Verdict = "merge" | "close" | "needs-review" | "pending";
export type Confidence = "high" | "medium" | "low";

const VERDICTS: Verdict[] = ["merge", "close", "needs-review", "pending"];
const CONFIDENCES: Confidence[] = ["high", "medium", "low"];

export interface FileFact {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
}

export interface TriageFacts {
  scanned_at: string;
  repo: string;
  alias: string;
  number: number;
  url: string;
  title: string;
  author: string;
  draft: boolean;
  labels: string[];
  created_at: string;
  updated_at: string;
  age_days: number;
  quiet_days: number;
  base_ref: string;
  base_sha: string;
  main_head_sha: string;
  head_ref: string;
  head_sha: string;
  head_repo: string;
  ticket: string | null;
  mergeable: boolean | null;
  mergeable_state: string;
  ahead_by: number | null;
  behind_by: number | null;
  compare_status: string;
  commits: number;
  additions: number;
  deletions: number;
  changed_files: number;
  files: FileFact[];
  categories: string[];
  missing_on_main: string[];
  main_churn_commits: number;
  superseded_hints: string[];
  ci: {
    summary: "pass" | "fail" | "pending" | "none";
    passing: number;
    failing: string[];
    pending: string[];
    neutral: number;
  };
  reviews: {
    approved: string[];
    changes_requested: string[];
    commented: string[];
  };
  comments: {
    issue_comments: number;
    review_comments: number;
    queue_open: number;
    queue_total: number;
  };
  template: {
    has_body: boolean;
    missing_sections: string[];
    has_todos: boolean;
  };
  overlaps_with: { pr: number; files: string[] }[];
  signals: string[];
}

export interface TriageJudgment {
  repo: string;
  pr: number;
  verdict: Verdict;
  confidence: Confidence;
  reason: string;
  blockers: string;
  reviewed_head_sha: string;
  reviewed_main_sha: string;
  reviewed_at: string;
}

interface Options {
  remote: string;
  pr: number | null;
  dryRun: boolean;
  noFetch: boolean;
  diff: boolean;
  json: boolean;
  verdict: Verdict | null;
  confidence: Confidence | null;
  reason: string | null;
  blockers: string | null;
  format: "table" | "md" | "json";
  out: string | null;
  only: string | null;
  identity: Identity;
}

// ---------------------------------------------------------------------------
// Git helpers (non-fatal variants for drift inspection)
// ---------------------------------------------------------------------------

function gitTry(args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync("git", ["-C", REPO_ROOT, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    ok: r.status === 0,
    stdout: (r.stdout ?? "").trim(),
    stderr: (r.stderr ?? "").trim(),
  };
}

function remoteBaseRef(remote: string, baseBranch: string): string {
  const full = `${remote}/${baseBranch}`;
  if (gitTry(["rev-parse", "--verify", full]).ok) return full;
  if (gitTry(["rev-parse", "--verify", baseBranch]).ok) return baseBranch;
  return "HEAD";
}

function mainHeadSha(remote: string, baseBranch: string): string {
  const r = gitTry(["rev-parse", remoteBaseRef(remote, baseBranch)]);
  return r.ok ? r.stdout : "";
}

function listTreeFiles(ref: string): Set<string> {
  const r = gitTry(["ls-tree", "-r", "--name-only", ref]);
  if (!r.ok) return new Set();
  return new Set(r.stdout.split("\n").filter(Boolean));
}

function countMainChurn(ref: string, sinceIso: string, files: string[]): number {
  if (files.length === 0) return 0;
  // Cap file list passed on CLI to avoid ARG_MAX on huge PRs.
  const slice = files.slice(0, 150);
  const r = gitTry(["log", "--oneline", `--since=${sinceIso}`, ref, "--", ...slice]);
  if (!r.ok || !r.stdout) return 0;
  return r.stdout.split("\n").filter(Boolean).length;
}

function findSupersededHints(
  ref: string,
  sinceIso: string,
  prNumber: number,
  ticket: string | null,
  commitSubjects: string[],
): string[] {
  const hints: string[] = [];
  const log = gitTry(["log", `--since=${sinceIso}`, "--format=%h %s", ref]);
  if (!log.ok || !log.stdout) return hints;
  const lines = log.stdout.split("\n").filter(Boolean);

  // 1. Direct mention of #<pr> on main (e.g. "replaces #75", "supersedes #69", or squash merge)
  const prRe = new RegExp(`(^|[^0-9])#${prNumber}([^0-9]|$)`);
  for (const line of lines) {
    if (prRe.test(line)) hints.push(`main mentions #${prNumber}: ${line}`);
  }

  // 2. Linear ticket mention on main (e.g. MOT-22)
  if (ticket) {
    const ticketRe = new RegExp(`\\b${ticket}\\b`, "i");
    for (const line of lines) {
      if (ticketRe.test(line) && !hints.some((h) => h.endsWith(line))) {
        hints.push(`main mentions ${ticket}: ${line}`);
      }
    }
  }

  // 3. Exact commit subject match (cherry-picked or re-applied commits)
  const mainSubjects = new Map<string, string>();
  for (const line of lines) {
    const sp = line.indexOf(" ");
    if (sp > 0) {
      const subj = line.slice(sp + 1).trim().toLowerCase();
      if (subj.length >= 16) mainSubjects.set(subj, line);
    }
  }
  for (const subj of commitSubjects) {
    const key = subj.trim().toLowerCase();
    const hit = mainSubjects.get(key);
    if (hit && !hints.some((h) => h.endsWith(hit))) {
      hints.push(`matching commit on main: ${hit}`);
    }
  }

  return hints.slice(0, 8);
}

// ---------------------------------------------------------------------------
// File categorization & template checks
// ---------------------------------------------------------------------------

function categorizeFiles(files: FileFact[]): string[] {
  const cats = new Set<string>();
  for (const f of files) {
    const p = f.filename;
    if (p.startsWith("src/core/")) cats.add("core");
    else if (p.startsWith("src/tui/")) cats.add("tui");
    else if (p.startsWith("packages/")) cats.add("packages");
    else if (p.startsWith("tools/")) cats.add("tools");
    else if (p.startsWith(".agent/") || p.startsWith("docs/") || p.endsWith(".md")) cats.add("docs");
    else if (p.startsWith(".github/") || p === "Makefile" || p.startsWith("scripts/")) cats.add("infra");
    else if (p.startsWith("web/")) cats.add("web");
    else cats.add("other");
  }
  return [...cats].sort();
}

const REQUIRED_SECTIONS = ["Summary", "Changes", "Governing docs", "Predicted outcome", "Test evidence"];

function checkTemplate(body: string | null): {
  has_body: boolean;
  missing_sections: string[];
  has_todos: boolean;
} {
  const text = (body ?? "").trim();
  if (!text) {
    return { has_body: false, missing_sections: [...REQUIRED_SECTIONS], has_todos: false };
  }
  const missing = REQUIRED_SECTIONS.filter((sec) => {
    const re = new RegExp(`^#{1,4}\\s+${sec}\\b`, "im");
    return !re.test(text);
  });
  return {
    has_body: true,
    missing_sections: missing,
    has_todos: /<!--\s*TODO/i.test(text),
  };
}

// ---------------------------------------------------------------------------
// triage.yaml read/write (flat YAML matching tools/pr/state.ts conventions)
// ---------------------------------------------------------------------------

const TRIAGE_HEADER = [
  "# PR-level triage disposition. Written by `make pr_triage_set`.",
  "#",
  "# Scan only adds facts; only explicit triage calls change judgments (ADR-001 D3).",
  "# Verdicts: merge | close | needs-review | pending.",
  "# `reason` is mandatory for merge, close, and needs-review.",
  "",
].join("\n");

export function triageStatePath(alias: string, pr: number): string {
  return join(prDir(alias, pr), "triage.yaml");
}

export function triageCachePath(alias: string, pr: number): string {
  return join(cacheDir(alias, pr), "triage.json");
}

export function readJudgment(path: string): TriageJudgment | null {
  if (!existsSync(path)) return null;
  const map = new Map<string, string>();
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const m = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!m) die(`${rel(path)}:${i + 1} is not a valid triage.yaml line:\n  ${line}`);
    map.set(m[1], unquote(m[2]));
  }
  const verdict = (map.get("verdict") ?? "pending") as Verdict;
  const confidence = (map.get("confidence") ?? "medium") as Confidence;
  return {
    repo: map.get("repo") ?? "",
    pr: Number(map.get("pr") ?? "0"),
    verdict,
    confidence,
    reason: map.get("reason") ?? "",
    blockers: map.get("blockers") ?? "",
    reviewed_head_sha: map.get("reviewed_head_sha") ?? "",
    reviewed_main_sha: map.get("reviewed_main_sha") ?? "",
    reviewed_at: map.get("reviewed_at") ?? "",
  };
}

export function renderJudgment(j: TriageJudgment): string {
  const fields: [string, string][] = [
    ["repo", j.repo],
    ["pr", String(j.pr)],
    ["verdict", j.verdict],
    ["confidence", j.confidence],
    ["reason", j.reason],
  ];
  if (j.blockers) fields.push(["blockers", j.blockers]);
  if (j.reviewed_head_sha) fields.push(["reviewed_head_sha", j.reviewed_head_sha]);
  if (j.reviewed_main_sha) fields.push(["reviewed_main_sha", j.reviewed_main_sha]);
  if (j.reviewed_at) fields.push(["reviewed_at", j.reviewed_at]);
  const body = fields.map(([k, v]) => `${k}: ${scalar(v)}`).join("\n");
  return `${TRIAGE_HEADER}${body}\n`;
}

// ---------------------------------------------------------------------------
// GitHub API fetching
// ---------------------------------------------------------------------------

function paginate<T>(path: string, identity: Identity): T[] {
  return ghJson<T[][]>(["api", path, "--paginate", "--slurp"], identity).flat();
}

interface RawPr {
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  draft?: boolean;
  user?: { login?: string };
  labels?: { name?: string }[];
  created_at: string;
  updated_at: string;
  mergeable: boolean | null;
  mergeable_state?: string;
  commits?: number;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  comments?: number;
  review_comments?: number;
  base: { ref: string; sha: string };
  head: { ref: string; sha: string; label?: string; repo?: { full_name?: string } | null };
}

interface RawCheckRun {
  name: string;
  status: string;
  conclusion: string | null;
}

interface RawStatus {
  context: string;
  state: string;
}

interface RawReview {
  user?: { login?: string };
  state?: string;
  submitted_at?: string;
}

interface RawCommit {
  commit?: { message?: string };
}

function fetchPrWithMergeability(slug: string, n: number, identity: Identity): RawPr {
  // Single-PR REST endpoint triggers GitHub's background mergeability computation.
  let pr = ghJson<RawPr>(["api", `repos/${slug}/pulls/${n}`], identity);
  if (pr.mergeable === null && (pr.mergeable_state === "unknown" || !pr.mergeable_state)) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
    pr = ghJson<RawPr>(["api", `repos/${slug}/pulls/${n}`], identity);
  }
  return pr;
}

function fetchCi(
  slug: string,
  sha: string,
  identity: Identity,
): TriageFacts["ci"] {
  const runsResp = gh(["api", `repos/${slug}/commits/${sha}/check-runs?per_page=100`], identity);
  const statusResp = gh(["api", `repos/${slug}/commits/${sha}/status`], identity);

  const runs: RawCheckRun[] = runsResp.ok
    ? ((JSON.parse(runsResp.stdout || "{}") as { check_runs?: RawCheckRun[] }).check_runs ?? [])
    : [];
  const statuses: RawStatus[] = statusResp.ok
    ? ((JSON.parse(statusResp.stdout || "{}") as { statuses?: RawStatus[] }).statuses ?? [])
    : [];

  // Deduplicate check runs by name (keep latest)
  const byName = new Map<string, RawCheckRun>();
  for (const r of runs) byName.set(r.name, r);

  let passing = 0;
  let neutral = 0;
  const failing: string[] = [];
  const pending: string[] = [];

  for (const r of byName.values()) {
    if (r.status !== "completed") {
      pending.push(r.name);
    } else if (r.conclusion === "success") {
      passing++;
    } else if (r.conclusion === "neutral" || r.conclusion === "skipped") {
      neutral++;
    } else {
      failing.push(`${r.name} (${r.conclusion ?? "unknown"})`);
    }
  }

  for (const s of statuses) {
    if (s.state === "success") passing++;
    else if (s.state === "pending") pending.push(s.context);
    else failing.push(`${s.context} (${s.state})`);
  }

  let summary: "pass" | "fail" | "pending" | "none" = "none";
  if (failing.length > 0) summary = "fail";
  else if (pending.length > 0) summary = "pending";
  else if (passing > 0 || neutral > 0) summary = "pass";

  return { summary, passing, failing, pending, neutral };
}

function fetchReviews(slug: string, n: number, identity: Identity): TriageFacts["reviews"] {
  const raw = paginate<RawReview>(`repos/${slug}/pulls/${n}/reviews?per_page=100`, identity);
  const latestByUser = new Map<string, string>();
  for (const r of raw) {
    const login = r.user?.login;
    const state = r.state ?? "";
    if (!login) continue;
    // Preserve formal decisions over subsequent plain COMMENTED reviews
    const prev = latestByUser.get(login);
    if (state === "APPROVED" || state === "CHANGES_REQUESTED" || state === "DISMISSED") {
      latestByUser.set(login, state);
    } else if (!prev) {
      latestByUser.set(login, state);
    }
  }
  const approved: string[] = [];
  const changes_requested: string[] = [];
  const commented: string[] = [];
  for (const [login, state] of latestByUser) {
    if (state === "APPROVED") approved.push(login);
    else if (state === "CHANGES_REQUESTED") changes_requested.push(login);
    else if (state === "COMMENTED") commented.push(login);
  }
  return { approved, changes_requested, commented };
}

function fetchCompare(
  slug: string,
  baseRef: string,
  headSha: string,
  identity: Identity,
): { ahead_by: number | null; behind_by: number | null; status: string } {
  const r = gh(["api", `repos/${slug}/compare/${encodeURIComponent(baseRef)}...${encodeURIComponent(headSha)}`], identity);
  if (!r.ok) return { ahead_by: null, behind_by: null, status: "unknown" };
  try {
    const data = JSON.parse(r.stdout) as { ahead_by?: number; behind_by?: number; status?: string };
    return {
      ahead_by: typeof data.ahead_by === "number" ? data.ahead_by : null,
      behind_by: typeof data.behind_by === "number" ? data.behind_by : null,
      status: data.status ?? "unknown",
    };
  } catch {
    return { ahead_by: null, behind_by: null, status: "unknown" };
  }
}

function readCommentQueueCounts(alias: string, pr: number): { open: number; total: number } {
  const statePath = join(prDir(alias, pr), "state.yaml");
  if (!existsSync(statePath)) return { open: 0, total: 0 };
  const records = readState(statePath);
  const open = records.filter((r) => get(r, "status") === "pending" || get(r, "stale") === "true").length;
  return { open, total: records.length };
}

function computeSignals(f: Omit<TriageFacts, "signals">): string[] {
  const s: string[] = [];
  if (f.draft) s.push("draft");
  if (f.base_ref !== "main") s.push(`base:${f.base_ref}`);
  if (f.labels.some((l) => /do not merge|wip|blocked/i.test(l))) s.push("do-not-merge-label");
  if (f.ahead_by === 0) s.push("zero-commits-ahead");
  if (f.mergeable === false || f.mergeable_state === "dirty") s.push("conflicting");
  else if (f.mergeable === true && !f.draft) s.push("mergeable");
  if (f.ci.summary === "fail") s.push("ci-failing");
  else if (f.ci.summary === "pending") s.push("ci-pending");
  else if (f.ci.summary === "pass") s.push("ci-pass");
  if (f.quiet_days >= 60) s.push("very-stale");
  else if (f.quiet_days >= 30) s.push("stale");
  if (f.behind_by !== null && f.behind_by >= 50) s.push("heavily-behind");
  if (f.missing_on_main.length > 0) s.push("missing-base-files");
  if (f.main_churn_commits >= 10) s.push("high-main-churn");
  if (f.superseded_hints.length > 0) s.push("possible-superseded");
  if (f.reviews.changes_requested.length > 0) s.push("changes-requested");
  if (f.reviews.approved.length > 0) s.push("approved");
  if (f.comments.queue_open > 0) s.push("unresolved-comments");
  if (f.overlaps_with.length > 0) s.push("overlaps-open-pr");
  return s;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function cmdScan(opts: Options): void {
  const slug = repoSlug(opts.remote);
  const login = reportIdentity(opts.identity);
  const nowIso = new Date().toISOString();
  const nowMs = Date.parse(nowIso);

  if (!opts.json) {
    console.log(
      `pr-triage: acting as ${login} (${opts.identity}) on ${slug} (${opts.remote})` +
        `${opts.dryRun ? " — dry run, writing nothing" : ""}`,
    );
  }

  if (!opts.noFetch) {
    const fetched = gitTry(["fetch", opts.remote, "main", "--quiet"]);
    if (!fetched.ok && !opts.json) {
      console.error(`pr-triage: warning — git fetch ${opts.remote} main failed (${fetched.stderr}); using local ref`);
    }
  }

  const numbers =
    opts.pr !== null
      ? [opts.pr]
      : paginate<{ number: number }>(`repos/${slug}/pulls?state=open&per_page=100`, opts.identity)
          .map((p) => p.number)
          .sort((a, b) => b - a);

  if (!opts.json) {
    console.log(`pr-triage: scanning ${numbers.length} open PR${numbers.length === 1 ? "" : "s"}…`);
  }

  const baseTrees = new Map<string, Set<string>>();
  const baseShas = new Map<string, string>();
  const getBaseTree = (baseRef: string): Set<string> => {
    if (!baseTrees.has(baseRef)) baseTrees.set(baseRef, listTreeFiles(remoteBaseRef(opts.remote, baseRef)));
    return baseTrees.get(baseRef)!;
  };
  const getBaseSha = (baseRef: string): string => {
    if (!baseShas.has(baseRef)) baseShas.set(baseRef, mainHeadSha(opts.remote, baseRef));
    return baseShas.get(baseRef)!;
  };

  const scanned: Omit<TriageFacts, "overlaps_with" | "signals">[] = [];

  for (const n of numbers) {
    const pr = fetchPrWithMergeability(slug, n, opts.identity);
    const filesRaw = paginate<FileFact>(`repos/${slug}/pulls/${n}/files?per_page=100`, opts.identity);
    const files: FileFact[] = filesRaw.map((f) => ({
      filename: f.filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      changes: f.changes,
    }));
    const commitsRaw = paginate<RawCommit>(`repos/${slug}/pulls/${n}/commits?per_page=100`, opts.identity);
    const commitSubjects = commitsRaw
      .map((c) => (c.commit?.message ?? "").split("\n")[0]?.trim() ?? "")
      .filter(Boolean);

    const compare = fetchCompare(slug, pr.base.ref, pr.head.sha, opts.identity);
    const ci = fetchCi(slug, pr.head.sha, opts.identity);
    const reviews = fetchReviews(slug, n, opts.identity);
    const queue = readCommentQueueCounts(opts.remote, n);

    const baseTree = getBaseTree(pr.base.ref);
    const refName = remoteBaseRef(opts.remote, pr.base.ref);
    const modifiedOrRemoved = files.filter((f) => f.status !== "added").map((f) => f.filename);
    const missingOnMain = modifiedOrRemoved.filter((p) => baseTree.size > 0 && !baseTree.has(p));
    const mainChurn = countMainChurn(refName, pr.created_at, modifiedOrRemoved);
    const ticket =
      ticketFromBranch(pr.head.ref) ??
      ticketFromBranch(pr.title);
    const supersededHints = findSupersededHints(refName, pr.created_at, n, ticket, commitSubjects);

    const ageDays = Math.max(0, Math.floor((nowMs - Date.parse(pr.created_at)) / 86_400_000));
    const quietDays = Math.max(0, Math.floor((nowMs - Date.parse(pr.updated_at)) / 86_400_000));

    scanned.push({
      scanned_at: nowIso,
      repo: slug,
      alias: opts.remote,
      number: pr.number,
      url: pr.html_url,
      title: pr.title,
      author: pr.user?.login ?? "?",
      draft: Boolean(pr.draft),
      labels: (pr.labels ?? []).map((l) => l.name ?? "").filter(Boolean),
      created_at: pr.created_at,
      updated_at: pr.updated_at,
      age_days: ageDays,
      quiet_days: quietDays,
      base_ref: pr.base.ref,
      base_sha: pr.base.sha,
      main_head_sha: getBaseSha(pr.base.ref),
      head_ref: pr.head.ref,
      head_sha: pr.head.sha,
      head_repo: pr.head.repo?.full_name ?? slug,
      ticket,
      mergeable: pr.mergeable,
      mergeable_state: pr.mergeable_state ?? "unknown",
      ahead_by: compare.ahead_by,
      behind_by: compare.behind_by,
      compare_status: compare.status,
      commits: pr.commits ?? commitSubjects.length,
      additions: pr.additions ?? 0,
      deletions: pr.deletions ?? 0,
      changed_files: pr.changed_files ?? files.length,
      files,
      categories: categorizeFiles(files),
      missing_on_main: missingOnMain,
      main_churn_commits: mainChurn,
      superseded_hints: supersededHints,
      ci,
      reviews,
      comments: {
        issue_comments: pr.comments ?? 0,
        review_comments: pr.review_comments ?? 0,
        queue_open: queue.open,
        queue_total: queue.total,
      },
      template: checkTemplate(pr.body),
    });

    if (!opts.json) {
      process.stdout.write(`  #${pr.number} (${pr.draft ? "draft" : "open"}, ${pr.mergeable_state ?? "?"}, CI:${ci.summary})\n`);
    }
  }

  // Compute cross-PR file overlap among scanned open PRs
  const fileOwners = new Map<string, number[]>();
  for (const item of scanned) {
    for (const f of item.files) {
      const list = fileOwners.get(f.filename) ?? [];
      list.push(item.number);
      fileOwners.set(f.filename, list);
    }
  }

  const results: TriageFacts[] = scanned.map((item) => {
    const overlapMap = new Map<number, string[]>();
    for (const f of item.files) {
      for (const other of fileOwners.get(f.filename) ?? []) {
        if (other === item.number) continue;
        const shared = overlapMap.get(other) ?? [];
        shared.push(f.filename);
        overlapMap.set(other, shared);
      }
    }
    const overlaps_with = [...overlapMap.entries()]
      .map(([pr, files]) => ({ pr, files: files.sort() }))
      .sort((a, b) => b.files.length - a.files.length || b.pr - a.pr);

    const partial = { ...item, overlaps_with };
    const signals = computeSignals(partial);
    return { ...partial, signals };
  });

  if (!opts.dryRun) {
    for (const r of results) {
      writeFileMkdir(triageCachePath(opts.remote, r.number), `${JSON.stringify(r, null, 2)}\n`);
    }
    // Only update the full open-PR index on an unfiltered scan; a single `--pr`
    // refresh must not hide the other open PRs from `report`.
    if (opts.pr === null) {
      writeFileMkdir(
        join(CACHE_DIR, `.triage-${opts.remote}.json`),
        `${JSON.stringify({ scanned_at: nowIso, repo: slug, open_prs: results.map((r) => r.number) }, null, 2)}\n`,
      );
    }
  }

  if (opts.json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }

  console.log(`\npr-triage: cached facts for ${results.length} PR${results.length === 1 ? "" : "s"} in .agent/github/cache/`);
  renderTable(results, opts.remote);
}

function loadCachedFacts(alias: string): TriageFacts[] {
  const indexPath = join(CACHE_DIR, `.triage-${alias}.json`);
  let openSet: Set<number> | null = null;
  if (existsSync(indexPath)) {
    const idx = JSON.parse(readFileSync(indexPath, "utf8")) as { open_prs?: number[] };
    if (Array.isArray(idx.open_prs)) openSet = new Set(idx.open_prs);
  }

  const out: TriageFacts[] = [];
  if (!existsSync(CACHE_DIR)) return out;
  for (const name of readdirSync(CACHE_DIR)) {
    const m = name.match(/^(.+)-(\d+)$/);
    if (!m || m[1] !== alias) continue;
    const n = Number(m[2]);
    if (openSet && !openSet.has(n)) continue;
    const p = join(CACHE_DIR, name, "triage.json");
    if (!existsSync(p)) continue;
    out.push(JSON.parse(readFileSync(p, "utf8")) as TriageFacts);
  }
  return out.sort((a, b) => b.number - a.number);
}

function stalenessReason(facts: TriageFacts, judgment: TriageJudgment | null): string | null {
  if (!judgment || judgment.verdict === "pending") return null;
  const reasons: string[] = [];
  if (judgment.reviewed_head_sha && judgment.reviewed_head_sha !== facts.head_sha) {
    reasons.push("new commits pushed");
  }
  if (judgment.verdict === "merge" && (facts.mergeable === false || facts.mergeable_state === "dirty")) {
    reasons.push("now conflicting");
  }
  if (judgment.verdict === "merge" && facts.ci.summary === "fail") {
    reasons.push("CI now failing");
  }
  return reasons.length > 0 ? reasons.join("; ") : null;
}

function cmdShow(rawPr: string, opts: Options): void {
  const n = Number(rawPr.replace(/^#/, ""));
  if (!Number.isInteger(n) || n <= 0) die(`invalid PR number: '${rawPr}'`);

  const cachePath = triageCachePath(opts.remote, n);
  if (!existsSync(cachePath)) {
    die(`no cached triage facts for ${opts.remote}-${n} — run \`make pr_triage_scan\` first`);
  }
  const f = JSON.parse(readFileSync(cachePath, "utf8")) as TriageFacts;
  const j = readJudgment(triageStatePath(opts.remote, n));
  const stale = stalenessReason(f, j);

  console.log(`# #${f.number}: ${f.title}`);
  console.log(`url:        ${f.url}`);
  console.log(`state:      ${f.draft ? "DRAFT" : "OPEN"}  |  author: ${f.author}  |  labels: ${f.labels.join(", ") || "(none)"}`);
  console.log(`branch:     ${f.head_ref} -> ${f.base_ref}  (head ${f.head_sha.slice(0, 8)})`);
  console.log(`age:        created ${f.created_at.slice(0, 10)} (${f.age_days}d ago), updated ${f.updated_at.slice(0, 10)} (${f.quiet_days}d quiet)`);
  console.log(`divergence: +${f.ahead_by ?? "?"} ahead / -${f.behind_by ?? "?"} behind ${f.base_ref} (${f.compare_status})`);
  console.log(`mergeable:  ${String(f.mergeable)} (${f.mergeable_state})`);
  console.log(`diff:       ${f.commits} commit(s), ${f.changed_files} file(s), +${f.additions}/-${f.deletions}  [${f.categories.join(", ")}]`);
  console.log(
    `ci:         ${f.ci.summary} (${f.ci.passing} pass, ${f.ci.failing.length} fail, ${f.ci.pending.length} pending)` +
      (f.ci.failing.length ? `\n            failing: ${f.ci.failing.join(", ")}` : "") +
      (f.ci.pending.length ? `\n            pending: ${f.ci.pending.join(", ")}` : ""),
  );
  console.log(
    `reviews:    approved=[${f.reviews.approved.join(", ")}] changes_requested=[${f.reviews.changes_requested.join(", ")}] commented=[${f.reviews.commented.join(", ")}]`,
  );
  console.log(
    `comments:   ${f.comments.issue_comments} issue, ${f.comments.review_comments} review  (queue: ${f.comments.queue_open} open / ${f.comments.queue_total} tracked)`,
  );
  console.log(
    `template:   ${!f.template.has_body ? "EMPTY BODY" : f.template.missing_sections.length === 0 ? "complete" : `missing: ${f.template.missing_sections.join(", ")}`}` +
      (f.template.has_todos ? " (has TODOs)" : ""),
  );
  console.log(`signals:    ${f.signals.join(", ") || "(none)"}`);

  if (f.missing_on_main.length > 0) {
    console.log(`\nmodified files missing on ${f.base_ref} (${f.missing_on_main.length}):`);
    for (const p of f.missing_on_main.slice(0, 20)) console.log(`  - ${p}`);
  }
  if (f.main_churn_commits > 0) {
    console.log(`main churn: ${f.main_churn_commits} commit(s) on ${f.base_ref} touched these files since ${f.created_at.slice(0, 10)}`);
  }
  if (f.superseded_hints.length > 0) {
    console.log(`\nsuperseded / already-on-main hints:`);
    for (const h of f.superseded_hints) console.log(`  - ${h}`);
  }
  if (f.overlaps_with.length > 0) {
    console.log(`\noverlaps with open PRs:`);
    for (const o of f.overlaps_with) console.log(`  - #${o.pr}: ${o.files.slice(0, 6).join(", ")}${o.files.length > 6 ? ` (+${o.files.length - 6} more)` : ""}`);
  }

  console.log(`\nfiles (${f.files.length}):`);
  for (const file of f.files.slice(0, 40)) {
    console.log(`  ${file.status.padEnd(8)} +${String(file.additions).padEnd(5)} -${String(file.deletions).padEnd(5)} ${file.filename}`);
  }
  if (f.files.length > 40) console.log(`  ... (+${f.files.length - 40} more files)`);

  console.log(`\njudgment (${rel(triageStatePath(opts.remote, n))}):`);
  if (!j) {
    console.log(`  (untriaged)`);
  } else {
    console.log(`  verdict:    ${j.verdict} (confidence: ${j.confidence})${stale ? `  [STALE: ${stale}]` : ""}`);
    console.log(`  reason:     ${j.reason}`);
    if (j.blockers) console.log(`  blockers:   ${j.blockers}`);
    console.log(`  reviewed:   ${j.reviewed_at} at head ${j.reviewed_head_sha.slice(0, 8)} / main ${j.reviewed_main_sha.slice(0, 8)}`);
  }

  if (opts.diff) {
    const slug = repoSlug(opts.remote);
    const diff = gh(["pr", "diff", String(n), "--repo", slug], opts.identity);
    console.log("\n--- DIFF ---");
    if (!diff.ok) die(`could not fetch diff:\n${diff.stderr}`);
    console.log(diff.stdout);
  }
}

function cmdSet(rawPr: string, opts: Options): void {
  const n = Number(rawPr.replace(/^#/, ""));
  if (!Number.isInteger(n) || n <= 0) die(`invalid PR number: '${rawPr}'`);
  if (!opts.verdict) die("--verdict is required (merge | close | needs-review | pending)");
  if (!VERDICTS.includes(opts.verdict)) die(`--verdict must be one of: ${VERDICTS.join(", ")}`);

  const confidence: Confidence = opts.confidence ?? "medium";
  if (!CONFIDENCES.includes(confidence)) die(`--confidence must be one of: ${CONFIDENCES.join(", ")}`);

  const reason = (opts.reason ?? "").trim();
  if (opts.verdict !== "pending" && !reason) {
    die(`--reason is mandatory when setting verdict '${opts.verdict}' (ADR-001 D3)`);
  }

  const slug = repoSlug(opts.remote);
  const cachePath = triageCachePath(opts.remote, n);
  const facts = existsSync(cachePath)
    ? (JSON.parse(readFileSync(cachePath, "utf8")) as TriageFacts)
    : null;

  const judgment: TriageJudgment = {
    repo: facts?.repo ?? slug,
    pr: n,
    verdict: opts.verdict,
    confidence,
    reason,
    blockers: (opts.blockers ?? "").trim(),
    reviewed_head_sha: facts?.head_sha ?? "",
    reviewed_main_sha: facts?.main_head_sha ?? mainHeadSha(opts.remote, "main"),
    reviewed_at: new Date().toISOString(),
  };

  const path = triageStatePath(opts.remote, n);
  writeFileMkdir(path, renderJudgment(judgment));
  console.log(`pr-triage: ${rel(path)} — #${n} is now ${judgment.verdict} (${judgment.confidence})`);
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

interface EnrichedPr {
  facts: TriageFacts;
  judgment: TriageJudgment | null;
  stale: string | null;
}

function enrich(factsList: TriageFacts[], alias: string): EnrichedPr[] {
  return factsList.map((facts) => {
    const judgment = readJudgment(triageStatePath(alias, facts.number));
    const stale = stalenessReason(facts, judgment);
    return { facts, judgment, stale };
  });
}

function filterEnriched(items: EnrichedPr[], only: string | null): EnrichedPr[] {
  if (!only) return items;
  if (only === "stale") return items.filter((i) => i.stale !== null);
  if (only === "pending" || only === "untriaged") {
    return items.filter((i) => !i.judgment || i.judgment.verdict === "pending");
  }
  return items.filter((i) => i.judgment?.verdict === only);
}

function renderTable(factsList: TriageFacts[], alias: string, only: string | null = null): string {
  const items = filterEnriched(enrich(factsList, alias), only);
  if (items.length === 0) {
    const msg = only
      ? `pr-triage: 0 PRs match '--only ${only}'`
      : "pr-triage: no PRs match — run `make pr_triage_scan` first";
    console.log(msg);
    return msg;
  }

  const lines: string[] = [];
  lines.push("   PR  verdict       state  quiet  merge       CI      ahead/behind  diff          signals");
  for (const { facts: f, judgment: j, stale } of items) {
    const v = j ? (stale ? `${j.verdict}*` : j.verdict) : "untriaged";
    const st = f.draft ? "draft" : "open";
    const mg = f.mergeable === false || f.mergeable_state === "dirty" ? "CONFLICT" : f.mergeable_state;
    const div = `+${f.ahead_by ?? "?"}/-${f.behind_by ?? "?"}`;
    const diff = `${f.changed_files}f +${f.additions}/-${f.deletions}`;
    const sigs = f.signals
      .filter((x) => x !== "draft" && x !== "mergeable" && x !== "ci-pass")
      .slice(0, 4)
      .join(",");
    lines.push(
      `${String(f.number).padStart(5)}  ${v.padEnd(13)} ${st.padEnd(5)}  ${(f.quiet_days + "d").padStart(5)}  ` +
        `${mg.padEnd(10)}  ${f.ci.summary.padEnd(7)} ${div.padEnd(12)}  ${diff.padEnd(13)} ${sigs}`,
    );
  }

  const counts = {
    merge: items.filter((i) => i.judgment?.verdict === "merge").length,
    close: items.filter((i) => i.judgment?.verdict === "close").length,
    review: items.filter((i) => i.judgment?.verdict === "needs-review").length,
    untriaged: items.filter((i) => !i.judgment || i.judgment.verdict === "pending").length,
    stale: items.filter((i) => i.stale !== null).length,
  };
  lines.push(
    `\npr-triage: ${items.length} PRs — ${counts.merge} merge, ${counts.close} close, ` +
      `${counts.review} needs-review, ${counts.untriaged} untriaged` +
      (counts.stale ? ` (${counts.stale} stale*)` : ""),
  );

  const text = lines.join("\n");
  console.log(text);
  return text;
}

function renderMarkdown(factsList: TriageFacts[], alias: string, only: string | null): string {
  const items = filterEnriched(enrich(factsList, alias), only);
  const now = new Date().toISOString().slice(0, 10);
  const slug = factsList[0]?.repo ?? repoSlug(alias);

  const groups: { key: string; heading: string; filter: (e: EnrichedPr) => boolean }[] = [
    { key: "merge", heading: "Merge", filter: (e) => e.judgment?.verdict === "merge" },
    { key: "needs-review", heading: "Needs Further Review", filter: (e) => e.judgment?.verdict === "needs-review" },
    { key: "close", heading: "Close", filter: (e) => e.judgment?.verdict === "close" },
    { key: "pending", heading: "Untriaged", filter: (e) => !e.judgment || e.judgment.verdict === "pending" },
  ];

  const lines: string[] = [];
  lines.push(`# Open PR Triage Report — \`${slug}\``);
  lines.push("");
  lines.push(`Generated: ${now} · Open PRs: ${items.length}`);
  lines.push("");

  // Summary counts
  lines.push("| Bucket | Count | PRs |");
  lines.push("|---|---:|---|");
  for (const g of groups) {
    const matched = items.filter(g.filter);
    const nums = matched.map((e) => `[#${e.facts.number}](${e.facts.url})`).join(", ") || "—";
    lines.push(`| **${g.heading}** | ${matched.length} | ${nums} |`);
  }
  lines.push("");

  for (const g of groups) {
    const matched = items.filter(g.filter);
    if (matched.length === 0) continue;
    lines.push(`## ${g.heading} (${matched.length})`);
    lines.push("");
    lines.push("| PR | Title | Author | State | Quiet | Mergeable | CI | Diff | Confidence | Rationale / Blockers |");
    lines.push("|---:|---|---|---|---:|---|---|---|---|---|");
    for (const { facts: f, judgment: j, stale } of matched) {
      const state = f.draft ? "draft" : "open";
      const mg = f.mergeable === false || f.mergeable_state === "dirty" ? "CONFLICT" : f.mergeable_state;
      const diff = `${f.changed_files}f (+${f.additions}/-${f.deletions})`;
      const conf = j ? (stale ? `${j.confidence} (STALE: ${stale})` : j.confidence) : "—";
      const noteBits: string[] = [];
      if (j?.reason) noteBits.push(j.reason);
      if (j?.blockers) noteBits.push(`**Blockers:** ${j.blockers}`);
      if (!j && f.signals.length) noteBits.push(`Signals: ${f.signals.join(", ")}`);
      const safeTitle = f.title.replace(/\|/g, "\\|");
      const safeNotes = noteBits.join(" ").replace(/\|/g, "\\|");
      lines.push(
        `| [#${f.number}](${f.url}) | ${safeTitle} | ${f.author} | ${state} | ${f.quiet_days}d | ${mg} | ${f.ci.summary} | ${diff} | ${conf} | ${safeNotes} |`,
      );
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

function cmdReport(opts: Options): void {
  const facts = loadCachedFacts(opts.remote);
  if (facts.length === 0) {
    die(`no cached triage facts for remote '${opts.remote}' — run \`make pr_triage_scan\` first`);
  }

  let output = "";
  if (opts.format === "json") {
    const items = filterEnriched(enrich(facts, opts.remote), opts.only);
    output = `${JSON.stringify(items, null, 2)}\n`;
    console.log(output);
  } else if (opts.format === "md") {
    output = renderMarkdown(facts, opts.remote, opts.only);
    console.log(output);
  } else {
    output = renderTable(facts, opts.remote, opts.only);
  }

  if (opts.out) {
    writeFileMkdir(opts.out, output.endsWith("\n") ? output : `${output}\n`);
    console.error(`pr-triage: wrote report to ${rel(opts.out)}`);
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function main(argv: string[]): void {
  const opts: Options = {
    remote: "origin",
    pr: null,
    dryRun: false,
    noFetch: false,
    diff: false,
    json: false,
    verdict: null,
    confidence: null,
    reason: null,
    blockers: null,
    format: "table",
    out: null,
    only: null,
    identity: "bot",
  };
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--remote": opts.remote = argv[++i] ?? die("--remote needs a value"); break;
      case "--pr": opts.pr = Number(argv[++i] ?? die("--pr needs a number")); break;
      case "--dry-run": opts.dryRun = true; break;
      case "--no-fetch": opts.noFetch = true; break;
      case "--diff": opts.diff = true; break;
      case "--json": opts.json = true; break;
      case "--verdict": opts.verdict = (argv[++i] ?? die("--verdict needs a value")) as Verdict; break;
      case "--confidence": opts.confidence = (argv[++i] ?? die("--confidence needs a value")) as Confidence; break;
      case "--reason": opts.reason = argv[++i] ?? die("--reason needs a value"); break;
      case "--blockers": opts.blockers = argv[++i] ?? die("--blockers needs a value"); break;
      case "--format": {
        const v = argv[++i];
        if (v !== "table" && v !== "md" && v !== "json") die("--format must be table, md, or json");
        opts.format = v;
        break;
      }
      case "--out": opts.out = argv[++i] ?? die("--out needs a path"); break;
      case "--only": opts.only = argv[++i] ?? die("--only needs a filter"); break;
      case "--as-operator": opts.identity = "operator"; break;
      case "--help": case "-h": console.log(usageFrom(import.meta.url)); return;
      default:
        if (a.startsWith("-")) die(`unknown option: ${a}`);
        positional.push(a);
    }
  }

  if (opts.pr !== null && (!Number.isInteger(opts.pr) || opts.pr <= 0)) {
    die("--pr must be a positive integer");
  }

  const [cmd, arg] = positional;
  switch (cmd ?? "report") {
    case "scan": cmdScan(opts); break;
    case "show": cmdShow(arg ?? die("show needs a PR number"), opts); break;
    case "set": cmdSet(arg ?? die("set needs a PR number"), opts); break;
    case "report": cmdReport(opts); break;
    default: die(`unknown command: ${cmd} (try scan, show, set, report)`);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2));
}
