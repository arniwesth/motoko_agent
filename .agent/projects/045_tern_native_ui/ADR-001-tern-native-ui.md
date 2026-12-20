# ADR-001: Native Tern UI for Motoko via `@oh-my-pi/pi-tui`

- **Status:** Implemented (2026-12-20)
- **Project:** `.agent/projects/045_tern_native_ui/`
- **Scope:** `src/tui/`, `.github/workflows/verify-extensions.yml`, `tools/tern/`
- **Non-scope:** `src/core/*.ail`, DST harness/invariants, `rpc.ail` wire protocol, headless loggers (`PlainLogger` / `JsonlLogger`)

---

## Context

Motoko's interactive terminal frontend ([`src/tui/src/ui.ts`](../../../src/tui/src/ui.ts), originally ~4,567 LOC) was built imperatively on `@mariozechner/pi-tui` (`^0.64.0`) with hand-rolled ANSI diff/code highlighters, a 150ms spinner polling interval, and Kitty/iTerm2 pixel-escape workarounds for scratchpad plots.

Tern (`0.9.43+`, now MIT open source at [`stencil-hq/tern`](https://github.com/stencil-hq/tern)) exposes an official, documented in-band wire protocol — the **Tern Surface Protocol (TSP)** — that lets any PTY program emit semantic UI trees (`tool`, `diff`, `code`, `md`, `agent`, `checklist`, `editor`, `picker`, `image`, `meter`, `status`, `omp.tray`, `omp.tape`) while Tern handles native layout, typography (`font: "sans"`), diff/code highlighting, smooth streaming, animation/timer clocks, scrollback anchoring, and native composer editing (`edit`, `undo`, `send`, `typeahead`).

Rather than building and maintaining a second Tern-only frontend alongside the legacy imperative `ui.ts`, `@oh-my-pi/pi-tui` (MIT, Stencil Labs) is a TSP-first reactive JSX/signal TUI engine that renders **one** declarative tree natively over TSP inside Tern and as synchronized ANSI rows in every other terminal (including `herdr` in Motoko's confined sandbox, Ghostty, iTerm2, and SSH). With Tern itself now MIT-licensed, the entire Motoko + `@oh-my-pi/pi-tui` + Tern UI stack is open source end-to-end.

---

## Decisions

### D1. Replace `@mariozechner/pi-tui` with pinned `@oh-my-pi/pi-tui` (`19.8.6`) + `@oh-my-pi/pi-wire` (`19.8.6`)
- Single reactive component tree renders natively via TSP in Tern and via `@oh-my-pi/pi-tui`'s terminal backend everywhere else.
- Exact version pin in `src/tui/package.json` prevents surprise upstream churn; upgrades are intentional and test-gated.
- Opt-out via `MOTOKO_TERN_UI=0` or `PI_TUI_NATIVE=0` forces the ANSI terminal backend.

### D2. Surface Role & Chat Capabilities: `role: "omp.session"` + public `chatPart` / `composerPart`
- `startHost()` opens with `role: "omp.session"`, `title: "motoko"`, `surfaceTitle: "motoko"`.
- In Tern, `role: "omp.session"` implies `chat: true`, activates Tern's built-in **Reader / Spine / Console** chat skins, enables *Fold work* and *Fold thinking*, and treats the pane as an agent in tabs/inbox/Agents widget.
- Transcript and composer nodes also carry the public `chatPart` and `composerPart` props so Motoko tracks Tern's forward-looking generic agent vocabulary.
- Surface-scoped CSS (`s` verb, `name: "motoko"`) is restricted to Motoko-specific accents (Z3/Lean badges, claimcheck verdicts, welcome mark) using Tern theme variables.

### D3. Keep `dist/index.js` build artifact via `tsc --noEmit` + `bun build --target bun`
- `@oh-my-pi/pi-tui` exports `.ts` source entrypoints and requires `bun >= 1.4.4`.
- `src/tui/tsconfig.json` switches to `module: "ESNext"`, `moduleResolution: "bundler"`, `jsx: "react-jsx"`, `jsxImportSource: "@oh-my-pi/pi-tui"`, `noEmit: true`.
- `bun run build` runs `tsc --noEmit` followed by `bun build src/index.ts --outdir dist --target bun --external @oh-my-pi/pi-natives` (preserving `scripts/run-agent.sh` and `make build` unchanged).
- CI workflows bump Bun from `1.3.14` to `1.4.5`.

### D4. Unify `src/tui` tests on `bun:test`
- Existing `@jest/globals` tests in `src/tui/src/` migrate to `bun:test` so legacy unit tests, pure store replay tests, TSP corpus tests (`@oh-my-pi/pi-tui/testing/corpus`), and in-memory terminal backend tests (`@oh-my-pi/pi-tui/testing/terminal`) all execute under a single native Bun runner (`bun test`).

### D5. Pure Reactive Store + OSC 7501 Program Status (`error` → `state=idle`)
- All UI state transitions live in a pure signal-backed store (`src/tui/src/ui/store.ts`) decoupled from terminal I/O.
- `store.setRunState()` is the single authority driving both `herdr-agent-state.ts` and a new OSC 7501 emitter (`src/tui/src/ui/tern-status.ts`):
  - `idle`, `done`, `error` → `state=idle` (quiet error in transcript; pane closable without confirmation prompt)
  - `thinking`, `tools_wait`, `tools_run`, `resuming` → `state=working` (tab spinner; close confirmation armed)
  - `parked`, `suspended_child`, `suspended` → `state=blocked` (triggers Tern's needs-attention inbox & bring-to-middle)

### D6. Content-addressed image blobs replace Kitty/iTerm2 escape workarounds
- Scratchpad PNG displays register once via `registerBlob(bytes, mime)` (`@oh-my-pi/pi-tui/native/blobs`) and render as `<image blob={id} actions={{ click: "zoom" }} />`.
- Works natively in Tern (GPU texture + zoom viewer) and via Kitty/SIXEL/iTerm2 in other terminals through `@oh-my-pi/pi-tui`'s terminal backend, eliminating manual row-height math and exit purge sequences.

---

## Architecture & Module Map

```text
src/tui/src/
  ui.ts                          # Public AgentUI facade + re-exported pure helpers
  ui/
    contract.ts                  # MotokoUI interface & callback types
    agent-ui.ts                  # Live AgentUI host lifecycle + Tern syntax auto-install
    store.ts                     # Pure reactive signal store (zero terminal I/O)
    store-types.ts               # Transcript, tool, compose, scratchpad, wait models
    tern-status.ts               # OSC 7501 emitter
    tern-syntax.ts               # Cross-platform Tern `<config>/syntaxes/` AILANG installer
    theme.ts                     # @oh-my-pi/pi-tui Theme + scoped Motoko CSS
    blobs.ts                     # Scratchpad & Motoko header portrait -> registerBlob()
    keybindings.ts               # Global Ctrl+C / Esc / Ctrl+O / Ctrl+T routing
    assets/
      motoko-header.ts           # Bundled 320x320 Retina PNG of Motoko's header portrait
    dst/
      rng.ts                     # Deterministic Mulberry32 PRNG
      generator.ts               # Seeded multi-turn fault-injected UI-DST scenarios
      invariants.ts              # 9 UI invariants (OSC parity, tray, spans, TSP tree)
      replay.ts                  # Scenario + recorded Motoko JSONL replay engine
      ui-dst.test.ts             # 32-seed corpus sweep + judge negative controls
    helpers/
      legacy.ts                  # Extracted pure legacy helpers (shared with tests/loggers)
      tool-meta.ts               # Tool verb/target/targetKind/lang classification & diff parser
    views/
      AppSurface.tsx             # createSurface({ main, dock, layer })
      WelcomeCard.tsx            # chatPart="welcome" + native Motoko header portrait
      TranscriptItem.tsx         # Prompt, Reply, Tool, Scratchpad, Compose, Notice, Receipt
      ReplyBlock.tsx             # chatPart="reply" + streaming md + thought sections
      ToolCard.tsx               # <tool> with <diff>, <code>, <ansi>, ReadFile grouping
      ScratchpadCard.tsx         # Multi-cell AILANG/Lean/Python/JS card + <code> + <image> blobs
      ComposeCard.tsx            # <agent> card with attempts + claimcheck verdicts
      WorkingRow.tsx             # chatPart="working" (starburst + elapsed + shimmer + Stop)
      TrayDock.tsx               # omp.tray cards + omp.tray.peek (compose + parked waits)
      WorkTapeOverlay.tsx        # omp.tape modal timeline overlay
      Composer.tsx               # Canonical omp.editor + context hairline meter + responsive bar
      PickerOverlay.tsx          # Native <picker> for /model and /profile
```

---

## Addendum: Tern Open-Source (`stencil-hq/tern`, MIT) Alignment & Upstream Paths

Direct inspection of [`stencil-hq/tern`](https://github.com/stencil-hq/tern) confirmed and sharpened three integration points:

1. **Canonical `omp.composer` bar & context hairline (`app/tern-acpchat/src/view/dock.rs`, `app/tern-surface/src/bar.rs`, `app/tern-surface/styles/omp-composer.css`):**
   - Emitting `<meter role="omp.composer.context" style="bar" ... />` draws Tern's native 1px context usage rim across the top of `omp.editor` (with comet motion while `tone="pending"`).
   - Emitting direct `omp.composer.bar` children in Tern's expected order (`omp.composer.model` pill chip → `omp.composer.mode` profile chip → flexible `<status grow={1} role="omp.composer.extras" transparent={true}>` → `omp.composer.send` `<kbd>` / `omp.composer.stop` `<text>`) lets `bar.rs` place the `.sf-place` checkout chip cleanly in the flexible middle and pin `Send`/`Stop` to the right edge at every width.
2. **AILANG syntax scopes & live reload (`lib/highlight/src/syntax.rs`, `app/tern/src/syntaxes.rs`):**
   - `tools/tern/syntaxes/ailang.sublime-syntax` targets `SCOPE_TOKENS` directly (`comment.line.documentation` → `DocComment`, `variable.annotation` → `Macro` for Z3 contracts/tests, `support.type.primitive` → `Type`, `variable.other.member` → `Property`, `keyword.operator` → `Operator`).
   - Newer Tern builds hot-reload `<config>/syntaxes/` automatically via `tern-syntaxes` watcher and also support `syntaxes = [...]` in plugin manifests; headless `tern shot` / `tern serve` intentionally run without user syntaxes for hermetic screenshots.
3. **Upstream PR opportunities (now feasible under MIT):**
   - Add `tools/tern/syntaxes/ailang.sublime-syntax` directly to `stencil-hq/tern`'s `lib/highlight/src/syntaxes/` (plus `(&["ail", "ailang"], "AILANG")` in `LANG_ALIASES`) so AILANG highlighting works out of the box in every Tern build and headless `tern shot` with zero install.
   - Register a native `motoko` program icon upstream alongside `omp`.

---

## Consequences

- **Positive:** One declarative UI codebase for Tern and all ANSI terminals (including `herdr`); `@mariozechner/pi-tui` removed completely; ~4,500 lines of imperative terminal plumbing replaced by pure signals + declarative JSX; native diffs, AILANG syntax highlighting, Retina header portrait & scratchpad blob images, canonical `omp.composer` hairline/bar, tray/Work Tape, and 4-tier + 32-seed UI-DST deterministic verification.
- **Trade-offs:** Requires `bun >= 1.4.4`; depends on pinned `@oh-my-pi/pi-tui` + `@oh-my-pi/pi-natives` platform packages; inside `herdr` (which does not forward APC), Motoko renders via `@oh-my-pi/pi-tui`'s ANSI backend rather than TSP.
