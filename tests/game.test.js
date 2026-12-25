'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const { GameSession } = require('../src/game.js');

test('开局配置、黑白轮流、AI 执子判断与胜负状态', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.BLACK, difficulty: 'standard' });
  assert.equal(s.turn, E.BLACK);
  assert.ok(!s.isAiTurn());
  s.play(112);
  assert.equal(s.turn, E.WHITE);
  assert.ok(s.isAiTurn());
  s.play(113);
  assert.equal(s.turn, E.BLACK);

  const winSeq = [0, 15, 1, 16, 2, 17, 3, 18, 4];
  for (const i of winSeq) s.play(i);
  assert.equal(s.status.over, true);
  assert.equal(s.status.winner, E.BLACK);
  assert.equal(s.play(20), null);
});

test('AI 模式悔棋：已落 AI 回复时撤回一回合，AI 思考中时撤回玩家刚下的一手', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.BLACK });
  s.play(112);
  s.aiThinking = true;
  assert.ok(s.canUndo());
  assert.ok(s.undo());
  assert.equal(s.history.length, 0);
  assert.equal(s.aiThinking, false);
  assert.equal(s.turn, E.BLACK);

  s.play(112); // 玩家黑
  s.play(113); // AI 白回复完毕，回到玩家回合
  s.undo(); // 撤回完整一回合（黑+白），回到玩家执黑先手回合
  assert.equal(s.history.length, 0);
  assert.equal(s.turn, E.BLACK);
  assert.equal(s.board[113], E.EMPTY);
  assert.equal(s.board[112], E.EMPTY);
});

test('玩家执白时悔棋不会退回轮到 AI 的空盘死循环', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.WHITE });
  assert.ok(!s.canUndo());
  s.play(112); // AI 黑
  assert.ok(!s.canUndo());
  s.play(113); // 玩家白
  assert.ok(s.undo());
  assert.equal(s.history.length, 1);
  assert.equal(s.turn, E.WHITE);
});

test('双人模式悔棋一次只撤回一手，并能撤销终局', () => {
  const s = new GameSession({ mode: 'pvp' });
  for (const i of [0, 15, 1, 16, 2, 17, 3, 18, 4]) s.play(i);
  assert.equal(s.status.over, true);
  assert.ok(s.undo());
  assert.equal(s.status.over, false);
  assert.equal(s.history.length, 8);
  assert.equal(s.board[4], E.EMPTY);
});

test('存档序列化与恢复：合法存档精确恢复，损坏或伪造历史拒绝且不污染当前局', () => {
  const s = new GameSession({ mode: 'ai', humanPlayer: E.WHITE, difficulty: 'hard' });
  s.play(112);
  s.play(113);
  const snap = JSON.stringify(s.serialize());
  assert.ok(s.restore(JSON.parse(snap)));
  assert.equal(s.history.length, 2);
  assert.equal(s.humanPlayer, E.WHITE);

  const bad1 = JSON.parse(snap);
  bad1.history[1].player = E.BLACK; // 交替错误
  assert.equal(s.restore(bad1), false);

  const bad2 = JSON.parse(snap);
  bad2.history[1].index = bad2.history[0].index; // 重复落子
  assert.equal(s.restore(bad2), false);

  const afterLoss = s.play(114);
  assert.ok(afterLoss);
  assert.equal(s.history.length, 3);
  // 胜后再落子拒绝
  const overData = { mode: 'pvp', humanPlayer: E.BLACK, difficulty: 'standard', history: [0, 15, 1, 16, 2, 17, 3, 18, 4, 20].map((idx, i) => ({ index: idx, player: i % 2 === 0 ? E.BLACK : E.WHITE })) };
  assert.equal(s.restore(overData), false);
  assert.equal(s.history.length, 3);
});
