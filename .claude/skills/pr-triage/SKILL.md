---
name: pr-triage
description: Systematically triage all open pull requests on this repo into three actionable buckets — merge, close, or needs-review — backed by automated git/GitHub facts, diff inspection, and git-versioned dispositions. Use when the user asks to triage open PRs, decide which PRs to merge or close, clean up stale/draft PRs, or review the PR backlog.
---

# PR triage

`tools/pr/triage.ts` mechanizes fact collection and judgment bookkeeping across open PRs; this
skill supplies the evaluation half. Like `pr-review-loop`, it follows ADR-001's degree-1 rule:

> **Scan only adds facts; only explicit triage calls change judgments. Never merge or close PRs automatically.**

Governing document: `.agent/projects/016_github_ops/ADR-001-github-pr-ops-pipeline.md`.

## Loop

### 1. Gather facts

```bash
make pr_triage_scan                # fetch open PRs on origin, check CI, conflicts, drift, overlaps
make pr_triage_report              # overview table of all open PRs and current verdicts
```

`pr_triage_scan` writes regenerable JSON to `.agent/github/cache/<alias>-<n>/triage.json` and never
modifies any recorded judgment in `.agent/github/prs/<alias>-<n>/triage.yaml`.

### 2. Inspect each PR (facts + diff + main)

Do not decide from titles or ages alone. For every untriaged or `STALE` PR:

```bash
make pr_triage_show PR=350                         # full fact sheet, signals, overlaps, churn
make pr_triage_show PR=350 PR_FLAGS="--diff"       # include unified diff
```

Check:
1. **Already landed or superseded?** Check `superseded_hints`, `ahead_by == 0`, `missing_on_main`,
   and compare the diff against current `origin/main` to see whether the bug was already fixed or
   the design moved on.
2. **Mergeability & CI:** Check `mergeable_state`, failing CI runs, and whether the branch is
   cleanly mergeable or needs a nontrivial rebase.
3. **Diff soundness:** Read the actual diff against current `origin/main`.
   - For `src/core/` changes: verify AILANG syntax/effects, Z3 contract policy (`CONTRIBUTING.md`),
     and test coverage.
   - For `src/tui/` or `tools/` changes: check error handling, types, and tests.
   - For `docs/` / `.agent/` changes: verify claims/grounding and whether it belongs on `main`.
4. **Review comments & overlaps:** Check `reviews`, `comments.queue_open` (`make pr_queue`), and
   `overlaps_with` (other open PRs touching the same files).

When triaging many PRs (e.g., 10+), fan out read-only diff inspection across parallel research
subagents grouped by category (ready code PRs, doc PRs, old drafts), then synthesize and verify
borderline cases directly.

### 3. Apply the decision rubric

Assign exactly one verdict per PR:

- **`merge`** — Ready to land now (or after a trivial branch update).
  - Cleanly mergeable (no conflicts) and CI passing (or docs-only with no failing checks).
  - Diff is correct, scoped, and still relevant against current `origin/main`.
  - No unresolved `CHANGES_REQUESTED` reviews or open high-priority comment queue items.
  - Note any minor pre-merge checks (e.g., squash merge, branch update) in `--blockers` if needed.

- **`close`** — Should be closed rather than merged.
  - Superseded by commits already on `origin/main` or by a newer PR (cite exact commit/PR!).
  - Empty diff (`0` commits ahead) or obsolete files deleted/rewritten on `main`.
  - Explicitly labeled `do not merge` or superseded experimental branch.
  - Abandoned draft whose premise no longer matches the codebase.
  - **Rule:** `--reason` MUST name the superseding commit/PR or exact evidence so nothing is
    silently lost or re-litigated later. If a stale draft still holds a useful salvageable idea,
    note that explicitly in `--reason` or `--blockers`.

- **`needs-review`** — Cannot be cleanly merged or closed yet; needs human decision or author work.
  - Failing CI, merge conflicts requiring author resolution, or `CHANGES_REQUESTED`.
  - Active substantive feature/research PR with open architectural, scope, or security questions.
  - Draft that still has live, unlanded value and needs the owner to confirm whether to revive or
    close it.
  - **Rule:** Always supply `--blockers` with the specific question, failing check, or conflict to
    resolve so the reviewer knows immediately what action unblocks it.

### 4. Record verdicts

```bash
make pr_triage_set PR=350 PR_FLAGS='--verdict merge --confidence high --reason "Cleanly forwards AILANG_RIG_LEASE and OPENROUTER_SESSION_ID; CI green, no conflicts"'
make pr_triage_set PR=69  PR_FLAGS='--verdict close --confidence high --reason "Superseded on main by commit <sha>; 5 months stale draft with conflicts"'
make pr_triage_set PR=348 PR_FLAGS='--verdict needs-review --confidence medium --reason "Substantive sandbox port-relay feature" --blockers "Review security boundary of host port forwarding; resolve CI check"'
```

Never hand-edit `triage.yaml`: `pr_triage_set` stamps `reviewed_head_sha`, `reviewed_main_sha`, and
`reviewed_at` so future runs automatically flag `STALE` when new commits arrive or conflicts appear.

### 5. Emit the report

```bash
make pr_triage_report PR_FLAGS="--format md"
make pr_triage_report PR_FLAGS="--format md --out .agent/github/triage-report.md"
make pr_triage_report PR_FLAGS="--only stale"
```

Present the grouped report (**Merge** / **Needs Further Review** / **Close**) to the user so they
can execute merges and closes deliberately on GitHub.

## Do not

- Merge or close PRs on GitHub automatically — degree-1 automation is the rule.
- Recommend `close` without verifying against `origin/main` whether the work actually landed or
  diverged.
- Recommend `merge` on a PR with conflicts, failing CI, or unread diffs.
- Hand-edit `triage.yaml` or omit `--reason`.
