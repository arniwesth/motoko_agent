---
repo: arniwesth/motoko_agent
pr: 346
branch: feat/ailang-v1.0.0
ticket: null
title: "build: upgrade to AILANG v1.0.0-rc.4 (builds on #345)"
---

## Summary

Moves Motoko from AILANG v0.60.4 to v1.0.0-rc.4. The branch starts from #345 (v0.64.0) unchanged; main had not moved since #345 was cut, so this is #345 plus the commits that make it green and carry it to rc.4. #345's four red CI checks were real failures, not CI running an old AILANG. Two rc.4 behaviours caused them, and both are fixed here: `ailang test` refuses effectful inline tests, and counterexamples name parameters as declared. Merging this makes #345 redundant; this PR does not touch #345 itself.

## Changes

- feat: upgrade to AILANG v0.64.0 (Message.media, stdlib renames, MOD007, lock v1). This is #345, unchanged.
- chore(lock): re-lock motoko-ext-compose after the sliceLen rename
- test: run the 69 effectful inline tests through run_effectful_tests. AILANG ≥0.60.6 refuses `tests [...]` on a function with effects. A new `make effectful_tests` runs them through `ailang run --caps IO`, and it is wired into CI (verify-extensions coverage job), DST and verify_skills_tests.
- fix(verify_mutations): match counterexamples by the declared parameter name (`s: String`, not `$p_s`)
- build: pin AILANG v1.0.0-rc.4. Covers ailang.toml, install-prerequisites (with a prerelease-aware `semver_ge`), CI, dst-setup, docs and devcontainer. All locks are regenerated.
- fix(verify): read AILANG v1.0's qualified verdicts (`VERIFIED (bounded: depth N)`, `VERIFIED (inductive: …)`, `INCONCLUSIVE`).
  - Covers classify.py, new_contract_policy.py, survey.py, verify_core and verify_ext.
  - A bounded VERIFIED is counted as "bounded", never as a proof.
  - A DETERMINE probe whose result type has no Eq is dropped, not fatal (det = NO-EQ).
- feat(contracts): contracts on the four media `pure func`s #345 added. new_contract_policy failed on them, and an excuse would not stand because each verifies with a trivial contract. Register re-pinned: 89 contracts, 82 substantive, 2 tautology, 5 unclassified.
- fix(test): put the A5 attribution anchors back where they were. The new imports are joined onto existing import lines, so nothing is re-baselined and no profile is re-issued.
- docs(contributing): say what `unclassified` covers on AILANG v1.0
- fix(dst): pin canonical_media_part's never-run property by name. AILANG generates property inputs only for same-file types, and `ailang test` exits 1 on any skip. The new `scripts/ailang_test_named_skips.sh` pins the skip by name; `--allow-skips` would pass a suite where nothing ran.

87 files changed.

## Governing docs

- `.agent/projects/012_continuous_ailang_adoption/RESEARCH-continuous-ailang-feature-adoption.md`: AILANG version adoption.
- `.agent/projects/027_z3_contracts/ADR-001-contract-classification-register.md`: §1 classes, §4 new-contract policy. Governs the verify/classify changes and the new contracts.
- `.agent/projects/009_motoko_dst_execution/ADR-001-deterministic-test-world-architecture.md`: the A5 attribution anchors kept in place.

## Predicted outcome

- CI installs rc.4 through `scripts/install-prerequisites.sh` and `.github/actions/dst-setup`. Watch the setup steps first: this is the one path not exercised locally, since the container's shared `ailang` was left at v0.60.4.
- The four checks red on #345 go green.
- verify-extensions' coverage job gains `effectful_tests`, which should read 69/69 in 10 files.
- `make dst` should fail only on `declared_vs_performed`, which is known-red, listed in DST_KNOWN_RED, and fails identically on main.
- The TUI suites should pass on CI's Bun 1.3.14. Locally, 4 suites fail to load under Bun 1.4.5 with depd `callSite.getFileName is not a function`; this does not depend on the AILANG version.

## Test evidence

All local runs used a private rc.4 binary first on PATH (`AILANG v1.0.0-rc.4`, with the tag's `std/` beside it), at the branch head unless noted.

- Exit 0, with headline counts where they matter:
  - `make check_core`
  - `make test`
  - `make verify_core`: 85 proven, 4 bounded, 0 unstated, 0 blocked
  - `make verify_ext`: 6 proven
  - `make verify_classify_check`: register agrees
  - `make new_contract_policy BASE=origin/main`: 4 in scope, all justified
  - `make verify_mutations`
  - `make verify_skills_tests`
  - `make effectful_tests`: 69/69
  - `make test_coverage`: 965 of 982 passed, 17 skips, all of a recorded reason
  - `make test_coverage_selftest`
  - `make registry_gen_check`
  - `make anchors`: 10/10
  - `make attribution_table`
  - `make smoke_no_delegated_storm`
  - `make verify_profile_dir_agreement`
  - `ailang lock --check` on every lock outside `.agent/` (the three historical evidence locks under `.agent/projects/031…` are left stale on purpose)
- `make -j8 dst`: exit 2, "FAILED (1): declared_vs_performed known-red … no new failures; this is the expected outcome on a clean tree". All other DST targets pass, including `event_vocabulary` and `terminal_trace`.
- Headless end to end: `scripts/run-agent.sh --headless` with a profile using `backend.mode: "none"` and openrouter/z-ai/glm-5. It ran WriteFile then ReadFile and exited 0, and the file held the expected line.
- `cd src/tui && bun run test` (Bun 1.4.5): 481/481 tests pass. 4 suites fail at import (depd under Bun 1.4.5), the same as with v0.60.4.
- `ailang check` over every tracked `.ail`: rc.4 matches v0.64.1. Against v0.60.4 the only difference is 22 fixture files hitting MOD010 without `AILANG_RELAX_MODULES`; the tools that use them set it.

Notes for review:
- Open PR #287 also edits `src/core/session.ail` and `src/core/journal.ail`, so expect a rebase conflict for whichever lands second.
- The TUI host spawns the runtime without `Rand` while `supervisor.ail`'s `main` declares it. rc.4 prints a "Note" for that at every start. This was the case before this PR and is unchanged here.
- `ailang test src/core/journal.ail` on its own now exits 1: three of the new contracts take `Json`/`MediaPart`, so their properties never run. No target runs that file this way, and test_coverage tolerates the reason.
