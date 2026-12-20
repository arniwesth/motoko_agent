---
repo: arniwesth/motoko_agent
pr: 367
branch: feat/tern-native-ui
ticket: null
title: "feat(tui): native Tern UI via @oh-my-pi/pi-tui, AILANG syntax highlighting, and UI-DST"
---

## Summary

Migrates Motoko's interactive TUI (`src/tui/`) from `@mariozechner/pi-tui` to `@oh-my-pi/pi-tui@19.8.6` (MIT) so Motoko renders natively inside Tern over the Tern Surface Protocol (TSP) with semantic chat cards, diffs, syntax-highlighted code blocks, native Retina header portrait, docked `omp.composer.*` bar, floating tray, Work Tape overlay, and OSC 7501 status reporting — while preserving synchronized ANSI terminal rendering everywhere else (including `herdr`, tmux, and non-Tern terminals).

Also adds a deterministic UI-DST test suite + live Tern DST demo (`bun run demo:dst`), installs an AILANG `.sublime-syntax` grammar aligned with `stencil-hq/tern` (`SCOPE_TOKENS`), removes the stale `Core v0.2.0` banner/probe, fixes two AILANG v1.1.0 startup warnings (`Rand` capability + `models registry:` stderr note), and updates the `default` profile to `openrouter/deepseek/deepseek-v4.1-flash-1214` (1,048,576 context window). Zero changes to `src/core/*.ail`, `rpc.ail`, or headless loggers (`PlainLogger` / `JsonlLogger`).

## Changes

- docs(045): add ADR-001 and PLAN-001 for native Tern UI via @oh-my-pi/pi-tui (`.agent/projects/045_tern_native_ui/`)
- chore(tui): upgrade toolchain to bun 1.4.5, migrate 54+ test suites to `bun:test`, pin `@oh-my-pi/pi-tui@19.8.6` and `@oh-my-pi/pi-wire@19.8.6`, drop `@mariozechner/pi-tui` and stale `package-lock.json`, bump Bun to `1.4.5` in `.github/workflows/verify-extensions.yml`
- feat(tui): add pure reactive `MotokoUIStore` (`src/tui/src/ui/store.ts`), OSC 7501 reporter (`tern-status.ts`), PNG/image blob helper (`blobs.ts`), and Tier 1 replay tests (`store.test.ts`); extract `NativeToolResult.payload` streams for AILANG v1.1.0 `ReadFile`/`EditFile`/`WriteFile`/`Search`/`ToolError`
- feat(tui): implement `@oh-my-pi/pi-tui` JSX views (`AppSurface`, `WelcomeCard`, `ReplyBlock`, `ToolCard`, `ScratchpadCard`, `ComposeCard`, `WorkingRow`, `TrayDock`, `WorkTapeOverlay`, `Composer`, `PickerOverlay`) and preserve the `AgentUI` facade (`src/tui/src/ui.ts` -> `src/tui/src/ui/agent-ui.ts`)
- feat(tui): render bundled Motoko header portrait (`320x320` Retina PNG) natively in `WelcomeCard` when running in Tern; align `Composer.tsx` roles (`omp.composer.*`) with `stencil-hq/tern`
- feat(tui): add native Tern `/context` window breakdown overlay (`ContextOverlay.tsx`, `context-breakdown.ts`) using `omp.overlay.report`, `omp.context.*`, and stacked `<meter parts marks>` with auto-compaction threshold mark, hatched Auto-Compact Buffer, interactive category drilldown, and click-to-inspect from the composer context bar
- feat(tui): add native Tern `/git` & `/branch` overlay (`GitOverlay.tsx`, `git-inspect.ts`) with clickable composer branch chip (live staged/modified/untracked/ahead/behind counts), segmented Changes/Commits/Branches tabs, on-demand syntax-highlighted `<diff>` previews (including `.ail`), and modal focus release so overlay keys never leak into the composer
- fix(tui): restore git branch chip in composer bar with compact model pill label, and walk up parent directories / `MOTOKO_REPO` in `fetchAvailableProfiles()` (`profiles.ts`) so profile picking works from subdirectories (including `bun run demo:dst`)
- feat(tui): add AILANG syntax highlighting (`tools/tern/syntaxes/ailang.sublime-syntax`, `tern-syntax.ts`, `bun run tern:install-syntax`, auto-install on Tern launch) aligned with Tern's `SCOPE_TOKENS`, plus `<code lang="ailang">` rendering in `ScratchpadCard` and a companion Tern plugin (`tools/tern/plugin/`)
- feat(tui): add Tier 2 (`describeTree`), Tier 3 (`createTestTerminal`), Tier 4 headless `tern shot` E2E (`bun run test:tern`), seeded UI-DST corpus (32 seeds x 9 invariants + 5 negative controls + JSONL session replay), and live interactive Tern DST demo (`bun run demo:dst`)
- fix(tui): fix sibling-wait resolution in `MotokoUIStore.onWakeReceived` (caught by `inv_no_phantom_running_waits`), ignore `"unknown"` `ailangBuilt` in `session_start`, grant `Rand` cap to `supervisor.ail`, and filter informational `models registry:` stderr lines in `normalizeRuntimeWarning`
- chore(tui): remove `Core v0.2.0` row from `WelcomeCard` and drop the synchronous `src/core/version.ail` startup probe from `src/tui/src/index.ts`
- chore(config): set `.motoko/config/default/config.json` `agent.model` to `openrouter/deepseek/deepseek-v4.1-flash-1214` and add `"deepseek/deepseek-v4.1-flash-1214": 1048576` to `.motoko/model-catalog.json`

