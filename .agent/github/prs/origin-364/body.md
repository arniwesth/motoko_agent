---
repo: arniwesth/motoko_agent
pr: 364
branch: fix/rebaseline-attribution-anchors-pr357
ticket: null
title: "fix(dst): re-baseline session.ail attribution anchors after PR #357"
---

## Summary

Re-baselines the six `src/core/session.ail` clock attribution anchors that drifted after PR #357 (`e267f8a1`), fixing the failing `attribution_table` gate in `verify-extensions / DST gates (rest)` on `main`. Re-issues all four referring DST profiles against the updated attribution table content hash (`sha256:c16a16cc88d1977f52a4636370b4a620ba4aa2f1fb1fd5f4d1839ae33b00142e`).

## Changes

- Re-baselined the six `src/core/session.ail` clock anchors (pure offset drift from PR #357 `e267f8a1`):
  - `1463 -> 1503` (+40) — `p.clock_now(w0)`
  - `1722 -> 1762` (+40) — `ports.clock_now(env_id.next_state)`
  - `1834 -> 1874` (+40) — `ports.clock_now(world)`
  - `3523 -> 3563` (+40) — `st.provider.clock_sleep(capt.world, delay_ms)`
  - `3834 -> 3875` (+41) — `provider.ports.clock_now(derived.next_state)`
  - `4013 -> 4081` (+68) — `provider.ports.clock_now(derived.next_state)`
- Updated `tools/predicate-anchors/anchors.sh`, `src/core/dst_attribution_table.ail`, and `scripts/dst/attribution_table_dst.ail`.
- Re-issued all four referring DST profiles with the new `content_hash`:
  - `src/core/dst_driver_only.ail` (`39 -> 40`)
  - `src/core/dst_driver_plus_no_ops.ail` (`28 -> 29`)
  - `src/core/dst_driver_plus_compose.ail` (`20 -> 21`)
  - `src/core/dst_driver_plus_herdr.ail` (`9 -> 10`) and `scripts/dst/herdr_graded_dst.ail` (`driver_plus_herdr/9` -> `/10`)

8 files changed.

## Governing docs

- `.agent/projects/009_motoko_dst_execution/ADR-001-deterministic-test-world-architecture.md` (D4 attribution table & profile re-issue rule)

## Predicted outcome

`make attribution_table` and `verify-extensions / DST gates (rest)` pass on `main` (and on downstream PRs such as #362 once rebased/merged with `main`). Verified by CI `DST gates (rest)` turning green and all four DST profile gates passing.

## Test evidence

- D4 byte-identity check: `grep -oE 'clock_(now|sleep).*'` over `a3808a88:src/core/session.ail` and `HEAD` is identical; all six anchored lines are byte-identical at their new offsets.
- `make attribution_table` — PASS (12/12 anchors, `attribution_table_dst PASS`, `src/core/dst_attribution_table.ail` inline tests pass)
- `make driver_only driver_plus_no_ops driver_plus_compose driver_plus_herdr herdr_graded profile_definition` — PASS
- `ailang test` on all five modified `src/core/dst_*.ail` modules — PASS
- `make check_core` (`61/61`) and `make new_contract_policy BASE=origin/main` — PASS
