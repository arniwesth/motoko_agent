---
repo: arniwesth/motoko_agent
pr: 355
branch: feat/pr-triage
ticket: null
title: "feat(pr): open-PR triage CLI, skill, and initial triage of 19 open PRs"
---

## Summary

Adds a reusable open-PR triage workflow (`tools/pr/triage.ts`, `make pr_triage_*` targets, and `.claude/skills/pr-triage/SKILL.md`) extending the `tools/pr/` pipeline to PR-level dispositions (`merge`, `close`, `needs-review`) under ADR-001's degree-1 invariant: `scan` gathers live GitHub/git facts into the gitignored cache, `set` records git-versioned verdicts with mandatory reasons and reviewed SHAs in `.agent/github/prs/<alias>-<n>/triage.yaml`, and nothing merges or closes PRs automatically.

Also records the initial deep triage across all 19 currently open PRs on `arniwesth/motoko_agent`: **4 ready to merge** (`#350`, `#266`, `#339`, `#337`), **6 needing further review** (`#287`, `#348`, `#314`, `#248`, `#224`, `#216`), and **9 recommended to close** (`#77`, `#69`, `#64`, `#63`, `#56`, `#37`, `#35`, `#21`, `#11`, with concrete salvage notes where live bugs or unique artifacts still exist).

## Changes

- `tools/pr/triage.ts`: CLI (`scan`, `show`, `set`, `report`) fetching mergeability, CI runs/statuses, branch divergence, non-`main` base branches, missing base files, `main` churn, superseded hints, cross-PR file overlaps, and PR template hygiene; caches facts in `.agent/github/cache/<alias>-<n>/triage.json` and persists judgments in `.agent/github/prs/<alias>-<n>/triage.yaml` with staleness detection on new commits, conflicts, or failing CI.
- `.claude/skills/pr-triage/SKILL.md`: judgment rubric and session workflow mirroring `.claude/skills/pr-review-loop/SKILL.md`.
- `Makefile` & `tools/pr/README.md`: adds `pr_triage_scan`, `pr_triage_show`, `pr_triage_set`, and `pr_triage_report` targets and documents the workflow.
- `.agent/github/prs/origin-*/triage.yaml` (19 files): initial diff-verified dispositions for all 19 open PRs.

23 files changed.

## Governing docs

- `.agent/projects/016_github_ops/ADR-001-github-pr-ops-pipeline.md` (D2 `.agent/github/` tree, D3 cache/state separation & mandatory reasons, D6 authoritative `(repo, pr)` tuple, C9 bot identity, degree-1 automation).
- `.claude/skills/pr-review-loop/SKILL.md` (sibling comment-level triage loop).

## Predicted outcome

- Future PR backlog reviews take a single `make pr_triage_scan` + `make pr_triage_report` to surface only untriaged or `STALE` PRs rather than re-reading unchanged PRs from scratch.
- All 19 currently open PRs have a durable, auditable disposition (`merge` / `close` / `needs-review`) with concrete blockers and salvage notes so merges, closes, and bug-salvage follow-ups can be executed deliberately without losing live bugs (`#64`, `#63`, `#77`) or unique artifacts (`#21`, `#56`, `#11`).
- Checked by verifying `make pr_triage_scan && make pr_triage_report` reports 0 untriaged/stale PRs until a PR changes on GitHub, and flags `STALE` when new commits land or mergeability regresses.

## Test evidence

- `make pr_triage_scan` in `/workspaces/motoko_agent-pr-triage`: scanned all 19 open PRs on `arniwesth/motoko_agent` (exited 0, cached all 19 `triage.json` files).
- `make pr_triage_set` across all 19 PRs + round-trip parse check via `readJudgment` from `tools/pr/triage.ts`: verified all 19 `triage.yaml` files parse cleanly with valid `repo`, `pr`, `verdict`, and `reason`.
- `make pr_triage_show PR=37`: verified non-`main` base signal (`base:autoresearch-research`), file listing, and recorded judgment display.
- `make pr_triage_report`, `make pr_triage_report PR_FLAGS="--only stale"`, `make pr_triage_report PR_FLAGS="--only merge"`, and `make pr_triage_report PR_FLAGS="--format md"`: verified table, filter, and Markdown outputs (`4 merge, 9 close, 6 needs-review, 0 untriaged`).
- No `src/core/*.ail` or `src/tui/` files modified.
