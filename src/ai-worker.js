/* Gomoku-Lite 本地推理 Web Worker */
importScripts('engine.js', 'features.js', 'model.js', 'model-data.js', 'ai.js');

let model = null;
let initError = null;
try {
  model = GomokuModelModule.GomokuModel.createDefault();
} catch (err) {
  initError = String(err && err.message ? err.message : err);
}

self.postMessage({ type: 'ready', ok: Boolean(model), error: initError });

self.onmessage = function (ev) {
  const msg = ev.data || {};
  if (msg.type === 'init') {
    self.postMessage({ type: 'ready', ok: Boolean(model), error: initError });
    return;
  }
  if (msg.type !== 'choose') return;
  try {
    const board = new Uint8Array(msg.board);
    const result = GomokuAI.chooseMove(board, msg.player, model, {
      difficulty: msg.difficulty || 'standard',
      lastMove: Number.isInteger(msg.lastMove) ? msg.lastMove : -1
    });
    self.postMessage({ type: 'result', id: msg.id, ok: true, result });
  } catch (err) {
    self.postMessage({ type: 'result', id: msg.id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
