(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./engine.js'), require('./ai.js'), require('./model.js'));
  } else {
    root.GomokuAIClientModule = factory(root.GomokuEngine, root.GomokuAI, root.GomokuModelModule);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E, AI, ModelModule) {
  'use strict';

  class AIClient {
    constructor(options = {}) {
      this.model = options.model || (ModelModule && ModelModule.GomokuModel ? safeDefaultModel() : null);
      this.workerUrl = options.workerUrl || 'src/ai-worker.js';
      this.useWorker = options.useWorker !== false;
      this.worker = null;
      this.workerReady = false;
      this.pending = new Map();
      this.nextId = 1;
      this.workerFailed = false;
      if (this.useWorker && typeof Worker !== 'undefined') {
        this._initWorker();
      }
    }

    _initWorker() {
      try {
        this.worker = new Worker(this.workerUrl);
        this.worker.onmessage = (ev) => {
          const msg = ev.data || {};
          if (msg.type === 'ready') {
            this.workerReady = true;
            return;
          }
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) entry.resolve(msg.result);
          else entry.reject(new Error(msg.error || 'Worker 推理失败'));
        };
        this.worker.onerror = () => {
          this.workerFailed = true;
          for (const [, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(new Error('Worker 不可用，降级本地推理'));
          }
          this.pending.clear();
          try { this.worker.terminate(); } catch (_) {}
          this.worker = null;
        };
        this.worker.postMessage({ type: 'init' });
      } catch (_) {
        this.worker = null;
        this.workerFailed = true;
      }
    }

    chooseMove(params) {
      const payload = {
        board: params.board instanceof Uint8Array ? Array.from(params.board) : params.board.slice(),
        player: params.player,
        lastMove: Number.isInteger(params.lastMove) ? params.lastMove : -1,
        difficulty: params.difficulty || 'standard'
      };
      if (this.worker && !this.workerFailed) {
        return this._chooseInWorker(payload).catch(() => this._chooseLocal(payload));
      }
      return this._chooseLocal(payload);
    }

    _chooseInWorker(payload) {
      return new Promise((resolve, reject) => {
        const id = this.nextId++;
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error('Worker 推理超时'));
        }, 8000);
        this.pending.set(id, { resolve, reject, timer });
        this.worker.postMessage(Object.assign({ type: 'choose', id }, payload));
      });
    }

    _chooseLocal(payload) {
      const board = new Uint8Array(payload.board);
      const result = AI.chooseMove(board, payload.player, this.model, {
        difficulty: payload.difficulty,
        lastMove: payload.lastMove
      });
      return Promise.resolve(result);
    }

    runBenchmark(options = {}) {
      const iterations = options.iterations || 30;
      const board = E.createBoard();
      // 构造一个有 36 个候选点的真实中盘局面
      const seedMoves = [112, 113, 97, 98, 111, 127, 126, 128, 96, 110, 114, 127 + 15, 83, 141, 72, 82];
      for (let i = 0; i < seedMoves.length; i++) board[seedMoves[i]] = i % 2 === 0 ? E.BLACK : E.WHITE;
      const player = E.BLACK;
      const cands = E.getCandidates(board, seedMoves[seedMoves.length - 1], 2).slice(0, options.candidates || 36);
      const candidateCount = cands.length;
      if (!this.model) {
        const t0 = now();
        AI.chooseMove(board, player, null, { difficulty: 'standard', lastMove: 82 });
        const elapsed = Math.max(0.001, now() - t0);
        return { msPerMove: elapsed, iterations: 1, candidates: candidateCount, mode: 'heuristic' };
      }
      // 预热
      for (let i = 0; i < 3; i++) this.model.scoreCandidates(board, player, cands, 82);
      const t0 = now();
      for (let i = 0; i < iterations; i++) {
        this.model.scoreCandidates(board, player, cands, 82);
      }
      const totalMs = now() - t0;
      return {
        msPerMove: totalMs / iterations,
        totalMs,
        iterations,
        candidates: candidateCount,
        parameterCount: this.model.parameterCount,
        quantizedBytes: this.model.byteLength,
        mode: 'model'
      };
    }

    destroy() {
      if (this.worker) {
        try { this.worker.terminate(); } catch (_) {}
        this.worker = null;
      }
    }
  }

  function safeDefaultModel() {
    try {
      return ModelModule.GomokuModel.createDefault();
    } catch (_) {
      return null;
    }
  }

  function now() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  return { AIClient };
});
