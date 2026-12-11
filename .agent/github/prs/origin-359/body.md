---
repo: arniwesth/motoko_agent
pr: 359
branch: fix/ci-session-skips-register
ticket: null
title: "fix(ci): two of main's three red CI jobs, both left by #357's session.ail contracts"
---

## Summary

`verify-extensions` has failed on `main` (`bb9c9b5c`) on its last four runs, in three jobs. Two of the causes come from the two contracts #357 put in `session.ail`, on `turn_carry_of_final` and `plan_turn_carry`, and this fixes those two. The third, six moved attribution anchors in `session.ail`, is left alone: re-pinning them is a D4 decision that re-issues four DST profiles.

| Job | Why it is red on `main` | Here |
|---|---|---|
| DST gates (heavy) | `terminal_trace` runs `ailang test src/core/session.ail` bare. The two contracts take `journal.ail`'s `FinalState` and `ResumePlan`, AILANG derives no generator for either, both properties are skipped, and `ailang test` exits 1 on any skip. | Fixed: the two skips are pinned by name |
| verify_core + mutations + classify + contract policy | `verify_classify_check`: the two contracts have no register entry. The job then skips `new_contract_policy`. | Fixed: both are pinned |
| DST gates (rest) | `anchors`: six `session.ail` sites the attribution table names have moved. | Not changed |

## Changes

- fix(dst): terminal_trace pins session.ail's two skipped properties by name
  - `SESSION_PINNED_SKIPS` and `scripts/ailang_test_named_skips.sh`, as the target already does for `phase_vocab.ail`. Any other skip, or any failure, still fails it.
- fix(contracts): pin #357's turn_carry_of_final and plan_turn_carry in the register
  - Two lines copied from a `make verify_classify` run on `main`, and the totals line. No other entry changes.

2 files changed.

## Governing docs

- `.agent/projects/027_z3_contracts/ADR-001-contract-classification-register.md`: §1 classes, and the register as the pin `verify_classify_check` holds the tree to.
- `.agent/projects/009_motoko_dst_execution/ADR-001-deterministic-test-world-architecture.md`: D4, the attribution table and the profile re-issue, which is why the anchors are not touched here.

## Predicted outcome

- On this branch, `DST gates (heavy)` and the contract job go green. `DST gates (rest)` stays red on `anchors` alone, as on `main`.
- Open PRs that touch `contracts.register` (#287, #358) will conflict with this one on the totals line, and with each other: the count of `unclassified` entries.
- Not changed: the anchors, and the twelve `make dst` targets that are red on `main` with them.

## Test evidence

AILANG v1.0.0-rc.4, in a clone at `bb9c9b5c` with this branch applied, with z3 and ripgrep installed.

- `make --keep-going terminal_trace smoke_driver world_state` (the heavy job's step): every target passes; `session.ail`: 44 passed, 2 skipped, each pinned by name. On `bb9c9b5c` alone `terminal_trace` fails at that line, as in CI.
- `make terminal_trace SESSION_PINNED_SKIPS=turn_carry_of_final_property_1`: fails, naming `plan_turn_carry_property_1` as a skip nobody pinned.
- `make verify_classify_check`: 93 contracts, register agrees (83 substantive, 2 tautology, 0 spec-equals-body, 8 unclassified).
- `make verify_core`: 89 proven, 4 bounded, 0 unstated, 0 blocked.
- `make verify_mutations`: 5 falsified, 0 unfalsified.
- `make new_contract_policy BASE=origin/main`: no pure func added.
