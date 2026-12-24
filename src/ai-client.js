(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory();
  } else {
    root.GomokuAIClient = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  class AIClient {
    constructor(options = {}) {
      this.workerUrl = options.workerUrl || './src/ai-worker.js';
      this.localChoose = typeof options.localChoose === 'function' ? options.localChoose : (payload) => this._defaultLocalChoose(payload);
      this._localModel = options.localModel || null;
      this.pending = new Map();
      this.nextId = 1;
      this.worker = null;
      this.mode = 'local';

      if (typeof options.createWorker === 'function') {
        try {
          this._attachWorker(options.createWorker(this.workerUrl));
        } catch (_) {
          this._switchToLocal();
        }
      } else if (!options.forceLocal && typeof Worker === 'function') {
        try {
          this._attachWorker(new Worker(this.workerUrl));
        } catch (_) {
          this._switchToLocal();
        }
      }
    }

    _attachWorker(worker) {
      this.worker = worker;
      this.mode = 'worker';
      worker.onmessage = (event) => this._handleMessage(event.data || {});
      worker.onerror = (event) => {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        this._switchToLocal();
      };
    }

    _handleMessage(message) {
      const id = message.id;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (message.type === 'result' && message.result) {
        const result = { ...message.result, execution: message.result.execution || 'worker' };
        entry.resolve(result);
      } else {
        // 单个请求在 Worker 内失败时，用当前页面的本地模型补算这一次。
        Promise.resolve()
          .then(() => this.localChoose(entry.payload))
          .then(entry.resolve, entry.reject);
      }
    }

    _switchToLocal() {
      if (this.worker) {
        try { this.worker.terminate(); } catch (_) { /* noop */ }
      }
      this.worker = null;
      this.mode = 'local';
      const entries = Array.from(this.pending.values());
      this.pending.clear();
      for (const entry of entries) {
        Promise.resolve()
          .then(() => this.localChoose(entry.payload))
          .then(entry.resolve, entry.reject);
      }
    }

    _defaultLocalChoose(payload) {
      const root = globalThis;
      const Engine = root.GomokuEngine;
      const AI = root.GomokuAI;
      const ModelClass = root.GomokuModelModule && root.GomokuModelModule.GomokuModel;
      if (!Engine || !AI) throw new Error('本地推理模块未加载');
      if (!this._localModel && ModelClass && root.GOMOKU_MODEL_BASE64) {
        try { this._localModel = ModelClass.createDefault(); } catch (_) { this._localModel = null; }
      }
      const board = payload.board instanceof Uint8Array ? payload.board : Uint8Array.from(payload.board);
      const result = AI.chooseMove(board, payload.player, this._localModel, {
        difficulty: payload.difficulty,
        lastMove: payload.lastMove,
      });
      return { ...result, execution: 'local' };
    }

    chooseMove(payload) {
      if (this.mode === 'worker' && this.worker) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
          this.pending.set(id, { resolve, reject, payload });
          try {
            this.worker.postMessage({
              type: 'move',
              id,
              board: Array.from(payload.board),
              player: payload.player,
              difficulty: payload.difficulty,
              lastMove: Number.isInteger(payload.lastMove) ? payload.lastMove : -1,
            });
          } catch (_) {
            this.pending.delete(id);
            Promise.resolve().then(() => this.localChoose(payload)).then(resolve, reject);
          }
        });
      }
      return Promise.resolve().then(() => {
        const result = this.localChoose(payload);
        return result && result.execution ? result : { ...result, execution: 'local' };
      });
    }

    getMode() {
      return this.mode;
    }

    dispose() {
      if (this.worker) {
        try { this.worker.terminate(); } catch (_) { /* noop */ }
      }
      this.worker = null;
      this.mode = 'local';
      const entries = Array.from(this.pending.values());
      this.pending.clear();
      for (const entry of entries) entry.reject(new Error('AIClient disposed'));
    }
  }

  return { AIClient };
});
