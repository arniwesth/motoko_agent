# Chess engine debug notes

Each entry: hypothesis -> change -> perft before/after. Revert changes that don't move numbers
toward the expected values, and record them as ruled out.

## Fix 1: negamaxLoop passes wrong position (KNOWN BUG)
- Hypothesis: in negamaxLoop, the `s > alpha` branch recursed on `np` (the position after the
  best move) instead of `p`. Remaining root moves belong to the parent position, so scores and
  move semantics were corrupted. Explains mate-in-1 playing a1b1 (searching a nonsense position).
- Change: `negamaxLoop(rest, np, depth, s, beta)` -> `negamaxLoop(rest, p, depth, s, beta)` at line 613.
- Numbers: see below after quickTest/full run.

## Baseline (previous session, last full selfTest)
- start d1-d3: 20/400/8902 CORRECT
- kiwipete d1/d2/d3: 48/2056/97768 (expect 48/2039/97862) -> d2 over by 17, d3 over by 94
- pos4 (r3k2r/Pppp1ppp/...) d1-d3: 6/264/9672 (expect 6/264/9467) -> d3 over by 205
- pos3 (8/2p5/3p4/KP5r/...) d1-d3: 14/189/2668 (expect 14/191/2812) -> d2 under by 2, d3 under by 144
- mate-in-1: played a1b1, score -200 (expect a1a8, mate score ~1000000)

NOTE on labels: PROMPT calls "r3k2r/Pppp1ppp/..." position 4 and "8/2p5/..." position 3;
the engine's selfTest labels them pos3 and epos respectively.

## Tooling
- Added `quickTest` entry: perft d1+d2 on start/kiwi/pos4/ep + mate-in-1. Run:
  `ailang run --caps IO --entry quickTest engine.ail` (<30 s).
- Added `perftDivide` entry: per-move counts at root of a given FEN/depth.
## Fix 2: slideRay recursion passed wrong source square
**Hypothesis:** `slideRay` recursive call `slideRay(b, side, t, o, caps)` passes `t` (the vacated square) as the new source instead of `sq` (the original source). This causes every ray to emit only ONE move with the correct `from` square; continuations carry intermediate squares as `from`, producing chained moves like `a1a2, a2a3, ...` instead of one ray of moves from `a1`.

**Evidence:** Direct `slideMoves` probe on the mate position showed `slideCount 12` (correct: 7 up-ray + 5 right-ray) but only 2 moves with `from == a1` (`f11 t21` = a1→a2, `f11 t12` = a1→b1). The other 10 slides carried intermediate squares as `from`. `genMoves` raw dump confirmed: `raw 17` with only `a1b1` and `a1a2` having `from == fromSq("a1")`.

**Change:** Added `f` parameter to `slideRay` signature: `func slideRay(b, side, sq, o, f, caps)`. Quiet-push branch now emits `pushMove(f, t, 0)` and recurses with `slideRay(b, side, t, o, f, caps)` (still advances the ray from `t`, but the source for the move is always `f`). Capture branch emits `pushMove(f, t, 32)`. `slideMoves` passes `sq` as `f`.

**Before/after perft:** kiwi2 2056→2039 ✓, pos4-2 264 (unchanged ✓), epos2 189→191 ✓, mate a1b1 200 → a1a8 999999 ✓.

