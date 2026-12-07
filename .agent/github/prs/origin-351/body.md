---
repo: arniwesth/motoko_agent
pr: 351
branch: fix/pre-step-artifact-threading
ticket: null
title: "fix(ext): pre-step stages see the chain's artifacts, not the step's"
---

## Summary

Each compactor in the pre-step chain was given the step-start `artifacts`, not the artifacts the
chain had threaded so far. A compactor that passes artifacts through unchanged put the old copy
back over what an earlier compactor had just written. `compaction_structural` does this on every
tier. With `compaction_ai` before `compaction_structural`, as in the `omlx` profile, the summary
cache was lost on every step where both compactors ran. This PR gives each compactor the threaded
artifacts, the same way the world is already threaded.

Observed in a 428-step session on qwen4-35b-a3b behind omlx (`session_1796594166713-f9ea91768d4d7d41`):

- The `compaction_ai` cache was saved only on the 6 steps where it ran alone (31, 33, 35, 37, 38, 39).
- On all 388 steps where both compactors ran, the cache was lost. This includes real folds at
  steps 186, 188 and 190 ("AI-folded 371 turns (331% -> 108%)").
- Each later step went back to the 57-turn summary from step 35. It was reused about 390 times
  while the history grew to 800 messages.
- Step 424 sent 127,507 tokens. omlx then returned its in-band error above its ~128k limit, and
  the run ended with no answer, by the path described in #349.

## Changes

- fix(ext): pre-step stages see the chain's artifacts, not the step's
  - `fold_pre_step_atoms` (`src/core/ext/runtime.ail`) now builds each compactor's view from
    `{ base | artifacts: artifacts }`. Before, it used `base`, which `entry_base(ctx, e)` builds
    from the step's ctx.
  - New `later_stage_sees_earlier_stage_artifacts_test`, registered in `run_effectful_tests`.

1 file changed.

## Governing docs

- `.agent/projects/006_compactor_strategy/ADR-001-compaction-persistence.md`: `compaction_ai`
  keeps a rolling `{summary, boundary}` in `artifacts`. This fix is what lets that cache survive a
  chain with more than one compactor.
- `.agent/projects/031_system_one_decisions/ADR-001-extension-owned-structured-decisions.md`:
  views are built per entry with `entry_base`. Only the pre-step fold threads `artifacts`, so only
  that fold re-seats them.

## Predicted outcome

- On steps where both compactors run, the `compaction_ai` artifact in `state_delta.ext_artifacts`
  changes whenever it folds. Before this fix it stayed frozen from step 39 to the end of the run.
- "AI-cache-reused N turns" reports an N that grows over the run, instead of staying at the step-35 value.
- A long run on the `omlx` profile should hold its payload under `context_limit` instead of
  climbing to the server's limit.

How to check: rerun a long session on the `omlx` profile and compare the `ext_artifacts` digest
and the compaction notes in the session log.

## Test evidence

- The new test fails without the fix
  (`src/core/ext/runtime.ail: 24 effectful tests passed, 1 failed`) and passes with it.
- `ailang run --caps IO --entry run_effectful_tests src/core/ext/runtime.ail`: 25 passed, 0 failed.
- `ailang test src/core/ext/runtime.ail`: 13 passed, 0 failed.
- `make check_core`: `src/core/ type-check: 61 passed, 0 failed`.
- `make effectful_tests`: every file passes, including `compaction_ai.ail` (8/8) and
  `session.ail` (4/4).

## Notes

- **Overlap:** draft PRs #35 and #21 also touch `src/core/ext/runtime.ail`. Neither has been
  updated since mid-2026, and this change is a single call site plus a test.
- **Not in this PR:** `compaction_ai`'s `cache_artifact` returns an object with only its own key,
  so it drops any other extension's artifacts when it compacts. Separately,
  `estimate_tokens_messages` ignores tool-call arguments. In the session above the estimate was
  15k against 127k tokens on the server.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
