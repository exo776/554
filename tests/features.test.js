'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const F = require('../src/features.js');

test('特征维度为 500，四个 11x11 平面位置精确', () => {
  const b = E.createBoard();
  E.placeStone(b, E.toIndex(7, 6), E.BLACK); // 中心上方 dx=0, dy=-1 -> pos 49
  E.placeStone(b, E.toIndex(8, 7), E.WHITE); // 中心右方 dx=1, dy=0 -> pos 61
  const f = F.extractFeatures(b, E.BLACK, E.CENTER_INDEX, E.toIndex(7, 6));
  assert.equal(f.length, 500);
  assert.ok(f instanceof Float32Array);
  assert.equal(F.FEATURE_SIZE, 500);
  assert.equal(F.PLANE_FEATURES, 484);

  assert.equal(f[49], 1); // plane0 己方
  assert.equal(f[121 + 61], 1); // plane1 对方
  assert.equal(f[363 + 49], 1); // plane3 lastMove
  assert.equal(f[363 + 61], 0);
});

test('越界墙平面与 lastMove 平面的位置关系', () => {
  const b = E.createBoard();
  const f = F.extractFeatures(b, E.WHITE, E.toIndex(0, 0), -1);
  // 左上角 (0,0) 作为候选点：dx=-1 (pos 59) 处 nx=-1 越界
  assert.equal(f[242 + 59], 1);
  assert.equal(f[242 + 60], 0); // 中心 (0,0) 本身未越界
  assert.equal(f[363 + 60], 0); // lastMove=-1 时 plane3 全零
  assert.equal(f.slice(363, 484).some((v) => v !== 0), false);
});

test('附加 16 维数值范围合理且输出缓冲可复用', () => {
  const b = E.createBoard();
  for (let x = 3; x <= 6; x++) E.placeStone(b, E.toIndex(x, 7), E.BLACK);
  const buf = new Float32Array(500);
  const ret = F.extractFeatures(b, E.BLACK, E.toIndex(7, 7), 100, buf);
  assert.equal(ret, buf);
  for (let i = 484; i < 500; i++) {
    assert.ok(buf[i] >= 0 && buf[i] <= 1.01, `feat[${i}]=${buf[i]}`);
  }
  // 第 0 方向 (1,0) count=5 -> 1.0
  assert.equal(buf[484], 1);
});
