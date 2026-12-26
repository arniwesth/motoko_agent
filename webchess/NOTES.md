# Web chess — build notes

## Environment facts

- AILANG WASM runtime: /workspaces/motoko_agent/ailang/bin/ailang.wasm (43 MB, gitignored)
  and /workspaces/motoko_agent/ailang/docs/static/wasm/wasm_exec.js.
  Boot order: new Go(); WebAssembly.instantiate(bytes, go.importObject); go.run(instance);
  then POLL until typeof ailangLoadModule === "function" (never a fixed timeout); then
  ailangLoadModule("chess/engine", src); then ailangCall("chess/engine", fn, ...args).
- wasm_exec.js is browser-safe (polyfill guards only, no addEventListener/onmessage/postMessage).
- Chromium for Playwright: /usr/local/bin/chromium; playwright 1.64.1 in
  /workspaces/motoko_agent/node_modules.
- BashExec commands time out after 30 s: run the harness and the smoke test with nohup in the
  background and poll with short commands.

## What is done

- [x] engine_web.ail moved into webchess/ (engine_base.ail deleted).
- [x] Engine API harness webchess/test/engine_api.test.js: 12 passed, 0 failed
      (default engine arg is webchess/engine_web.ail; FEN comparison uses only the first four
      fields because toFen writes the ply count into both move-count fields).
- [x] Game: index.html / style.css / game.js / engine.worker.js / serve.sh (port 8090,
      creates the two symlinks, then python3 -m http.server).
- [x] Worker answers legal/move/status/best requests; search never freezes the page.
- [x] Board: 64 squares always rendered (draw() converts FEN digits into empty cells),
      Unicode pieces, click-to-select with legal targets highlighted, promotion picker
      (queen first), status shows check/checkmate/stalemate and stops the game when over,
      controls: new game, colour, depth 1 or 2, loading state until the engine is ready.
- [x] Playwright smoke test webchess/test/smoke.mjs: SMOKE OK; engine replied in 3.6 s;
      screenshot test/screenshot.png regenerated and checked (board shows the position after
      the engine's reply, last-move highlight on the engine's from/to squares).
- [x] README.md written.

## Bugs fixed along the way (do not reintroduce)

1. draw() used to skip FEN digit runs without creating cells -> only 32 squares existed, so
   every highlight on an empty square silently failed (targets: 0). Now appendCell() always
   creates the cell.
2. draw() wipes innerHTML; last-move marks are re-applied after every redraw, and both
   squares of a move are marked in playHumanMove/engineMove. The smoke test expects exactly
   2 last-move squares (only the engine's move stays highlighted by design).
3. engineMove() sets "Engine played ..." before the status round-trip so the status line is
   never left showing a stale message.
4. smoke.mjs waits ~2 s after "engine ready" (refreshLegal is an async worker round-trip) and
   polls the reply with its own loop instead of waitForFunction (which silently mis-targeted
   during edits).
5. The fool's-mate FEN in the harness compares only the first four fields (see above).

## Measured timings (WASM)

- depth 1: ~4.95 s (Node harness, start position); ~3.5-3.6 s in the browser smoke test.
- depth 2: ~6.1 s (Node harness, mate-in-1); 5.6-10 s in general.
- depth 3: ~114 s — unusable, not offered.

## Engine perft (unchanged, verified earlier)

Start position, Kiwipete, positions 3 and 4, and mate-in-1 all pass. If a result looks wrong,
check the test position with the native engine (ailang run --caps IO) before suspecting the
engine; several hours were lost to FENs that put a pawn on the wrong rank.
