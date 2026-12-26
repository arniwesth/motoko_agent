// Engine worker: boots the AILANG WASM interpreter and loads the chess engine.
// Messages in:  {type:"load"} (implicit on start), {type:"legal",fen},
//               {type:"move",fen,uci}, {type:"status",fen}, {type:"best",fen,depth}
// Messages out: {type:"ready"} | {type:"error",message}
//               {type:"legalMoves",moves} | {type:"newFen",fen}
//               {type:"status",status} | {type:"bestMove",uci}
importScripts('wasm_exec.js');

postMessage({ type: 'log', message: 'fetching ailang.wasm...' });

async function boot() {
  try {
    const resp = await fetch('ailang.wasm');
    if (!resp.ok) throw new Error('fetch ailang.wasm failed: HTTP ' + resp.status);
    const bytes = await resp.arrayBuffer();
    postMessage({ type: 'log', message: 'instantiate WASM...' });
    const go = new Go();
    const { instance } = await WebAssembly.instantiate(bytes, go.importObject);
    go.run(instance);
    // Poll for the loader to appear; no fixed timeout.
    while (typeof globalThis.ailangLoadModule !== 'function') {
      await new Promise(r => setTimeout(r, 100));
    }
    postMessage({ type: 'log', message: 'loading engine source...' });
    const src = await (await fetch('engine_web.ail')).text();
    const r = ailangLoadModule('chess/engine', src);
    if (!r.success) throw new Error('engine load failed: ' + JSON.stringify(r.error).slice(0, 400));
    postMessage({ type: 'ready' });
  } catch (e) {
    postMessage({ type: 'error', message: String((e && e.message) || e) });
  }
}

function call(fn, ...args) {
  const res = ailangCall('chess/engine', fn, ...args);
  if (!res || res.success === false) throw new Error((res && res.display) || 'call failed');
  return res.result;
}

self.onmessage = (ev) => {
  const msg = ev.data || {};
  try {
    switch (msg.type) {
      case 'legal':
        const mv = call('legalMovesString', msg.fen); postMessage({ type: 'legalMoves', moves: mv });;
        break;
      case 'move':
        postMessage({ type: 'newFen', fen: call('applyMoveString', msg.fen, msg.uci) });
        break;
      case 'status':
        postMessage({ type: 'status', status: call('statusString', msg.fen) });
        break;
      case 'best':
        postMessage({ type: 'bestMove', uci: call('bestMoveString', msg.fen, msg.depth) });
        break;
      default:
        break;
    }
  } catch (e) {
    postMessage({ type: 'error', message: String((e && e.message) || e) });
  }
};

boot();