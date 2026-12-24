'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const { GameSession } = require('../src/game.js');

test('开局配置、黑白轮流、AI 执子判断与胜负状态', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.WHITE, difficulty: 'hard' });
  assert.equal(s.turn, E.BLACK);
  assert.equal(s.isAiTurn(), true);
  assert.equal(s.newGame({ humanPlayer: E.BLACK, difficulty: 'beginner' }), s);
  assert.equal(s.humanPlayer, E.BLACK);
  assert.equal(s.isAiTurn(), false);

  assert.ok(s.play(E.toIndex(7, 7), { kind: 'model' }));
  assert.equal(s.turn, E.WHITE);
  assert.equal(s.isAiTurn(), true, '玩家执黑落子后轮到 AI 白棋');
  assert.ok(s.play(E.toIndex(7, 8), { kind: 'model' }));
  assert.equal(s.turn, E.BLACK);
  assert.equal(s.play(E.toIndex(7, 7)), null, '重复位置拒绝');
  assert.equal(s.history.length, 2);

  for (let x = 0; x < 4; x++) {
    const idx = E.toIndex(x, 3);
    if (s.board[idx] === 0) s.play(idx);
  }
  // 直接测试一条干净的获胜链：
  const clean = new GameSession();
  for (const [x, y] of [[2, 2], [2, 3], [3, 2], [3, 3], [4, 2], [4, 3], [5, 2], [5, 3]]) clean.play(E.toIndex(x, y));
  clean.play(E.toIndex(6, 2));
  assert.equal(clean.status.over, true);
  assert.equal(clean.status.winner, E.BLACK);
  assert.equal(clean.play(E.toIndex(10, 10)), null, '结束后不能再落子');
});

test('AI 模式悔棋：已落 AI 回复时撤回一回合，AI 思考中时撤回玩家刚下的一手', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.BLACK });
  const gen0 = s.generation;
  s.play(112); // H1
  s.play(113); // AI1
  s.play(97); // H2
  assert.equal(s.undo(), true, 'AI 尚未回复 H2 时悔棋');
  assert.deepEqual(s.history.map((m) => m.index), [112, 113]);
  assert.equal(s.board[97], 0);
  assert.equal(s.turn, E.BLACK);
  assert.ok(s.generation > gen0, '悔棋递增 generation 使旧 AI 结果失效');
  assert.equal(s.aiThinking, false);

  s.play(97);
  s.play(98); // AI2
  assert.equal(s.undo(), true, '撤回 AI2 + H2 完整一回合');
  assert.deepEqual(s.history.map((m) => m.index), [112, 113]);
  assert.equal(s.turn, E.BLACK);
  assert.equal(s.board[98], 0);
});

test('玩家执白时悔棋不会退回轮到 AI 的空盘死循环', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.WHITE });
  assert.equal(s.undo(), false, '玩家尚未落子不可悔棋');
  s.play(112); // AI 黑棋开局
  assert.equal(s.undo(), false);
  s.play(113); // 玩家白棋
  assert.equal(s.undo(), true);
  assert.deepEqual(s.history.map((m) => m.index), [112], '保留 AI 首手，回到玩家执白回合');
  assert.equal(s.turn, E.WHITE);
  assert.equal(s.board[113], 0);
});

test('双人模式悔棋一次只撤回一手，并能撤销终局', () => {
  const s = new GameSession({ mode: 'pvp' });
  for (const idx of [32, 45, 33, 46, 34, 47, 35, 48]) s.play(idx);
  assert.equal(s.status.over, false);
  s.play(36);
  assert.equal(s.status.over, true);
  assert.equal(s.undo(), true);
  assert.equal(s.status.over, false);
  assert.equal(s.board[36], 0);
  assert.equal(s.history.length, 8);
  assert.equal(s.turn, E.BLACK);
});

test('存档序列化与恢复：合法存档精确恢复，损坏或伪造历史拒绝且不污染当前局', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.WHITE, difficulty: 'hard' });
  s.play(112);
  s.play(113);
  s.play(98);
  const data = s.serialize();
  assert.equal(typeof JSON.stringify(data), 'string');

  const other = new GameSession({ mode: 'pvp' });
  assert.equal(other.restore(data), true);
  assert.equal(other.mode, 'ai');
  assert.equal(other.humanPlayer, E.WHITE);
  assert.equal(other.difficulty, 'hard');
  assert.deepEqual(other.history.map((m) => m.index), [112, 113, 98]);
  assert.deepEqual(other.board, s.board);
  assert.equal(other.turn, E.WHITE, '三手棋（黑、白、黑）后轮到白棋');

  const before = other.serialize();
  const badDup = structuredClone(data);
  badDup.history[1].index = badDup.history[0].index;
  assert.equal(other.restore(badDup), false);

  const badTurn = structuredClone(data);
  badTurn.history[1].player = E.BLACK;
  assert.equal(other.restore(badTurn), false);

  const postWin = {
    ...structuredClone(data),
    history: [32, 45, 33, 46, 34, 47, 35, 48, 36, 99].map((index, i) => ({ index, player: i % 2 === 0 ? 1 : 2 })),
  };
  assert.equal(other.restore(postWin), false, '获胜之后还继续落子的伪造历史必须拒绝');
  assert.deepEqual(other.serialize(), before, '失败恢复不能改变当前局面');
});
