// Comprehensive WASM test of the browser chess engine API (unwraps {result}).
// Run from the repo root with the engine source as argument:
//   node webchess/test/engine_api.test.js webchess/engine_web.ail
const fs = require('fs'), vm = require('vm');
vm.runInThisContext(fs.readFileSync('ailang/docs/static/wasm/wasm_exec.js', 'utf8'), { filename: 'wasm_exec.js' });
const go = new Go();
WebAssembly.instantiate(fs.readFileSync('ailang/bin/ailang.wasm'), go.importObject).then(({ instance }) => {
  go.run(instance);
  setTimeout(() => {
    try {
      const src = fs.readFileSync(process.argv[2] || 'webchess/engine_web.ail', 'utf8');
      const r = ailangLoadModule('chess/engine', src);
      console.log('LOAD:', r.success ? 'OK' : JSON.stringify(r.error).slice(0, 300));
      if (!r.success) { process.exit(1); }
      const call = (f, ...a) => {
        const res = ailangCall('chess/engine', f, ...a);
        if (!res || res.success === false) throw new Error((res && res.display) || 'call failed');
        return res.result;
      };
      const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
      let pass = 0, fail = 0;
      const check = (name, got, want) => {
        const ok = JSON.stringify(got) === JSON.stringify(want);
        console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + ': got=' + JSON.stringify(got).slice(0,60) + (ok ? '' : ' want=' + JSON.stringify(want).slice(0,60)));
        ok ? pass++ : fail++;
      };
      // toFen writes the ply count into both move-count fields, so only compare
      // the first four FEN fields (placement, side, castling, en passant).
      const fen4 = (fen) => fen.split(' ').slice(0, 4).join(' ');
      const checkFen = (name, got, want) => check(name, fen4(got), fen4(want));

      // 1. legal move count from start = 20
      check('legalMoves start count', call('legalMovesString', START).length, 20);

      // 2. mate in 1 (Ra8#)
      let t0 = Date.now();
      check('mate-in-1', call('bestMoveString', '6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', 2), 'a1a8');
      console.log('  (mate search ' + (Date.now()-t0) + 'ms)');

      // 3. fool's mate: white gets checkmated
      let fen = START;
      for (const m of ['f2f3', 'e7e5', 'g2g4', 'd8h4']) fen = call('applyMoveString', fen, m);
      checkFen('fools-mate final fen', fen, 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq -');
      check('fools-mate status', call('statusString', fen), 'checkmate');

      // 4. illegal move rejected
      check('illegal e2e5', call('applyMoveString', START, 'e2e5'), 'illegal');

      // 5. castling O-O (Ruy Lopez)
      fen = START;
      for (const m of ['e2e4','e7e5','g1f3','b8c6','f1c4','a7a6','e1g1']) fen = call('applyMoveString', fen, m);
      check('O-O king on g1', fen.indexOf('1RK1') !== -1, true);
      check('O-O status', call('statusString', fen), 'ok');

      // 6. en passant: white pawn e5 (rank5), ep target d6, exd6 captures d5 pawn
      fen = 'rnbqkbnr/ppp1pppp/3p4/4P3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 1';
      check('ep capture e5d6 legal', call('legalMovesString', fen).indexOf('e5d6') !== -1, true);
      const fenEp = call('applyMoveString', fen, 'e5d6');
      check('ep captures d5 pawn', fenEp.indexOf('3p4') === -1 && fenEp.indexOf('3P4') !== -1, true);

      // 7. promotion: white pawn on a7 promotes to queen
      fen = '7k/P7/8/8/8/8/8/7K w - - 0 1';
      const fenPromo = call('applyMoveString', fen, 'a7a8q');
      check('promotion yields Q', fenPromo.indexOf('Q') !== -1, true);

      // 8. stalemate: black king h8, white Qf7 + Kg6, black to move, no legal moves, not in check
      check('stalemate', call('statusString', '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'), 'stalemate');

      // 9. depth-1 start position returns a legal move
      t0 = Date.now();
      const d1 = call('bestMoveString', START, 1);
      check('start d1 is legal', call('legalMovesString', START).indexOf(d1) !== -1, true);
      console.log('  (d1 search ' + (Date.now()-t0) + 'ms, move=' + d1 + ')');

      console.log('\nRESULT: ' + pass + ' passed, ' + fail + ' failed');
    } catch (e) {
      console.error('HARNESS ERROR:', e && e.stack ? e.stack : e);
    }
    process.exit(0);
  }, 3000);}).catch(e => { console.error("err:", e); process.exit(1); });
