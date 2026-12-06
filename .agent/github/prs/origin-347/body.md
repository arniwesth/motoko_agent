---
repo: arniwesth/motoko_agent
pr: 347
branch: feat/stream-retry-backoff
ticket: null
title: "feat(core): wait before retrying a failed model stream, give up after agent.max_retries"
---

## Summary

A retryable model error was retried at once, for as long as the step budget lasted: against an endpoint that kept failing, 1,000 retries in four seconds, a step each. The loop now waits before each retry and gives up after a number of retries in a row.

Both are set by three profile keys that `config.ail` has always parsed and that every tracked profile sets, but that nothing read:

| Key | Meaning | Default |
|---|---|---|
| `agent.max_retries` | retries in a row before giving up; `0` means never retry | 3 |
| `agent.retry_base_ms` | the first wait | 1000 |
| `agent.retry_cap_ms` | the longest wait | 30000 |

The wait doubles with each failure in a row and a model answer starts it over. When the limit is reached the run ends with the provider's error and a note: `(gave up after 3 retries in a row; the limit is agent.max_retries)`.

## Changes

- feat(core): wait before retrying a failed model stream, give up after agent.max_retries
  - `Ports` gains `clock_sleep`. The live adapter sleeps; `virtual_sleep` and `recording_sleep` move the world's clock, so a deterministic run takes the same path without waiting. The wait is advanced and witnessed as a `ClockRead`.
  - `StepPolicy` gains `stream_retry` (`phase_vocab.StreamRetry`). The live launcher passes the profile's values through `run_v2_with_conversation` and `run_v2_resume_with_conversation`. Every other entry point runs on `default_stream_retry()`.
  - `recovery.stream_retry_delay_ms` takes the base and the cap, with a contract. `should_retry_stream_error` is unchanged.
  - Every edit to `session.ail` and `stub_step.ail` is on an existing line, so no line-anchored pin moved.
- fix(dst): re-pin the depth canary and the seeded generator's surviving fixture
  - The wait moves the world's clock and the seeded generator salts its provider draws with `clock_ms`, so a seeded run that retries draws differently from its first retry on. Of seeds 1..60, the 11 whose runs retry changed; the other 49 are identical.
  - Depth canary rows 6 and 22 become 155 and 215. The generator's `rich` fixture goes 632 -> 2305, chosen from a re-sweep of 1..4000 recorded in the file.
- feat(dst): declare the retry wait's clock sites and re-issue the four profiles
  - Attribution table: `session.ail:3523` (routed) and `stub_step.ail:204` (the live sleep, declared unrouted). No gate asked for this, because the table's discovered set is not derived mechanically.
  - Fault catalogue: `provider_error_retryable`'s `logical_transition` names the wait and the limit; `fault-catalogue/3` -> `/4`.
  - Profiles: `driver_only` v39, `no_ops` v28, `compose` v20, `herdr` v9.

28 files changed.

## Governing docs

- `.agent/projects/009_motoko_dst_execution/ADR-001-deterministic-test-world-architecture.md`: every driver effect goes through `Ports` with the world threaded (the reason the wait is a port and not an ambient sleep); D4, the attribution table and the profile re-issue; D8, the fault catalogue's version rule.
- `.agent/projects/027_z3_contracts/ADR-001-contract-classification-register.md`: §1 classes and §4, the new-contract policy, for the two new contracts.

## Predicted outcome

- A run whose model call fails with a retryable error waits `retry_base_ms`, then twice that, up to `retry_cap_ms`, and stops after `max_retries` retries in a row. With the defaults that is waits of 1, 2 and 4 seconds, then the error.
- Every tracked profile sets `max_retries: 3`, so each now gives up after seven seconds of waiting. Before this change such a run spent its step budget in seconds, so this is not less patient than before, but a profile behind a rate-limited gateway may want a higher value. No profile is changed here.
- `make dst` fails only on `declared_vs_performed`, which is known-red and fails identically on main.
- An open pull request that re-issues the four profiles, or re-pins the depth canary or the seeded generator's fixture, will conflict with this one.
- Not changed: the TUI does not handle `stream_error_retry`, so it shows nothing new during a wait. A 30-second wait reads as a slow step.

## Test evidence

All runs on AILANG v1.0.0-rc.4 at the branch head.

- `make dst`: exit 2, one failure, `declared_vs_performed` (known-red); the sweep prints "no new failures".
- `make test`: exit 0.
- `make check_core`: 61 passed, 0 failed.
- `make verify_core`: 87 proven, 4 bounded, 0 unstated, 0 blocked.
- `make verify_mutations`: 5 falsified, 0 unfalsified.
- `make verify_classify_check`: 91 contracts, register agrees (83 substantive, 2 tautology, 0 spec-equals-body, 6 unclassified). The new unclassified one is `default_stream_retry`, whose result is a record with no `Eq`.
- `make new_contract_policy BASE=origin/main`: 2 in scope, both carry a contract.
- `tools/predicate-anchors/anchors.sh`: 12 anchors, none moved.
- `make driver_leaf_inventory driver_leaf_inventory_selftest`: `ClockRead=6`, self-test 0 failures, including a new mutant for an unwitnessed wait.
- Not run: the TUI suites. Nothing under `src/tui` changed.

Eight new rows in `scripts/dst/world_state_probe.ail` (part of `make world_state`). Seven were run against the one-edit mutant of `session.ail` they name, and each went red; the eighth is their control.

| Row | Mutant |
|---|---|
| one failure costs the first wait | the retry arm reads the clock instead of sleeping |
| the second failure in a row waits twice as long | the count of retries is not incremented |
| a model answer starts the waits over | the count survives a good tool step |
| each wait is a witnessed clock request | the wait's successor is not advanced |
| the third failure in a row is still retried | the limit is one too strict |
| the fourth failure in a row ends the run | the limit is not applied |
| the run's error names the limit | the terminal arm reports the provider's message alone |

Live, headless, against a scripted stub model that fails its first N requests:

| Profile `agent` settings | Model | Requests | Seconds between them | Outcome |
|---|---|---|---|---|
| main (`d61630f1`) | fails 4 times | 6 | 0.0, 0.0, 0.0, 0.0, 0.0 | task completed |
| none set | stays down | 4 | 1.0, 2.0, 4.0 | gave up; the error names the limit |
| `max_retries` 6, `retry_base_ms` 200, `retry_cap_ms` 1000 | stays down | 7 | 0.2, 0.4, 0.9, 1.0, 1.0, 1.0 | gave up |
| the same | fails 4 times | 6 | 0.2, 0.4, 0.8, 1.0, 0.0 | task completed |
| `max_retries` 0 | fails once | 1 | none | ended at once |

A cancel sent during a 16-second wait (`max_retries` 12) ended the run 2.0 seconds later with no process left behind.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
