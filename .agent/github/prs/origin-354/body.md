---
repo: arniwesth/motoko_agent
pr: 354
branch: test/dst-compaction-artifact-survival
ticket: null
title: "test(dst): compaction_ai's artifact must survive a structural stage"
---

## Summary

The long-session compaction DST registers `compaction_ai` before `compaction_structural`, the
same order that hid the bug fixed in #351. It passed on the broken code for two reasons:

- **The trigger never happened.** Each AI fold brought usage down to 61%, below the structural
  compactor's 70% tier. The structural compactor passed through on every step and never wrote the
  old artifacts back.
- **The checks couldn't see it.** They only counted applied stages, and a cache discarded one stage
  later still counts.

This PR adds a check that the cache is saved at the end of each step, and a scenario that reaches
the case where both compactors apply. The new scenario fails on the code from before #351.

## Changes

- test(dst): compaction_ai's artifact must survive a structural stage
  - `artifact_survival_failures`: whenever `compaction_ai` applies at step N, the step's
    `state_delta` must save artifacts with `compaction_ai.last_ran_step == N`. It rebuilds the
    saved value from the `state_delta` records, which include artifacts only when they changed.
    It is added to `compaction.long_qwen_ai_multiple_compactions`.
  - New scenario `compaction.ai_artifact_survives_structural`. It uses the same setup with
    `keep_recent_tokens` 900, so usage after each fold stays above the structural tier.
  - The scenario asserts that both compactors apply in the same step at least three times before
    it checks the cache. If a future change takes the fixture out of that case, the scenario fails
    instead of passing without testing anything.
  - `compaction_ai_hook()` now calls `compaction_ai_hook_keep(600)`, so the existing scenarios
    don't change.

1 file changed.

## Governing docs

- `.agent/projects/001_DST/ADR-004-long-qwen-compaction-session-dst.md`: asks for this order of
  compactors "matching shipped profiles", and for an artifact-cache scenario. Its cache scenario
  calls `compact_with_ai` directly, outside the compactor chain, so it can't see a later stage
  overwriting the cache. This PR adds the check that runs through the chain.
- `.agent/projects/006_compactor_strategy/ADR-001-compaction-persistence.md`: the rolling
  `{summary, boundary}` cache in `artifacts` that this check protects.

## Predicted outcome

- `make compaction_dst` / `make dst` gain a scenario: `long_qwen_compaction_dst PASS count=13`
  instead of `count=12`.
- Any future change to the pre-step chain or session that drops or overwrites a compactor's
  returned artifacts fails `compaction.ai_artifact_survives_structural`. The failure names each
  step where it happened and the `last_ran_step` that was actually saved.

## Test evidence

How many steps had both compactors applying, by `keep_recent_tokens`:

| `keep_recent_tokens` | Steps with both applied |
|---|---|
| 600 (existing scenario) | 0, every fold lands at 61% |
| 900 (chosen) | 11 |
| 1300 | 10 |
| 1800 | 8 |

- **Pre-#351 runtime** (`src/core/ext/runtime.ail` from `af1093b2`, the commit before the fix):
  `compaction.ai_artifact_survives_structural` fails with
  `compaction_ai artifact written at step N is persisted at step N` at all 11 steps
  (`persisted last_ran_step=-1`). `compaction.long_qwen_ai_multiple_compactions` still passes
  there, which confirms the gap.
- **`main` (17a65e66)**: `make compaction_dst_long_qwen` gives
  `ai_artifact_survives_structural both_applied=11` and `long_qwen_compaction_dst PASS count=13`.
- `ailang check scripts/dst/long_qwen_compaction_dst.ail`: no errors.

## Notes

- **Overlap:** #287 also changes this file, but only `no_rates()`, which this PR doesn't touch.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