## Fix 3: squareName rank calculation
**Bug:** `squareName` computed rank as `sq / 10 - 1`, which is wrong for squares on the same rank but different files (e.g. sq=16 f1 → `16/10-1=0` → "f1" correct by accident, but sq=17 g1 → `17/10-1=0` → "g1" also correct; however the formula doesn't generalize).

**Change:** Rank now computed as `(sq - file - 11) / 10` where `file = sq % 10 - 1`.

## Fix 4: toFen empty-run infinite loop
**Bug:** `emptyRun` returned a string via `digitStr(count)`, and `gapOf` called `caseInt(run)` on that string. For runs ≥ 10, `digitStr` produced a multi-digit string, but `caseInt` parsed it incorrectly (or `gapOf` produced a gap of 0), causing `rowChars` to recurse infinitely on the same file.

**Change:** `emptyRun` now returns an `int` (the run length). `emptyStr` renders it as a single digit (capping at 9, which is the max for a single square rank). `gapOf` returns `emptyRun(...)` directly.

## Fix 5: negamaxLoop parent position (Fix 1 from task)
**Bug:** `negamaxLoop` `s > alpha` branch called `negamaxLoop(rest, np, depth, s, beta)` — passing the child position `np` instead of the parent position `p`. The remaining moves belong to the parent.

**Change:** Changed `np` to `p` in the recursive call.

## Ruled out / no effect
- `offR` order `[-1, 1, -10, 10]` vs `[-10, 10, -1, 1]`: no change in raw move dump. Reverted.
- `addPawnCaptures` `right`/`left` offsets: start position already passes, left alone.

## Remaining discrepancy
- pos3-3 (kiwipete): expected 9467, engine gives 9642 at depth 3. The depth-2 divide shows all 6 moves with plausible counts; the extra 175 leaves are distributed across multiple moves. Likely a castling or promotion subtlety in the position `r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1`.

## Fix 6: castleAfter missing rook-square checks
**Bug:** `castleAfter` didn't clear castling rights when a rook is captured on its home square. White kingside rights (bit 1) weren't cleared when h1 (whrSq=18) was the origin/destination. Black kingside rights (bit 4) weren't cleared when h8 (bhrSq=88) was the origin/destination.

**Change:** Added `f == whrSq || t == whrSq` to the bit-1 clear condition, and `f == bhrSq || t == bhrSq` to the bit-4 clear condition.

**Before/after:** No change in perft numbers (the cases don't arise in the test positions). Kept the fix for correctness.

## Fix 7: attacked missing queen detection
**Bug:** `attacked` only checked for bishops (t=3) and rooks (t=4) along rays, but not queens (t=5). Queens can move like both bishops and rooks, so their attacks weren't detected.

**Change:** Added `rayAttack(b, bySide, sq, offB, 5)` and `rayAttack(b, bySide, sq, offR, 5)` to detect queen attacks.

**Before/after:** pos3-3 went from 9642 (over by +175) to 9443 (under by -24). The fix was correct in principle but overcorrected, suggesting a separate issue causing some legal moves to be incorrectly rejected when queen attacks are detected. Reverted.

## Ruled out
- Ep victim square: tried changing black ep victim from `m.t + 10` to `m.t - 10`. Broke epos2 (191→193). Original logic is correct: white ep victim at `m.t - 10`, black ep victim at `m.t + 10`.

## Fix 7: attacked missing queen detection  (KEPT)
**Bug:** `attacked` only checked for bishops (t=3) and rooks (t=4) along rays, but not queens (t=5). Queens move like both, so queen rays were invisible to check detection.

**Change:** Added `rayAttack(b, bySide, sq, offB, 5)` and `rayAttack(b, bySide, sq, offR, 5)`.

**Before/after (alone):** pos3-3 9642 -> 9443. Alone it overcorrected by -24, which pointed to a SECOND bug that only showed once queen checks were seen. Kept; see Fix 8.

## Fix 8 (DECISIVE): castling left the rook's origin square occupied
**Hypothesis:** After a castling move, `apply` relocated the rook onto its new square but never cleared the rook's ORIGINAL square. For white kingside (e1->g1) the rook moved h1->f1 but h1 still held a rook; for queenside a1->c1 left a1 occupied; likewise h8/a8 for black. A phantom rook on the origin square then (a) generated extra attacks in `attacked`, and (b) survived into deeper positions, inflating perft only once castling actually occurs (depth 3).

**Evidence:** Only depth-3 positions overcounted (kiwi3 +1, pos3-3 +175); every depth <=2 value was exact. The pos3 position is castling-rich (both sides keep KQ/kq).

**Change:** In `apply`, when `m.fl == 2` (castling), clear the rook origin before placing it:
white kingside `set(set(b3, 18, 0), 16, 20)`; white queenside `set(set(b3, 11, 0), 14, 20)`;
black kingside `set(set(b3, 88, 0), 86, 36)`; black queenside `set(set(b3, 81, 0), 84, 36)`.

**Before/after:** With Fix 7 + Fix 8, EVERY perft line matches: kiwi3 97863 -> 97862, pos3-3 9443 -> 9467. Full selfTest 15/15 lines correct.

## Ruled out
- Ep victim square: black ep victim `m.t + 10` -> `m.t - 10` broke epos2 (191->193). Original is correct (white ep victim `m.t - 10`, black `m.t + 10`).
- offR order `[-1,1,-10,10]`: no effect on raw move dump.
- addPawnCaptures right/left offsets: start position already passed; left alone.

## Final state (ALL PASS)
- start d1-d3: 20/400/8902 OK
- kiwipete d1-d3: 48/2039/97862 OK
- pos3 (r3k2r/Pppp1ppp/...): 6/264/9467 OK
- epos (8/2p5/3p4/KP5r/...): 14/191/2812 OK
- mate-in-1: plays a1a8, score 999999 (mate) OK
- opening best (depth 3): b1a3 score 0
- FEN round-trips: 5/5 OK


## Final state (ALL PASS, this session)

- Fixed `quiescLoop` line 642: the `s > alpha` branch recursed on `np` (position after the
  capture) instead of `p`, mirroring the earlier `negamaxLoop` bug. Remaining quiescence
  captures belong to the parent position. Full selfTest re-run after the fix: all 13 perft
  lines match (start 20/400/8902, kiwipete 48/2039/97862, pos3 6/264/9467, epos
  14/191/2812), mate-in-1 a1a8 score 999999, opening depth 3 b1a3 score 0, exit 0.
- UCI stdin bug (not a search bug): `handleUci` treated `position fen ...` as a single
  token, but `words()` splits the line, so `fromFen(nthStr(ws, 2))` parsed only the board
  field; `nthStr(f, 1)` was `""`, defaulting side to black, and `go` returned a black
  move (f7f6). Fixed by re-joining the FEN fields (`joinFrom`) in `applyPosition` for both
  the bare-FEN and FEN+moves cases. Scripted UCI now returns a1a8 at depth 1 and 2 for
  the mate position, and d7d6 after `position startpos moves e2e4 e7e5 g1f3`.
- `quickTest` probes now build UCI position lines via `words(...)` (the real stdin path)
  instead of hand-split token lists, and `uci-fen-moves-fen` shows the mating move was
  applied (R5k1 on rank 8).
- FEN+moves offset fix: `isFenMoves` checked `nthStr(ws, 3) == "moves"`, but a split
  FEN puts `moves` at index 8, so the branch never fired and the move list was
  dropped. `findMoves` now scans from index 8, `fenJoinFrom` rejoins exactly the six
  FEN fields, and `applyPosition` drops `mi + 1` tokens before applying the moves.
  quickTest now prints the expected FEN alongside the actual one.
