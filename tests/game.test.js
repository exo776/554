'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { GameSession, SAVE_KEY } = require('../src/game.js');
const E = require('../src/engine.js');

function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _map: m
  };
}

test('人机模式悔棋撤回完整一回合（执黑 [B,W] -> []）', () => {
  const s = new GameSession({ mode: 'ai', playerSide: E.BLACK, storage: fakeStorage() });
  assert.equal(s.play(112), true);
  assert.equal(s.turn, E.WHITE);
  assert.equal(s.play(113), true);
  assert.equal(s.history.length, 2);
  const g0 = s.generation;
  assert.equal(s.undo(), true);
  assert.equal(s.history.length, 0);
  assert.equal(s.turn, E.BLACK);
  assert.equal(s.board[112], E.EMPTY);
  assert.equal(s.board[113], E.EMPTY);
  assert.ok(s.generation > g0);
});

test('AI 思考中悔棋撤回玩家刚下的一手，执白保留 AI 黑首手', () => {
  const s = new GameSession({ mode: 'ai', playerSide: E.BLACK, storage: fakeStorage() });
  s.play(112); // 玩家刚下，AI 尚未回应
  assert.equal(s.undo(), true);
  assert.equal(s.history.length, 0);

  s.newGame({ playerSide: E.WHITE });
  s.play(112); // AI 黑首手
  assert.equal(s.turn, E.WHITE);
  assert.equal(s.undo(), false); // 只剩 AI 首手时不可再撤
  assert.equal(s.history.length, 1);
  s.play(120); // 玩家白
  assert.equal(s.undo(), true);
  assert.equal(s.history.length, 1);
  assert.equal(s.turn, E.WHITE);
});

test('双人模式悔棋只撤一手，普通落子不自增 generation', () => {
  const s = new GameSession({ mode: 'pvp', storage: fakeStorage() });
  const g0 = s.generation;
  s.play(10);
  s.play(20);
  assert.equal(s.generation, g0);
  assert.equal(s.undo(), true);
  assert.equal(s.history.length, 1);
  assert.equal(s.board[20], E.EMPTY);
  assert.equal(s.board[10], E.BLACK);
  assert.equal(s.turn, E.WHITE);
});

test('胜负锁定与 newGame / restore 自增 generation', () => {
  const s = new GameSession({ mode: 'pvp', storage: fakeStorage() });
  const seq = [
    [0, E.BLACK], [50, E.WHITE], [1, E.BLACK], [51, E.WHITE], [2, E.BLACK],
    [52, E.WHITE], [3, E.BLACK], [53, E.WHITE], [4, E.BLACK]
  ];
  for (const [idx] of seq) assert.ok(s.play(idx));
  assert.equal(s.over, true);
  assert.equal(s.winner, E.BLACK);
  assert.equal(s.play(99), false);

  const g = s.generation;
  s.newGame();
  assert.ok(s.generation > g);
  assert.equal(s.over, false);
  assert.equal(s.history.length, 0);

  const g2 = s.generation;
  s.restore({ mode: 'pvp', history: [{ index: 7, player: E.BLACK }, { index: 8, player: E.WHITE }] });
  assert.ok(s.generation > g2);
  assert.equal(s.board[7], E.BLACK);
  assert.equal(s.turn, E.BLACK);
});

test('即时保存与读档恢复一致，gameDirty 状态正确', () => {
  const storage = fakeStorage();
  const s = new GameSession({ mode: 'pvp', storage });
  s.play(100);
  s.play(101);
  assert.equal(s.gameDirty, false);
  assert.ok(storage.getItem(SAVE_KEY));

  const s2 = new GameSession({ mode: 'pvp', storage });
  assert.equal(s2.load(), true);
  assert.equal(s2.history.length, 2);
  assert.equal(s2.board[100], E.BLACK);
  assert.equal(s2.board[101], E.WHITE);
  assert.equal(s2.gameDirty, false);
});
