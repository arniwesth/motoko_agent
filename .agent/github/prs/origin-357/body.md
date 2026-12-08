---
repo: arniwesth/motoko_agent
pr: 357
branch: fix/followup-turn-keeps-artifacts
ticket: null
title: "fix(session): carry ext_artifacts and telemetry into follow-up turns"
---

## Summary

When a run completed, the conversation loop started the next turn from a message seed with
`ext_artifacts: {}` and zeroed telemetry. `compaction_ai` keeps its rolling summary in
`ext_artifacts`, so every follow-up turn lost it and had to summarize the whole conversation in one
call. On a long session that call does not fit. This PR seeds the next run with what the last
completed run left, as the continuation path and the journal fold already do.

## Changes

- `src/core/session.ail`:
  - New `TurnCarry = { ext_artifacts, telemetry }`, with `empty_turn_carry`, `turn_carry_of_final`
    and `plan_turn_carry`.
  - `C2MessageSeed` gains `carry`. `c2_initial_state_carrying` starts the run from it.
    `c2_initial_state_with_counts` delegates with an empty carry, so its other callers are unchanged.
  - `conversation_loop_v2_with_policy` takes `carry`:
    - after an `Ok` run: `turn_carry_of_final(traced.final)`;
    - after an `Err`: the previous carry, as the loop already keeps the previous history;
    - on a session resumed from the journal: `plan_turn_carry(plan)`;
    - while a continuation is held, it keeps the old carry, which is unused because the
      continuation has its own copy.
  - `run_v2_from_messages_traced_with_identity` takes `carry` and passes it into the seed.
  - New exported `run_v2_session_follow_up_traced`: a follow-up turn for the DST, through the same
    function the loop calls.
- `scripts/dst/long_qwen_compaction_dst.ail`:
  - New scenario `compaction.follow_up_turn_keeps_artifacts`. Turn 1 is the existing long run.
    Turn 2 is a follow-up whose summarizer always returns an empty completion. With the carry,
    `compaction_ai` must apply at step 0 from the cached summary. A control run with
    `empty_turn_carry()` must not apply.
  - `long_ports_with(max_tools, summarizer_ok)` provides the failing summarizer.

Overlap: open PR #287 changes one line of `src/core/session.ail` (cost cap), away from these hunks.

## Governing docs

- `.agent/projects/013_core_architecture_for_dst/ADR-003-session-journal-and-resume.md`:
  - D1 has a run's `FinalState` hold `telemetry` and `ext_artifacts`.
  - D6's continuation carries both across the run boundary.
  - The fold keeps both across `run_started` (`journal.fold_entry`).
  - So a session resumed from its journal already started its next turn with the cache, while the
    live process did not. This PR makes the in-process loop agree with the fold.
- `.agent/projects/006_compactor_strategy/ADR-001-compaction-persistence.md`: `compaction_ai`'s
  rolling `{summary, boundary}` cache in `artifacts`. #351 made it survive a step. This PR makes it
  survive a turn.

## Predicted outcome

On a long multi-turn session, the first step of a follow-up turn logs `AI-cache-reused` or
`AI-folded` from the existing cache. It no longer logs `compaction_ai.summarizer_failed` on every
step.

The case that motivated this is `session_1796669649308`, run `r0.1`, on the omlx profile:
- `compaction_ai` failed at all 84 steps, `compaction_ai_applied` stayed at 310, and every
  `state_delta` showed the empty-artifacts digest.
- Context grew from 91k to 128k real tokens, and the run ended with an empty answer after about
  4.9 hours.

The DST scenario checks the mechanism. A rerun of a long two-turn session on omlx would confirm it
end to end.

#356 tracks the other half: what `compaction_ai` does when it has no usable cache.

## Test evidence

- `make compaction_dst_long_qwen`: `long_qwen_compaction_dst PASS count=14`, including
  `follow_up_turn_keeps_artifacts first_turn_last_ran_step=13 history=29`.
- The same target with `c2_initial_state_carrying` set back to `ext_artifacts: jo([])`:
  `scenario=compaction.follow_up_turn_keeps_artifacts invariant=follow-up turn reuses the first
  turn's compaction_ai cache at step 0`, `FAIL failed=1`.
- `make check_core`: `src/core/ type-check: 61 passed, 0 failed`.
- `make test`: `All core runtime module tests passed!`.
- `make new_contract_policy BASE=origin/main`: 3 new pure funcs, all justified.
  - `turn_carry_of_final` and `plan_turn_carry` carry contracts, and `ailang verify` reports both
    VERIFIED.
  - `empty_turn_carry` has a BLOCKED excuse (its result holds `Json`), and the checker confirmed it.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
