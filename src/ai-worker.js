'use strict';

importScripts('./engine.js', './features.js', './model.js', './model-data.js', './ai.js');

let cachedModel = null;
let modelLoadAttempted = false;

function getModel() {
  if (cachedModel) return cachedModel;
  if (modelLoadAttempted) return null;
  modelLoadAttempted = true;
  try {
    cachedModel = globalThis.GomokuModelModule.GomokuModel.createDefault();
  } catch (_) {
    cachedModel = null;
  }
  return cachedModel;
}

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type !== 'move') return;
  try {
    const board = Uint8Array.from(message.board || []);
    const result = globalThis.GomokuAI.chooseMove(board, message.player, getModel(), {
      difficulty: message.difficulty,
      lastMove: message.lastMove,
    });
    result.execution = 'worker';
    self.postMessage({ type: 'result', id: message.id, result });
  } catch (err) {
    self.postMessage({ type: 'error', id: message.id, message: String(err && err.message ? err.message : err) });
  }
};
