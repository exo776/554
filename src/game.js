(function (root, factory) {
  const engine = typeof module === 'object' && module.exports ? require('./engine.js') : root.GomokuEngine;
  const api = factory(engine);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.GomokuGame = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const SAVE_KEY = 'gomoku-lite:game:v1';

  class GameSession {
    constructor(options = {}) {
      this.storage = options.storage !== undefined ? options.storage : defaultStorage();
      this.mode = options.mode === 'pvp' ? 'pvp' : 'ai';
      this.playerSide = options.playerSide === E.WHITE ? E.WHITE : E.BLACK;
      this.difficulty = options.difficulty || 'standard';
      this.onChange = typeof options.onChange === 'function' ? options.onChange : null;
      this.board = E.createBoard();
      this.history = [];
      this.turn = E.BLACK;
      this.lastMove = -1;
      this.over = false;
      this.winner = E.EMPTY;
      this.winLine = null;
      this.reason = null;
      this.generation = 0;
      this.aiThinking = false;
      this.gameDirty = false;
    }

    play(index, meta = {}) {
      if (this.over || !E.isLegal(this.board, index)) return false;
      const player = this.turn;
      E.placeStone(this.board, index, player);
      this.history.push({ index, player, kind: meta.kind || null, safety: Boolean(meta.safety) });
      this.lastMove = index;
      this.turn = E.otherPlayer(player);
      const status = E.getGameStatus(this.board, index);
      this.over = status.over;
      this.winner = status.winner;
      this.winLine = status.winLine;
      this.reason = status.reason;
      this.gameDirty = true;
      this.save();
      this._emit('move');
      return true;
    }

    undo() {
      if (!this.history.length) return false;
      const minLen = this.mode === 'ai' && this.playerSide === E.WHITE ? 1 : 0;
      if (this.history.length <= minLen) return false;
      this.generation++;
      this.aiThinking = false;
      this.history.pop();
      if (this.mode === 'ai') {
        while (this.history.length > minLen) {
          const nextTurn = this.history.length === 0 ? E.BLACK : E.otherPlayer(this.history[this.history.length - 1].player);
          if (nextTurn === this.playerSide) break;
          this.history.pop();
        }
      }
      this._rebuildFromHistory();
      this.gameDirty = true;
      this.save();
      this._emit('undo');
      return true;
    }

    newGame(options = {}) {
      if (options.mode) this.mode = options.mode === 'pvp' ? 'pvp' : 'ai';
      if (options.playerSide === E.BLACK || options.playerSide === E.WHITE) this.playerSide = options.playerSide;
      if (options.difficulty) this.difficulty = options.difficulty;
      this.generation++;
      this.board = E.createBoard();
      this.history = [];
      this.turn = E.BLACK;
      this.lastMove = -1;
      this.over = false;
      this.winner = E.EMPTY;
      this.winLine = null;
      this.reason = null;
      this.aiThinking = false;
      this.gameDirty = true;
      this.save();
      this._emit('newGame');
    }

    restore(data) {
      if (!data || typeof data !== 'object') return false;
      if (Array.isArray(data.history)) {
        this.history = data.history
          .filter((h) => h && Number.isInteger(h.index) && h.index >= 0 && h.index < E.CELL_COUNT && (h.player === E.BLACK || h.player === E.WHITE))
          .map((h) => ({ index: h.index, player: h.player, kind: h.kind || null, safety: Boolean(h.safety) }));
      } else if (Array.isArray(data.board)) {
        this.history = [];
        data.board.forEach((v, i) => {
          if (v === E.BLACK || v === E.WHITE) this.history.push({ index: i, player: v });
        });
      } else {
        return false;
      }
      if (data.mode === 'ai' || data.mode === 'pvp') this.mode = data.mode;
      if (data.playerSide === E.BLACK || data.playerSide === E.WHITE) this.playerSide = data.playerSide;
      if (data.difficulty) this.difficulty = data.difficulty;
      this.generation++;
      this.aiThinking = false;
      this._rebuildFromHistory();
      this.gameDirty = false;
      this._emit('restore');
      return true;
    }

    _rebuildFromHistory() {
      this.board = E.createBoard();
      const seen = new Set();
      const valid = [];
      for (const h of this.history) {
        if (seen.has(h.index) || !E.isLegal(this.board, h.index)) continue;
        seen.add(h.index);
        this.board[h.index] = h.player;
        valid.push(h);
      }
      this.history = valid;
      this.lastMove = valid.length ? valid[valid.length - 1].index : -1;
      this.turn = valid.length ? E.otherPlayer(valid[valid.length - 1].player) : E.BLACK;
      const status = E.getGameStatus(this.board, this.lastMove);
      this.over = status.over;
      this.winner = status.winner;
      this.winLine = status.winLine;
      this.reason = status.reason;
    }

    toJSON() {
      return {
        version: 1,
        mode: this.mode,
        playerSide: this.playerSide,
        difficulty: this.difficulty,
        board: Array.from(this.board),
        history: this.history.map((h) => ({ index: h.index, player: h.player, kind: h.kind || null })),
        savedAt: Date.now()
      };
    }

    save() {
      if (!this.storage) {
        this.gameDirty = false;
        return false;
      }
      try {
        this.storage.setItem(SAVE_KEY, JSON.stringify(this.toJSON()));
        this.gameDirty = false;
        return true;
      } catch (_) {
        return false;
      }
    }

    load() {
      if (!this.storage) return false;
      try {
        const raw = this.storage.getItem(SAVE_KEY);
        if (!raw) return false;
        return this.restore(JSON.parse(raw));
      } catch (_) {
        return false;
      }
    }

    _emit(reason) {
      if (this.onChange) this.onChange(this, reason);
    }
  }

  function defaultStorage() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (_) {
      return null;
    }
  }

  return { GameSession, SAVE_KEY };
});
