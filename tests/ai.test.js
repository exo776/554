'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const E = require('../src/engine.js');
const AI = require('../src/ai.js');

function fakeModel(scoreFn) {
  const calls = [];
  return {
    calls,
    scoreCandidates(board, player, candidates, lastMove) {
      calls.push({ board: E.cloneBoard(board), player, candidates: candidates.slice(), lastMove });
      return Float32Array.from(candidates, (c) => scoreFn(c, board, player));
    },
  };
}

function seqRng(values) {
  let i = 0;
  return () => {
    const v = values[i % values.length];
    i++;
    return v;
  };
}

test('必胜保护：模型偏好别处也必须一手获胜，且不修改棋盘', () => {
  const board = E.createBoard();
  for (const x of [3, 4, 5, 6]) board[E.toIndex(x, 5)] = E.BLACK;
  const snap = board.slice();
  const winSquare = E.toIndex(7, 5);
  const model = fakeModel((c) => (c === E.toIndex(12, 12) ? 999 : 0));
  const result = AI.chooseMove(board, E.BLACK, model, { difficulty: 'standard', lastMove: E.toIndex(6, 5) });
  assert.equal(E.wouldWin(board, result.index, E.BLACK), true);
  assert.ok(result.index === winSquare || result.index === E.toIndex(2, 5));
  assert.equal(result.kind, 'win');
  assert.equal(result.safety, true);
  assert.deepEqual(board, snap);
});

test('必堵保护：对手一手成五时封堵唯一关键点，多个堵点也只从合法堵点中选', () => {
  const single = E.createBoard();
  for (const x of [3, 4, 5, 6]) single[E.toIndex(x, 8)] = E.WHITE;
  single[E.toIndex(2, 8)] = E.BLACK; // 只剩 x=7 唯一堵点
  const model = fakeModel((c) => (c === E.toIndex(0, 0) ? 500 : 0));
  const r1 = AI.chooseMove(single, E.BLACK, model, { difficulty: 'beginner' });
  assert.equal(r1.index, E.toIndex(7, 8));
  assert.equal(r1.kind, 'block');

  const multi = E.createBoard();
  for (const x of [4, 5, 6, 7]) multi[E.toIndex(x, 3)] = E.WHITE;
  const r2 = AI.chooseMove(multi, E.BLACK, model, { difficulty: 'hard', temperature: 0 });
  assert.ok(r2.index === E.toIndex(3, 3) || r2.index === E.toIndex(8, 3));
  assert.equal(r2.kind, 'block');
});

test('非紧急局面由模型打分主导，temperature=0 时精确选模型最高分候选', () => {
  const board = E.createBoard();
  board[E.toIndex(7, 7)] = E.BLACK;
  board[E.toIndex(8, 7)] = E.WHITE;
  const preferred = E.toIndex(6, 8);
  const model = fakeModel((c) => (c === preferred ? 42 : (c % 7) - 3));
  const result = AI.chooseMove(board, E.BLACK, model, { difficulty: 'standard', temperature: 0, lastMove: E.toIndex(8, 7) });
  assert.equal(result.index, preferred);
  assert.equal(result.kind, 'model');
  assert.equal(result.source, 'model');
  assert.equal(model.calls.length, 1);
  assert.ok(model.calls[0].candidates.length > 5);
  assert.ok(Number.isFinite(result.inferenceMs) && result.inferenceMs >= 0);
});

test('countImmediateWinningPointsAfterMove 精确识别活四双胜点、冲四单胜点且不修改棋盘', () => {
  const open = E.createBoard();
  for (const x of [4, 5, 6]) open[E.toIndex(x, 7)] = E.BLACK;
  const snap = open.slice();
  assert.equal(AI.countImmediateWinningPointsAfterMove(open, E.toIndex(3, 7), E.BLACK, 2), 2);
  assert.deepEqual(open, snap);

  open[E.toIndex(2, 7)] = E.WHITE;
  assert.equal(AI.countImmediateWinningPointsAfterMove(open, E.toIndex(3, 7), E.BLACK, 2), 1, '左端被封后只有一个成五点');
});

test('挑战档浅层战术搜索能把“制造活四必胜”排在高分但无威胁的模型候选前', () => {
  const board = E.createBoard();
  for (const x of [4, 5, 6]) board[E.toIndex(x, 6)] = E.BLACK;
  const makeOpenFour = E.toIndex(3, 6);
  const flashyNonThreat = E.toIndex(8, 8);
  const model = fakeModel((c) => {
    if (c === flashyNonThreat) return 10;
    if (c === makeOpenFour) return 0;
    return -2;
  });
  const standard = AI.chooseMove(board, E.BLACK, model, { difficulty: 'standard', temperature: 0 });
  const hard = AI.chooseMove(board, E.BLACK, model, { difficulty: 'hard', temperature: 0 });
  assert.equal(standard.index, flashyNonThreat, '标准档不做深层覆盖，尊重模型分数');
  assert.equal(hard.index, makeOpenFour, '挑战档识别出下一手双杀点的活四制造');
});

test('入门/标准/挑战默认参数均返回合法候选；随机种子序列可复现', () => {
  const board = E.createBoard();
  for (let i = 0; i < 16; i++) {
    const idx = E.toIndex(3 + (i % 6), 4 + Math.floor(i / 6) * 2);
    board[idx] = (i % 2) + 1;
  }
  const model = fakeModel((c) => Math.sin(c * 0.37) * 3);
  for (const difficulty of ['beginner', 'standard', 'hard']) {
    const rA = AI.chooseMove(board, E.WHITE, model, { difficulty, rng: seqRng([0.17, 0.63, 0.41]) });
    const rB = AI.chooseMove(board, E.WHITE, model, { difficulty, rng: seqRng([0.17, 0.63, 0.41]) });
    assert.equal(rA.index, rB.index, `${difficulty} 相同随机序列可复现`);
    assert.equal(E.isLegal(board, rA.index), true);
  }
});

test('模型缺失或抛错时平滑降级到棋形启发 AI，必胜必堵仍然有效', () => {
  const board = E.createBoard();
  board[E.toIndex(7, 7)] = E.BLACK;
  board[E.toIndex(8, 8)] = E.WHITE;
  const r1 = AI.chooseMove(board, E.BLACK, null, { difficulty: 'standard', temperature: 0 });
  assert.equal(r1.source, 'heuristic-fallback');
  assert.equal(E.isLegal(board, r1.index), true);

  const brokenModel = { scoreCandidates() { throw new Error('simulated broken model'); } };
  const r2 = AI.chooseMove(board, E.BLACK, brokenModel, { difficulty: 'standard', temperature: 0 });
  assert.equal(r2.source, 'heuristic-fallback');
  assert.equal(E.isLegal(board, r2.index), true);
});

test('满盘或已结束棋局返回 index=-1 而不落子', () => {
  const full = E.createBoard();
  for (let y = 0; y < 15; y++) {
    for (let x = 0; x < 15; x++) full[E.toIndex(x, y)] = (x + 2 * y) % 4 < 2 ? 1 : 2;
  }
  assert.equal(AI.chooseMove(full, E.BLACK, null).index, -1);

  const won = E.createBoard();
  for (let x = 2; x <= 6; x++) won[E.toIndex(x, 3)] = E.WHITE;
  const r = AI.chooseMove(won, E.BLACK, null, { lastMove: E.toIndex(5, 3) });
  assert.equal(r.index, -1);
});
