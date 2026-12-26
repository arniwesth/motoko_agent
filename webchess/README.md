# Web Chess

A browser chess game: you play against the AILANG chess engine, which runs in the browser
through the AILANG WASM interpreter (a Go/WASM build of the AILANG runtime). Plain HTML,
CSS and JavaScript — no framework, no build step.

## Layout

- `index.html`, `style.css`, `game.js` — the game. The main thread keeps the position as a
  FEN string plus a move list, draws the board from the FEN with Unicode pieces, and handles
  clicks.
- `engine.worker.js` — the engine side, in a Web Worker: it boots the WASM runtime, loads
  the engine source, and answers postMessage requests (legal, move, status, best).
  A search never freezes the page.
- `engine_web.ail` — the engine source (chess/engine.ail rewritten for the WASM loader;
  exports legalMovesString, applyMoveString, statusString, bestMoveString).
- `ailang.wasm`, `wasm_exec.js` — gitignored symlinks to the AILANG WASM runtime and its
  loader. serve.sh creates them if missing.
- `test/engine_api.test.js` — Node harness for the engine API over the WASM runtime.
- `test/smoke.mjs` — Playwright smoke test: loads the page, plays e2e4 by clicking, waits
  for the engine reply, saves test/screenshot.png.
- `serve.sh` — static server (symlinks the runtime files, then python3 -m http.server).

## Run the game

    ./serve.sh          # port 8090
    ./serve.sh 9000     # or another port

Then open the served page in a browser. **Do not open `index.html` directly with the file:// protocol**: Chrome blocks Workers (and fetches) from file:// pages, which fails with `SecurityError: ... origin 'null'`. The game must be served over HTTP. Wait for the loading state to finish: the 43 MB WASM
file has to download and boot (a few seconds). The status line then reads "engine ready".

Controls:

- **New game** — resets the board.
- **Colour** — play as White (you move first) or Black (the engine opens).
- **Depth** — search depth for the engine, 1 or 2. Depth 3 is not offered: it takes minutes
  in WASM.
- Click one of your pieces to see its legal targets highlighted; click a target to move.
  Pawn promotion shows a four-button picker, queen first.
- The status line shows check, checkmate and stalemate; the game stops when it is over.

### Measured engine reply times in the browser (WASM)

| depth | reply time |
|-------|------------|
| 1     | ~3.5-5 s   |
| 2     | ~5.6-10 s  |
| 3     | ~114 s — unusable, not offered |

## Run the tests

Engine API harness. Run it from the repository root (the worktree), with an `ailang`
symlink to the AILANG checkout present (`ln -s <motoko_agent>/ailang ailang`); the engine
source defaults to webchess/engine_web.ail:

    node webchess/test/engine_api.test.js

It boots the WASM runtime in Node and checks the four exports plus the perft positions
(start, Kiwipete, positions 3 and 4, mate-in-1). Expect `RESULT: 12 passed, 0 failed`.

Playwright smoke test (run from webchess/ — it spawns its own static server on port 8123):

    cd webchess
    node test/smoke.mjs

It starts the server, loads the page, waits for the engine to report ready, plays e2e4 by
clicking, waits for the engine's reply (30 s budget), checks the move list and status, and
saves test/screenshot.png. Expect `SMOKE OK`.
