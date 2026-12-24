(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.GomokuGame = factory(root.GomokuEngine);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const VALID_DIFFICULTIES = ['beginner', 'standard', 'hard'];

  class GameSession {
    constructor(options = {}) {
      this.generation = 0;
      this.mode = options.mode === 'pvp' ? 'pvp' : 'ai';
      this.humanPlayer = options.humanPlayer === E.WHITE ? E.WHITE : E.BLACK;
      this.difficulty = VALID_DIFFICULTIES.includes(options.difficulty) ? options.difficulty : 'standard';
      this.newGame();
    }

    newGame(options = {}) {
      if (options.mode === 'ai' || options.mode === 'pvp') this.mode = options.mode;
      if (options.humanPlayer === E.BLACK || options.humanPlayer === E.WHITE) this.humanPlayer = options.humanPlayer;
      if (VALID_DIFFICULTIES.includes(options.difficulty)) this.difficulty = options.difficulty;
      this.board = E.createBoard();
      this.history = [];
      this.turn = E.BLACK;
      this.status = { over: false, winner: 0, draw: false, line: [] };
      this.aiThinking = false;
      this.generation++;
      return this;
    }

    isAiTurn() {
      return this.mode === 'ai' && !this.status.over && this.turn !== this.humanPlayer;
    }

    canUndo() {
      if (!this.history.length) return false;
      if (this.mode === 'pvp') return true;
      return this.history.some((move) => move.player === this.humanPlayer);
    }

    play(index, meta = {}) {
      if (this.status.over || !E.isLegal(this.board, index)) return null;
      const player = this.turn;
      if (!E.placeStone(this.board, index, player)) return null;
      const entry = {
        index,
        player,
        kind: typeof meta.kind === 'string' ? meta.kind : 'human',
        source: typeof meta.source === 'string' ? meta.source : 'human',
        inferenceMs: Number.isFinite(meta.inferenceMs) ? meta.inferenceMs : 0,
      };
      this.history.push(entry);
      this.turn = E.otherPlayer(player);
      this.status = E.getGameStatus(this.board, index, player);
      this.aiThinking = false;
      return entry;
    }

    undo() {
      if (!this.canUndo()) return false;
      if (this.mode === 'pvp') {
        const removed = this.history.pop();
        this.board[removed.index] = E.EMPTY;
      } else {
        const popped = [];
        do {
          const move = this.history.pop();
          popped.push(move);
          this.board[move.index] = E.EMPTY;
          this.turn = this.history.length % 2 === 0 ? E.BLACK : E.WHITE;
        } while (this.history.length > 0 && this.turn !== this.humanPlayer);
      }

      this.turn = this.history.length % 2 === 0 ? E.BLACK : E.WHITE;
      if (this.history.length) {
        const last = this.history[this.history.length - 1];
        this.status = E.getGameStatus(this.board, last.index, last.player);
      } else {
        this.status = { over: false, winner: 0, draw: false, line: [] };
      }
      this.aiThinking = false;
      this.generation++;
      return true;
    }

    serialize() {
      return {
        version: 1,
        mode: this.mode,
        humanPlayer: this.humanPlayer,
        difficulty: this.difficulty,
        history: this.history.map((move) => ({ index: move.index, player: move.player })),
        savedAt: new Date().toISOString(),
      };
    }

    restore(data) {
      if (!data || typeof data !== 'object' || !Array.isArray(data.history) || data.history.length > 225) return false;
      const mode = data.mode === 'pvp' ? data.mode : data.mode === 'ai' ? 'ai' : null;
      if (!mode) return false;
      const humanPlayer = data.humanPlayer === E.WHITE ? E.WHITE : data.humanPlayer === E.BLACK ? E.BLACK : null;
      if (!humanPlayer) return false;
      const difficulty = VALID_DIFFICULTIES.includes(data.difficulty) ? data.difficulty : 'standard';

      const board = E.createBoard();
      const cleanHistory = [];
      let status = { over: false, winner: 0, draw: false, line: [] };

      for (let i = 0; i < data.history.length; i++) {
        if (status.over) return false;
        const item = data.history[i];
        const expectedPlayer = i % 2 === 0 ? E.BLACK : E.WHITE;
        if (!item || !Number.isInteger(item.index) || item.player !== expectedPlayer || !E.isLegal(board, item.index)) {
          return false;
        }
        E.placeStone(board, item.index, expectedPlayer);
        cleanHistory.push({ index: item.index, player: expectedPlayer, kind: 'human', source: 'human', inferenceMs: 0 });
        status = E.getGameStatus(board, item.index, expectedPlayer);
      }

      this.mode = mode;
      this.humanPlayer = humanPlayer;
      this.difficulty = difficulty;
      this.board = board;
      this.history = cleanHistory;
      this.status = status;
      this.turn = this.history.length % 2 === 0 ? E.BLACK : E.WHITE;
      this.aiThinking = false;
      this.generation++;
      return true;
    }
  }

  return { GameSession };
});
