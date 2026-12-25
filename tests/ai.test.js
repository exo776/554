'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const AI = require('../src/ai.js');
const { GomokuModel } = require('../src/model.js');

const model = GomokuModel.createDefault();

test('一手必胜优先于一切模型打分与对手威胁', () => {
  const b = E.createBoard();
  // 黑活四 (3..6, 7)，白也有四连威胁
  for (let x = 3; x <= 6; x++) b[E.toIndex(x, 7)] = E.BLACK;
  for (let y = 2; y <= 5; y++) b[E.toIndex(11, y)] = E.WHITE;
  const fakeModel = { scoreCandidates: (_b, _p, cands) => cands.map((c) => (c === E.toIndex(14, 14) ? 1e9 : 0)) };
  for (const difficulty of ['beginner', 'standard', 'hard']) {
    const r = AI.chooseMove(b, E.BLACK, fakeModel, { difficulty, lastMove: E.toIndex(6, 7) });
    assert.equal(r.kind, 'win');
    assert.equal(r.safety, true);
    assert.ok(E.getImmediateWins(b, E.BLACK).includes(r.index));
  }
});

test('对手一手成五必堵保护在模型乱打分或异常时依然生效', () => {
  const b = E.createBoard();
  // 白 (3..6, 7) 四连，左端 (2,7) 用黑封住 -> 唯一成五点 (7,7)
  b[E.toIndex(2, 7)] = E.BLACK;
  for (let x = 3; x <= 6; x++) b[E.toIndex(x, 7)] = E.WHITE;
  const threat = E.toIndex(7, 7);
  assert.deepEqual(E.getImmediateWins(b, E.WHITE), [threat]);

  const badModel = {
    scoreCandidates: (_b, _p, cands) => cands.map((c) => (c === E.toIndex(0, 0) ? 1e9 : -100)),
  };
  const r = AI.chooseMove(b, E.BLACK, badModel, { difficulty: 'hard', lastMove: E.toIndex(6, 7) });
  assert.equal(r.index, threat);
  assert.equal(r.kind, 'block');
  assert.equal(r.safety, true);
});

test('显式 temperature: 0 严格选择模型 argmax，且结果可复现', () => {
  const b = E.createBoard();
  const stones = [112, 113, 97, 127, 128, 111, 126];
  stones.forEach((idx, i) => { b[idx] = i % 2 === 0 ? E.BLACK : E.WHITE; });
  // 确认没有一手胜/必堵干扰
  assert.equal(E.getImmediateWins(b, E.BLACK).length, 0);
  assert.equal(E.getImmediateWins(b, E.WHITE).length, 0);

  const cands = E.getCandidates(b, 126, 2);
  const scores = model.scoreCandidates(b, E.BLACK, cands, 126);
  const bestIdx = cands[scores.indexOf(Math.max(...scores))];

  const r1 = AI.chooseMove(b, E.BLACK, model, { difficulty: 'beginner', temperature: 0, lastMove: 126 });
  const r2 = AI.chooseMove(b, E.BLACK, model, { difficulty: 'hard', temperature: 0, lastMove: 126 });
  assert.equal(r1.index, bestIdx);
  assert.equal(r2.index, bestIdx);
  assert.equal(r1.kind, 'move');
});

test('模型缺失或抛异常时降级棋形启发并返回合法点', () => {
  const b = E.createBoard();
  b[112] = E.BLACK;
  const r1 = AI.chooseMove(b, E.WHITE, null, { temperature: 0 });
  assert.equal(r1.kind, 'fallback');
  assert.equal(r1.source, 'heuristic-fallback');
  assert.ok(E.isLegal(b, r1.index));

  const throwingModel = { scoreCandidates() { throw new Error('boom'); } };
  const r2 = AI.chooseMove(b, E.WHITE, throwingModel, { temperature: 0 });
  assert.equal(r2.kind, 'fallback');
  assert.ok(E.isLegal(b, r2.index));
});

test('满盘与困难档前瞻返回合法结果', () => {
  const full = new Uint8Array(225).fill(1);
  const rf = AI.chooseMove(full, E.BLACK, model, {});
  assert.equal(rf.index, -1);

  const b = E.createBoard();
  [112, 113, 97, 127].forEach((idx, i) => { b[idx] = i % 2 === 0 ? E.BLACK : E.WHITE; });
  const rh = AI.chooseMove(b, E.BLACK, model, { difficulty: 'hard', lastMove: 127 });
  assert.ok(E.isLegal(b, rh.index));
  assert.equal(rh.safety, false);
});
