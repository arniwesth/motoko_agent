---
repo: arniwesth/motoko_agent
pr: 360
branch: fix/compaction-and-empty-stop-guard
ticket: null
title: "fix(compaction,empty-stop-guard): count tool calls, keep active summaries, and reset stop streak after tools"
---

## Summary

Fixes five failure modes encountered in long, tool-heavy agent sessions:

1. **`empty_stop_guard` streak reset (`packages/motoko-ext-empty-stop-guard/empty_stop_guard.ail`):** Count `[motoko-empty-stop-guard]` markers since the newest tool result (`count_markers_since_last_tool`) instead of across the whole session history, so isolated output-limit truncations (`finish_reason: "length"`) separated by productive tool calls do not terminate a multi-hour run after two occurrences while consecutive empty replies still stop at `budget() = 2`.
2. **Tool-call visibility and sizing in compaction (`src/core/compaction.ail`, `packages/motoko-ext-compaction-ai/compaction_ai.ail`, `packages/motoko-ext-compaction-structural/compaction_structural.ail`):** Include `tool_calls` names and serialized arguments in char/4 token estimation across all three copies (preserving core/extension parity), and include bounded tool-call representations (400-char argument cap) in `format_msg` so the AI summarizer sees tool invocations on assistant turns with empty prose.
3. **Rolling summary stability and deadlock avoidance (`packages/motoko-ext-compaction-ai/compaction_ai.ail`, `packages/motoko-ext-compaction-ai/types.ail`):** Once a valid rolling summary (`CacheValid`) exists, keep applying it even if calibrated usage falls below `threshold_pct` instead of passing through the full uncompacted history and busting prompt caches; lower default `hard_override_pct` from `95` to `65` (below `compaction_structural.elide_tier_pct() = 70`) so rolling summaries refresh before structural elision starves them; and bound the folded `old` prefix to `max_fold_tokens` even when `keep_recent_tokens == 0`.

## Changes

- `packages/motoko-ext-empty-stop-guard/empty_stop_guard.ail`: add `count_markers_since_last_tool`, switch `decide_with_budget` to per-streak counting (keeping `count_markers` exported), and add unit tests for reset-after-tool behavior.
- `packages/motoko-ext-compaction-ai/types.ail`: lower `default_config().hard_override_pct` from `95` to `65`.
- `packages/motoko-ext-compaction-ai/compaction_ai.ail`: include `tool_calls` in token estimation and `format_msg` (bounded at 400 chars/call), keep `CacheValid` active below `threshold_pct`, enforce `max_fold_tokens` via `split_body_bounded` / `take_count_under_cap` when `keep_recent_tokens == 0`, and add unit + effectful tests.
- `packages/motoko-ext-compaction-structural/compaction_structural.ail` & `src/core/compaction.ail`: include `tool_calls` names and arguments in `estimate_tokens_messages` and add unit tests.
- `scripts/dst/long_qwen_compaction_dst.ail`: update the three exact-boundary token constants in `scenario_output_headroom_exact_boundary` (+9 segment / +8 repinned tokens from its two `HeadroomFixture` tool calls).
- `ailang.lock`: refresh content hashes for the three modified local extension packages.

## Governing docs

- `.agent/projects/031_system_one_decisions/ADR-001-extension-owned-structured-decisions.md` (ABI 8.0 pure/AI extension boundaries and core/extension calibration parity)
- `.agent/projects/027_z3_contracts/ADR-001-contract-classification-register.md` (`new_contract_policy` and `verify_classify_check`)

## Predicted outcome

- Long tool-heavy sessions recover cleanly from isolated output-limit truncations without prematurely ending on the third occurrence, while genuinely stalled models still terminate after 2 consecutive empty replies.
- Compaction thresholds, fold budgets, and AI summaries accurately account for large tool-call payloads (such as file writes and shell scripts), and default `compaction_ai` + `compaction_structural` stacks maintain prompt-cache stability and refresh rolling summaries before structural elision degrades context to `keep_last = 1`.
- Verified by unit tests, effectful tests, DST compaction/wiring/conformance/depth-canary suites, `check_core`, and Z3 contract gates.

## Test evidence

All checks run on `fix/compaction-and-empty-stop-guard` with AILANG `v1.0.0-rc.4` and Z3 `4.8.12`:

- `ailang test packages/motoko-ext-empty-stop-guard/empty_stop_guard.ail` — 9 passed, 0 failed
- `ailang test packages/motoko-ext-compaction-ai/types.ail` — 2 passed, 0 failed
- `ailang test packages/motoko-ext-compaction-ai/compaction_ai.ail` — 8 passed, 0 failed
- `ailang test packages/motoko-ext-compaction-structural/compaction_structural.ail` — 11 passed, 0 failed (1 pre-existing property skipped: no generator for `list[Msg]`)
- `ailang test src/core/compaction.ail` — 9 passed, 0 failed
- `make effectful_tests` — all passed (including 9/9 in `compaction_ai.ail`)
- `make compaction_dst` — PASS (`compaction_policy_dst` 3/3, `compaction_catalog_dst`, `runtime_status_tool_dst`, `compaction_cursor_probe`, `long_qwen_compaction_dst` 14/14)
- `make phase_c_l1` — PASS
- `make conformance` — 11/11 invariants + registry probe PASS (`compaction_ai`, `compaction_structural`)
- `make depth_canary` — PASS (tier 0 frame-free + tier 1 seeds 155, 10, 215)
- `make driver_plus_no_ops ext_hook_scope ext_call_inventory` — PASS
- `make new_contract_policy BASE=origin/main` — PASS
- `make verify_core` — 91 proven, 4 bounded, 0 blocked, 0 failed
- `make verify_mutations` — 5 falsified, 0 unfalsified
- `make verify_classify_check` — 95 contracts, register agrees
- `make check_core` — 9/9 extensions booted, `check_single_construction` 580 files 0 breaches, `src/core/` type-check 61 passed, 0 failed
