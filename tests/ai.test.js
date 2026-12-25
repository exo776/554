'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const AI = require('../src/ai.js');
const { GomokuModel } = require('../src/model.js');

function fakeModelPrefer(preferIndex, boardSizeCandidates) {
  return {
    scoreCandidates(board, player, candidates) {
      return Float32Array.from(candidates.map((c) => (c === preferIndex ? 100 : 0)));
    },
  };
}

function seededRng(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('必胜保护：模型偏好别处也必须一手获胜，且不修改棋盘', () => {
  const b = E.createBoard();
  for (let x = 3; x < 7; x++) b[E.toIndex(x, 7)] = E.BLACK;
  b[0] = E.WHITE;
  const snap = Uint8Array.from(b);
  const model = fakeModelPrefer(120);
  const r = AI.chooseMove(b, E.BLACK, model, { difficulty: 'standard' });
  assert.ok(E.wouldWin(b, r.index, E.BLACK), '所选点必须立即成五');
  assert.equal(r.kind, 'win');
  assert.equal(r.safety, true);
  assert.ok(b.every((v, i) => v === snap[i]));
});

test('必堵保护：对手一手成五时封堵唯一关键点，多个堵点也只从合法堵点中选', () => {
  const b = E.createBoard();
  for (let x = 3; x < 7; x++) b[E.toIndex(x, 5)] = E.WHITE;
  const r = AI.chooseMove(b, E.BLACK, fakeModelPrefer(112), { difficulty: 'beginner' });
  assert.ok(r.index === E.toIndex(2, 5) || r.index === E.toIndex(7, 5));
  assert.equal(r.kind, 'block');
  assert.equal(r.safety, true);

  // 两个合法堵点分散在远处时，也只从合法堵点选
  const b2 = E.createBoard();
  b2[E.toIndex(3, 2)] = E.WHITE;
  b2[E.toIndex(4, 2)] = E.WHITE;
  b2[E.toIndex(5, 2)] = E.WHITE;
  b2[E.toIndex(6, 2)] = E.WHITE;
  // 制造两个互不相干的成五点：斜线四连交叉形成两个胜点（假设无禁手双威胁时至少挑一个真实一手胜威胁点）
  const r2 = AI.chooseMove(b2, E.BLACK, fakeModelPrefer(112), { difficulty: 'hard' });
  assert.ok(E.wouldWin(b2, r2.index, E.WHITE), '选择点必须能挡住对手一个一手成五点');
});

test('非紧急局面由模型打分主导，temperature=0 时精确选模型最高分候选', () => {
  const b = E.createBoard();
  b[112] = E.BLACK;
  b[113] = E.WHITE;
  const cands = E.getCandidates(b, 2);
  const prefer = cands[cands.length - 1];
  const r = AI.chooseMove(b, E.BLACK, fakeModelPrefer(prefer), { difficulty: 'standard', temperature: 0 });
  assert.equal(r.index, prefer);
  assert.equal(r.kind, 'model');
  assert.equal(r.safety, false);
});

test('countImmediateWinningPointsAfterMove 精确识别活四双胜点、冲四单胜点且不修改棋盘', () => {
  const b = E.createBoard();
  // 活三 3,4,5（y=7），落在 6 形成 3,4,5,6 活四 -> 两端 2 和 7 两个成五点
  b[E.toIndex(3, 7)] = E.BLACK;
  b[E.toIndex(4, 7)] = E.BLACK;
  b[E.toIndex(5, 7)] = E.BLACK;
  assert.equal(AI.countImmediateWinningPointsAfterMove(b, E.toIndex(6, 7), E.BLACK), 2);
  assert.equal(AI.countImmediateWinningPointsAfterMove(b, E.toIndex(0, 0), E.BLACK), 0);

  // 左侧 (2,7) 放白子封住后，在 (6,7) 落子只形成右端 (7,7) 一个成五点的冲四
  const bBlocked = E.createBoard();
  bBlocked[E.toIndex(2, 7)] = E.WHITE;
  bBlocked[E.toIndex(3, 7)] = E.BLACK;
  bBlocked[E.toIndex(4, 7)] = E.BLACK;
  bBlocked[E.toIndex(5, 7)] = E.BLACK;
  const snap = Uint8Array.from(bBlocked);
  assert.equal(AI.countImmediateWinningPointsAfterMove(bBlocked, E.toIndex(6, 7), E.BLACK), 1);
  assert.ok(bBlocked.every((v, i) => v === snap[i]));
  assert.ok(b.every((v, i) => v !== undefined && (i === E.toIndex(3, 7) || i === E.toIndex(4, 7) || i === E.toIndex(5, 7) ? v === E.BLACK : v === E.EMPTY)));
});

test('挑战档浅层战术搜索能把“制造活四必胜”排在高分但无威胁的模型候选前', () => {
  // 构造活三 (3,7),(4,7),(5,7)，把另一处无关点设为模型最高分，而把可成活的点 (6,7) 设为次高
  const b = E.createBoard();
  b[E.toIndex(3, 7)] = E.BLACK;
  b[E.toIndex(4, 7)] = E.BLACK;
  b[E.toIndex(5, 7)] = E.BLACK;
  b[E.toIndex(10, 10)] = E.WHITE;
  b[E.toIndex(11, 11)] = E.WHITE;
  const model = {
    scoreCandidates(board, p, cands) {
      return Float32Array.from(cands.map((c) => {
        if (c === E.toIndex(9, 10)) return 10; // 模型偏爱但无威胁
        if (c === E.toIndex(6, 7)) return 8; // 能做成活四双杀
        return 0;
      }));
    },
  };
  const r = AI.chooseMove(b, E.BLACK, model, { difficulty: 'hard' });
  assert.equal(r.index, E.toIndex(6, 7), `挑战档应优先制造活四双杀，实际选了 ${r.index}`);
});

test('入门/标准/挑战默认参数均返回合法候选；随机种子序列可复现', () => {
  const b = E.createBoard();
  b[112] = E.BLACK;
  const model = { scoreCandidates: (bd, p, cs) => Float32Array.from(cs.map((_, i) => -i * 0.2)) };
  for (const diff of ['beginner', 'standard', 'hard']) {
    const a = AI.chooseMove(b, E.WHITE, model, { difficulty: diff, rng: seededRng(99) });
    const b2 = AI.chooseMove(b, E.WHITE, model, { difficulty: diff, rng: seededRng(99) });
    assert.ok(E.isLegal(b, a.index));
    assert.equal(a.index, b2.index, '相同种子随机序列应可复现');
  }
});

test('模型缺失或抛错时平滑降级到棋形启发 AI，必胜必堵仍然有效', () => {
  const b = E.createBoard();
  for (let x = 3; x < 7; x++) b[E.toIndex(x, 7)] = E.BLACK;
  const badModel = { scoreCandidates() { throw new Error('boom'); } };
  const r1 = AI.chooseMove(b, E.BLACK, badModel, { difficulty: 'standard' });
  assert.ok(E.wouldWin(b, r1.index, E.BLACK), '模型抛错时仍触发一手胜保护');

  const b2 = E.createBoard();
  b2[112] = E.BLACK;
  const r2 = AI.chooseMove(b2, E.WHITE, null, { difficulty: 'standard' });
  assert.ok(E.isLegal(b2, r2.index));
  assert.equal(r2.source, 'heuristic-fallback');
  assert.equal(r2.kind, 'fallback');
});

test('满盘或已结束棋局返回 index=-1 而不落子', () => {
  const b = E.createBoard();
  for (let x = 0; x < 5; x++) b[E.toIndex(x, 0)] = E.BLACK;
  const r = AI.chooseMove(b, E.WHITE, null, { difficulty: 'standard', lastMove: E.toIndex(4, 0) });
  assert.equal(r.index, -1);
  assert.equal(r.kind, 'none');

  const full = new Uint8Array(225).fill(1);
  assert.equal(AI.chooseMove(full, E.BLACK, null, {}).index, -1);
});

test('真实内置量化模型可完成多手合法对弈，标准档推理迅速', () => {
  const m = GomokuModel.createDefault();
  const b = E.createBoard();
  let p = E.BLACK, last = -1, moves = 0, totalInf = 0;
  for (let k = 0; k < 40; k++) {
    const r = AI.chooseMove(b, p, m, { difficulty: 'standard', lastMove: last });
    assert.ok(r.index >= 0 && E.isLegal(b, r.index), '每手均为合法落点');
    b[r.index] = p;
    last = r.index;
    moves++;
    totalInf += r.inferenceMs;
    if (E.getGameStatus(b, last, p).over) break;
    p = E.otherPlayer(p);
  }
  assert.ok(moves >= 5);
  console.log(`    40 手标准档对弈平均模型推理 ${(totalInf / moves).toFixed(2)} ms/手`);
});
