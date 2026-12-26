// Main thread: game state = FEN string + move list. Draws the board from the FEN.
(function () {
  'use strict';

  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const GLYPHS = {
    K: '\u2654', Q: '\u2655', R: '\u2656', B: '\u2657', N: '\u2658', P: '\u2659',
    k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F'
  };

  let worker = null;
  let ready = false;
  let thinking = false;
  let gameOver = false;
  let fen = START_FEN;
  let moves = [];
  let playerColor = 'w';       // human plays white by default
  let depth = 1;
  let selected = null;         // square name like "e2" of selected piece
  let legalCache = [];          // legal UCI moves for current position
  let pendingPromo = null;     // {from,to} awaiting promotion choice

  const $ = (id) => document.getElementById(id);

  // ---- worker plumbing with request/response callbacks -------------------
  let onLegalMoves = null, onNewFen = null, onStatus = null, onBestMove = null;

  function send(msg) { worker.postMessage(msg); }

  function initWorker() {
    worker = new Worker('engine.worker.js');
    worker.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === 'log') { setStatus(m.message); return; }
      if (m.type === 'error') { setStatus('Error: ' + m.message); return; }
      if (m.type === 'ready') {
        ready = true;
        refreshLegal(null);
        setStatus('Engine ready. Your move.');
        setBusy(false);
        return;
      }
      if (m.type === 'legalMoves' && onLegalMoves) { const f = onLegalMoves; onLegalMoves = null; legalCache = m.moves; f(m.moves); return; }
      if (m.type === 'newFen' && onNewFen) { const f = onNewFen; onNewFen = null; f(m.fen); return; }
      if (m.type === 'status' && onStatus) { const f = onStatus; onStatus = null; f(m.status); return; }
      if (m.type === 'bestMove' && onBestMove) { const f = onBestMove; onBestMove = null; f(m.uci); return; }
    };
  }

  function setStatus(text) { $('status').textContent = text; }
  function setBusy(busy) {
    document.body.classList.toggle('busy', busy);
    $('thinking').style.display = busy ? 'inline' : 'none';
  }

  // ---- board drawing ------------------------------------------------------
  function parseBoard(f) { return f.split(' ')[0]; }
  function sideToMove(f) { return f.split(' ')[1]; }

  function squareFromRC(r, c) {
    return String.fromCharCode(97 + c) + String(8 - r);
  }

  function draw() {
    const boardEl = $('board');
    boardEl.innerHTML = '';
    const placement = parseBoard(fen);
    const rows = placement.split('/');
    for (let r = 0; r < 8; r++) {
      const rank = rows[r] || '';
      let c = 0;
      let i = 0;
      while (i < rank.length && c < 8) {
        const ch = rank[i];
        if (ch >= '1' && ch <= '8') {
          const skip = ch.charCodeAt(0) - 48;
          for (let k = 0; k < skip && c < 8; k++) {
            appendCell(boardEl, r, c, null);
            c++;
          }
          i++;
          continue;
        }
        appendCell(boardEl, r, c, ch);
        c++;
        i++;
      }
      // fill any trailing squares (defensive; valid FENs reach c === 8)
      while (c < 8) { appendCell(boardEl, r, c, null); c++; }
    }
    // last-move and selection highlights (always clear stale marks first,
    // so marks survive even if draw() is not the only path that changes fen)
    for (const el of boardEl.querySelectorAll('.lastmove')) el.classList.remove('lastmove');
    for (const el of boardEl.querySelectorAll('.selected')) el.classList.remove('selected');
    if (selected) mark(selected, 'selected');
    if (moves.length) {
      const last = moves[moves.length - 1];
      mark(last.slice(0, 2), 'lastmove');
      mark(last.slice(2, 4), 'lastmove');
    }
    $('movelist').textContent = moves.length ? moves.join(' ') : '(none)';
  }

  function appendCell(boardEl, r, c, ch) {
    const cell = document.createElement('div');
    cell.className = 'sq ' + ((r + c) % 2 === 0 ? 'light' : 'dark');
    cell.dataset.square = squareFromRC(r, c);
    if (ch) {
      cell.textContent = GLYPHS[ch] || '';
      cell.classList.add(ch === ch.toUpperCase() ? 'white-piece' : 'black-piece');
    }
    boardEl.appendChild(cell);
  }

  function mark(sq, cls) {
    const cell = boardEl().querySelector('[data-square="' + sq + '"]');
    if (cell) cell.classList.add(cls);
  }
  function boardEl() { return $('board'); }

  function clearTargets() {
    boardEl().querySelectorAll('.target, .capture-target').forEach(el => {
      el.classList.remove('target', 'capture-target');
    });
  }

  function showTargets(from) {
    clearTargets();
    for (const m of legalCache) {
      if (m.slice(0, 2) !== from) continue;
      const to = m.slice(2, 4);
      const cell = boardEl().querySelector('[data-square="' + to + '"]');
      if (!cell) continue;
      cell.classList.add(m.length > 4 || cell.textContent !== '' ? 'capture-target' : 'target');
    }
  }

  // ---- game flow ----------------------------------------------------------
  function newGame() {
    if (!ready) return;
    fen = START_FEN;
    moves = [];
    selected = null;
    legalCache = [];
    pendingPromo = null;
    gameOver = false;
    thinking = false;
    hidePromo();
    setBusy(false);
    setStatus('New game. ' + (playerColor === 'w' ? 'You play white.' : 'You play black.'));
    draw();
    refreshLegal(() => { if (playerColor === 'b') engineMove(); });
  }

  function onBoardClick(ev) {
    if (!ready || thinking || gameOver || pendingPromo) return;
    const sq = ev.target.closest('[data-square]');
    if (!sq) return;
    const name = sq.dataset.square;
    const side = sideToMove(fen);
    if (side !== playerColor) return; // not the human's turn

    if (selected) {
      const uci = legalCache.find(m => m.slice(0, 2) === selected && m.slice(2, 4) === name);
      if (uci) {
        // promotion?
        if (uci.length === 5 && 'qrbn'.includes(uci[4])) {
          pendingPromo = { from: selected, to: name };
          showPromo();
          return;
        }
        playHumanMove(uci);
        return;
      }
    }
    // select a piece of ours that has legal moves
    if (sq.textContent && sq.classList.contains(playerColor === 'w' ? 'white-piece' : 'black-piece')) {
      const hasMoves = legalCache.some(m => m.slice(0, 2) === name);
      selected = hasMoves ? name : null;
      draw();
      if (selected) showTargets(selected);
    } else {
      selected = null;
      draw();
    }
  }

  function playHumanMove(uci) {
    selected = null;
    clearTargets();
    setBusy(true);
    send({ type: 'move', fen, uci });
    onNewFen = (newFen) => {
      if (newFen === 'illegal') { setBusy(false); setStatus('Illegal move, try again.'); return; }
      fen = newFen;
      moves.push(uci);
      draw();
      mark(uci.slice(0, 2), 'lastmove');
      mark(uci.slice(2, 4), 'lastmove'); // destination may be occupied: re-mark after any redraw
      refreshLegal(checkStatusThenEngine);
    };
  }

  function refreshLegal(done) {
    send({ type: 'legal', fen });
    onLegalMoves = (moves_) => { legalCache = moves_; if (done) done(); };
  }

  function checkStatusThenEngine() {
    send({ type: 'status', fen });
    onStatus = (status) => {
      if (status === 'checkmate') {
        gameOver = true; setBusy(false);
        setStatus('Checkmate. ' + (moves[moves.length - 1] && sideToMove(fen) === playerColor ? 'You lost.' : 'You win.') + ' Game over.');
      } else if (status === 'stalemate') {
        gameOver = true; setBusy(false); setStatus('Stalemate. Game over.');
      } else {
        if (status === 'check') setStatus('Check! Engine is thinking…');
        engineMove();
      }
    };
  }

  function engineMove() {
    thinking = true;
    setBusy(true);
    if (sideToMove(fen) !== playerColor) setStatus('Engine is thinking…');
    const t0 = performance.now();
    send({ type: 'best', fen, depth });
    onBestMove = (uci) => {
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      thinking = false;
      if (!uci || uci === 'none') { setBusy(false); setStatus('Engine has no move.'); return; }
      send({ type: 'move', fen, uci });
      onNewFen = (newFen) => {
        setBusy(false);
        if (newFen === 'illegal') { setStatus('Engine produced an illegal move: ' + uci); return; }
        fen = newFen;
        moves.push(uci);
        draw();
        mark(uci.slice(0, 2), 'lastmove');
        mark(uci.slice(2, 4), 'lastmove');
        setStatus('Engine played ' + uci + ' (' + secs + 's). Your move.');
        refreshLegal(() => send({ type: 'status', fen }));
        onStatus = (status) => {
          if (status === 'checkmate') {
            gameOver = true;
            setStatus('Checkmate. ' + (sideToMove(fen) === playerColor ? 'You lost.' : 'You win.') + ' Game over.');
          } else if (status === 'stalemate') {
            gameOver = true; setStatus('Stalemate. Game over.');
          } else {
            setStatus('Engine played ' + uci + ' (' + secs + 's). ' + (status === 'check' ? 'Check! ' : '') + 'Your move.');
          }
        };
      };
    };
  }

  // ---- promotion picker ----------------------------------------------------
  function showPromo() {
    const el = $('promo');
    el.style.display = 'block';
    el.querySelectorAll('button').forEach(b => {
      b.onclick = () => {
        const uci = pendingPromo.from + pendingPromo.to + b.dataset.piece;
        pendingPromo = null;
        hidePromo();
        playHumanMove(uci);
      };
    });
  }
  function hidePromo() { $('promo').style.display = 'none'; }

  // ---- wiring ---------------------------------------------------------------
  function init() {
    if (location.protocol === 'file:') {
      setStatus('This page was opened as a local file. Chrome blocks Workers from '
        + 'file:// pages, and the engine cannot be fetched. Serve the folder over HTTP '
        + 'instead: run ./serve.sh and open the served page in your browser.');
      return;
    }
    $('board').addEventListener('click', onBoardClick);
    $('newgame').addEventListener('click', newGame);
    $('color').addEventListener('change', (ev) => {
      playerColor = ev.target.value;
      newGame();
    });
    $('depth').addEventListener('change', (ev) => { depth = parseInt(ev.target.value, 10); });
    initWorker();
    setBusy(true);
    setStatus('Loading engine (43 MB WASM)…');
    draw();
  }

  document.addEventListener('DOMContentLoaded', init);
})();