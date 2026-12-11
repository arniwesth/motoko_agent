---
repo: arniwesth/motoko_agent
pr: 358
branch: fix/provider-error-retry
ticket: null
title: "fix(core): retry a model stream that fails mid-answer (#349), and wait about four minutes by default"
---

## Summary

An OpenAI-compatible server can open a stream with HTTP 200 and then send an error chunk. AILANG v1.0.0-rc.4 returns that step as `Ok`, with no text and `finish_reason: "error"`, so `c2_loop` took it as an empty reply: no retry, the empty-stop guard told the model "You returned an empty response", and the run ended as a stop with an empty `error` (#349). A step that says it failed is now the failure it reports, and takes the `Err` arm: the wait, `agent.max_retries`, then `TermProviderFailure` with a message that says what happened.

The second change raises the retry defaults that a profile gets when it leaves the keys out:

| Key | Old default | New default |
|---|---|---|
| `agent.max_retries` | 3 | 8 |
| `agent.retry_base_ms` | 1000 | 2000 |
| `agent.retry_cap_ms` | 30000 | 60000 |

That is waits of 2, 4, 8, 16 and 32 seconds, then 60, about four minutes in all before giving up, where the old defaults gave up after seven seconds. A rate limit or a restarting gateway easily outlasts seven seconds.

Fixes #349.

## Changes

- fix(session): a step that ends with finish_reason "error" is a provider failure, not a reply (#349)
  - `recovery.failure_reported_as_answer` turns `Ok` with `finish_reason == "error"` into a retryable `AIError` (`in_band_stream_error`), and passes anything else through unchanged. Both carry a contract.
  - `session.c2_loop` reads every model step through it. The edit is on two existing lines of `session.ail` (the import and the `match`), so no line-anchored pin moved.
  - `world_state_probe` gains three rows: such a step is retried and the run reaches its answer; it costs the first wait; four in a row end the run with an error that says so and names the limit.
- feat(config): wait about four minutes before giving up on the model provider by default
  - `config.load_agent`'s three defaults, above.
  - Every tracked profile and the TUI's config templates set the three keys themselves, so none of them changes.
  - `phase_vocab.default_stream_retry`, which every entry point but the live launcher runs on, keeps 3, 1000 and 30000: the DST probes, the depth canary and the seeded fixtures are pinned to it. Its comment now says so.
- test(dst): an in-band provider error never reaches the empty-stop guard (#349)
  - A `phase_c2_wiring_scenarios` scenario with `empty_stop_guard` registered: four such steps give three `stream_error_retry` events, no `ext_solver_feedback`, and a run error.
- fix(recovery): contracts for failure_reported_as_answer and in_band_stream_error
  - A step that reports failure never comes back as an answer; nothing else is turned into a failure; what it becomes is retryable; an error stays an error with its retryable flag. The error itself is retryable and has a message.
  - Both pinned in `tools/verify_classify/contracts.register`.

7 files changed.

## Governing docs

- `.agent/projects/009_motoko_dst_execution/ADR-001-deterministic-test-world-architecture.md`: the line-anchored attribution sites (D4), which is why the `session.ail` edit is line-count neutral.
- `.agent/projects/027_z3_contracts/ADR-001-contract-classification-register.md`: §1 classes and §4, the new-contract policy, for the two new contracts.

## Predicted outcome

- A run whose provider sends an error chunk retries it like any retryable failure. If it keeps failing, the run ends with `TermProviderFailure` and `run_summary.error` reads "the model provider ended the stream with an error (finish_reason "error") and sent no message (gave up after N retries in a row; the limit is agent.max_retries)". The empty-stop guard no longer answers it.
- The server's own message is still lost: rc.4 drops it before Motoko sees the step. Once AILANG surfaces in-band errors as `Err`, the step arrives as `Err` with the server's message and this conversion no longer fires; nothing here needs to change for that.
- A profile that sets no retry keys waits up to about four minutes before giving up, instead of seven seconds. No tracked profile is such a profile.
- Not changed: the model calls extensions make through `ext_ai_step` (`session.ail:1134`, the compaction summary among them) read the step as before, and the TUI still shows nothing during a retry wait.

## Test evidence

Rebased onto `83a5420a` (#359). All runs on AILANG v1.0.0-rc.4, in a clone at `83a5420a` with this branch applied, beside the same checks on `83a5420a` alone.

- `make verify_classify_check`: 95 contracts, register agrees (83 substantive, 2 tautology, 0 spec-equals-body, 10 unclassified). The two new contracts are the two new `unclassified` entries.
- `make verify_core`: 91 proven, 4 bounded, 0 unstated, 0 blocked (89 on `main`); the two new contracts prove.
- `make verify_mutations`: 5 falsified, 0 unfalsified.
- `make new_contract_policy BASE=origin/main`: 2 in scope, both carry a contract; 2 test-only helpers out of scope.
- `make --keep-going terminal_trace smoke_driver world_state` (CI's heavy step): every target passes, the three new probe rows among them.
- `make check_core`: 61 passed, 0 failed. `make test`: exit 0.
- `make dst`: exit 2. Every failure line on this branch also appears on `83a5420a` alone; the branch adds none. Red on both:
  - `declared_vs_performed` (known-red);
  - eleven more, red on `main` with the same failure lines (`anchors` is the six moved `session.ail` anchors): `anchors`, `attribution_table`, `driver_leaf_inventory`, `driver_leaf_inventory_selftest`, `driver_only`, `driver_plus_compose`, `driver_plus_no_ops`, `ext_ambient_inventory`, `ext_ambient_inventory_selftest`, `ext_hook_scope_selftest`, `profile_definition`;
  - `test_coverage`, from resources alone: the two sweeps shared one machine, and the heaviest files (`session.ail`, `rpc.ail`, `dst_execution.ail`) were reported unrunnable on both. Run alone before the rebase it passed: 990 tests, 970 passed, 20 skipped, each against a recorded reason. The new skip is `failure_reported_as_answer`'s property ("no generator for parameter": its argument is a `std/ai` type).
- `phase_c2_wiring_scenarios` (part of `make dst`): PASS, 21 scenarios, the new one among them.
- `ailang test src/core/recovery.ail`: 6 passed, 1 skipped (that property), so a bare run exits 1. No `make` target runs this file bare.
- This change keeps `session.ail` at 6,044 lines, so no anchor moves because of it.

Mutant: `c2_loop`'s `match` reading `exchange.result` again instead of `failure_reported_as_answer(exchange.result)`.

| Check | With the change | With the mutant |
|---|---|---|
| probe: one in-band failure is retried, the run reaches its answer | pass | red: served as an empty answer, 0 retries, no error |
| probe: it costs the first wait | pass | red: 0 ms added |
| probe: four in a row end the run with an error naming the limit | pass | red: 0 retries, no error |
| scenario: the guard sends nothing | pass | red: the guard's feedback is sent |

Not run: a live run against a server that sends an error chunk. #349's step table is that observation on rc.4, and the change keys on exactly the `finish_reason` it records.