110 files changed.

## Governing docs

- `.agent/projects/045_tern_native_ui/ADR-001-tern-native-ui.md`
- `.agent/projects/045_tern_native_ui/PLAN-001-tern-native-ui.md`

## Predicted outcome

- Inside Tern (`TERM_PROGRAM=tern`), `make motoko` opens a native TSP chat surface with the Motoko header portrait, syntax-highlighted AILANG/code/diff cards, scratchpad cells/images, compose subagent cards, docked `omp.composer` bar, floating wait tray, Work Tape overlay, and OSC 7501 tab status — with no `Rand` or `models registry:` startup warnings and no `Core v0.2.0` row.
- Outside Tern (`herdr`, tmux, standard terminals), Motoko renders via `@oh-my-pi/pi-tui`'s synchronized ANSI backend with identical `AgentUI` semantics and zero core/wire changes.
- Default profile launches on `openrouter/deepseek/deepseek-v4.1-flash-1214` and resolves a bounded `1,048,576` token context window from `.motoko/model-catalog.json`, keeping `compaction_ai` and `compaction_structural` active.
- Verified by `bun install --frozen-lockfile`, `bun run build`, `bun test` (Tiers 1-3 + UI-DST), `bun run test:tern` (Tier 4 headless Tern E2E), `make check_core`, `make tui_context_limit`, `make verify_profile_dir_agreement`, and live `tern shot` captures against real `ailang v1.1.0` + `supervisor.ail`.

## Test evidence

Verified on macOS arm64 (`bun 1.4.5`, `ailang v1.1.0`, `tern 0.9.43`) in worktree `../motoko_agent-tern-native-ui`:

- `cd src/tui && bun install --frozen-lockfile` — PASS (94 installs across 100 packages, no changes)
- `cd src/tui && bun run build` — PASS (`tsc --noEmit` + `bun build`, 459 modules, `dist/index.js` 4.30 MB)
- `cd src/tui && bun test` (61 suites, excluding the pre-existing `#2034` `it.failing` witness in `src/runtime-process.cancel.test.ts` which now passes on AILANG v1.1.0) — **557 pass, 0 fail** (2,146 `expect()` calls), including:
  - Tier 1 `store.test.ts`, `tern-status.test.ts`, `tern-syntax.test.ts`, `context-breakdown.test.ts`, `git-inspect.test.ts`, `profiles.test.ts`
  - Tier 2 TSP corpus + Tier 3 ANSI terminal `surface.test.tsx` (including `/context` and `/git` overlays)
  - UI-DST 32-seed fault-injected sweep x 9 invariants + 5 judge negative controls + JSONL replay (`ui-dst.test.ts`)
- `cd src/tui && bun run test:tern` — **13/13 checks PASS** (headless `tern shot` DOM + rendered PNG assertions: native agent pane, `.sf-chat-reader`, `.sf-main`/`.sf-dock`, `.sf-tool`, `.sf-diff`, `.sf-code`, `.sf-agent`, `.sf-image`, `.sf-tray`/`.sf-tray-card`/`.sf-tray-tape`, `.sf-spindle`/`.sf-shimmer`, `.sf-editor`, no `.sf-rows-mark`)
- `make tui_context_limit` — **14/14 PASS**
- `make verify_profile_dir_agreement` — **14/14 layouts PASS**
- `make smoke_no_delegated_storm` — PASS (all 4 profiles `tools.ohmy_pi=false`)
- `make check_core` — PASS (`verify_extensions`: 9 booted, 0 failed; `verify_strict_context_limit`: 6/6 PASS; `check_single_construction`: 580 `.ail` files, 0 breaches; `src/core/` type-check: 61 passed, 0 failed)
- Real runtime default-profile verification (`ailang run --ai-stub src/core/supervisor.ail -- --profile default`): emitted `model: "openrouter/deepseek/deepseek-v4.1-flash-1214"` and `context_limit_resolved` with `context_limit: 1048576` (`arm: "bounded"`, `origin: "catalogue"`).
- Real `tern shot` visual verification against bundled `dist/index.js` + `ailang v1.1.0` `supervisor.ail`: clean startup (no `Rand` or `models registry:` warnings), crisp header portrait, canonical `omp.composer.*` bar, syntax-highlighted file read.
