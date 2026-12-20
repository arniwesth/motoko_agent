# PLAN-001: Implementing Motoko's Native Tern UI (`@oh-my-pi/pi-tui`)

Implements [ADR-001](ADR-001-tern-native-ui.md).

## Phases & Exit Gates

### Phase 1 — Toolchain, Test Runner & Pure Helpers Extraction
- Bump Bun in `.github/workflows/verify-extensions.yml` (`1.3.14` → `1.4.5`).
- Migrate `src/tui` tests from `@jest/globals` to `bun:test`; update `src/tui/package.json` (`"test": "bun test"`, pin `@oh-my-pi/pi-tui@19.8.6` and `@oh-my-pi/pi-wire@19.8.6`, drop `@mariozechner/pi-tui` once Phase 3 lands or install side-by-side during Phase 1–2 so every phase builds green!).
- Update `src/tui/tsconfig.json` for Bun bundler resolution + `@oh-my-pi/pi-tui` JSX runtime, with `bun run build` producing `dist/index.js` via `tsc --noEmit && bun build`.
- Extract pure helpers (`ui/helpers/*`) and `MotokoUI` contract (`ui/contract.ts`), removing `@mariozechner/pi-tui` types from `commands.ts`.
- **Gate:** `cd src/tui && bun test && bun run build` passes 100%.

### Phase 2 — Pure Reactive Store + OSC 7501 + Tier 1 Tests
- Implement `src/tui/src/ui/store.ts`, `store-types.ts`, `tern-status.ts`, `blobs.ts`, `theme.ts`, `keybindings.ts`.
- Cover every `AgentEvent`, all 10 `RunState`s, `plainInputRoute`, streaming + dual reasoning (`reasoning_delta` + `<thinking>`), planned→native tool reconciliation, `ReadFile` grouping, scratchpad cells, compose attempts + claimcheck verdicts, parked waits (`DelegateWait` / `TimerWait` / `OperatorWait`), `suspendedChild`, `--resume`, and Herdr + OSC 7501 parity.
- **Gate:** Tier 1 store replay tests pass under `bun test`.

### Phase 3 — Core Surface (`main`, `dock`, `layer`) + `index.ts` Wiring + Tiers 2–3 Tests
- Implement `AppSurface.tsx`, `WelcomeCard.tsx`, `TranscriptItem.tsx`, `ReplyBlock.tsx`, `ToolCard.tsx`, `WorkingRow.tsx`, `Composer.tsx`, `PickerOverlay.tsx`.
- Replace legacy imperative `AgentUI` in `src/tui/src/ui.ts` with the `@oh-my-pi/pi-tui`-backed `AgentUI` facade preserving exact `index.ts` and `commands.ts` contracts; drop `@mariozechner/pi-tui` from `package.json`.
- **Gate:** All existing tests + Tier 2 TSP corpus tests (`describeTree`) + Tier 3 in-memory terminal backend tests (`createTestTerminal`) + `bun run build` pass.

### Phase 4 — Rich Motoko Cards (`ScratchpadCard`, `ComposeCard`, `TrayDock`, `WorkTapeOverlay`) + Tier 4 Headless Tern E2E
- Implement blob-backed `ScratchpadCard.tsx`, `ComposeCard.tsx`, `TrayDock.tsx` (`omp.tray` / `omp.tray.peek`), and `WorkTapeOverlay.tsx` (`omp.tape`).
- Add Tier 2/3 tests for scratchpad/compose/tray/tape + Tier 4 headless `tern` smoke test verifying native DOM rendering and zero TSP `error` events.
- **Gate:** Full `bun test`, `bun run build`, and headless `tern` smoke test pass.

### Phase 5 — Companion Tern Extras
- Add `tools/tern/syntaxes/ailang.sublime-syntax` (derived from `.vscode/extensions/ailang/syntaxes/ailang.tmLanguage.json` and `AILANG_RESERVED_KEYWORDS`).
- Add minimal Tern Luau plugin in `tools/tern/plugin/` (Motoko tab icon + Command Palette launcher) and install instructions.
- **Gate:** Syntax YAML validates and plugin manifest/Luau checks clean.
