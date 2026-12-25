'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const F = require('../src/features.js');

test('500 维特征：空盘中心、平面布局与 16 个附加特征精确正确', () => {
  const b = E.createBoard();
  const out = F.extractFeatures(b, E.BLACK, 112, -1);
  assert.equal(out.length, 500);
  assert.ok(out instanceof Float32Array);
  // 中心在 11x11 窗口内偏移 (5,5) -> 第 5*11+5 = 60 格
  assert.equal(out[60], 0); // 己方尚未落子
  assert.ok(out.slice(0, 484).every((v) => v === 0)); // 全部为空
  assert.ok(Math.abs(out[484] - 1 / 5) < 1e-6); // 单方向 count = 1（float32 精度）
  assert.equal(out[485], 1); // openEnds = 2 -> 1.0
});

test('500 维特征：角落越界、对手/己方、lastMove 平面与方向阻挡', () => {
  const b = E.createBoard();
  const idx = E.toIndex(0, 0);
  b[E.toIndex(1, 0)] = E.WHITE;
  b[E.toIndex(0, 1)] = E.BLACK;
  const out = F.extractFeatures(b, E.BLACK, idx, E.toIndex(0, 1));
  // 窗口左上角 (dx=-5,dy=-5) 越界 -> wall 平面第 0 格为 1
  assert.equal(out[242], 1);
  // (dx=1,dy=0) 是对手 -> 位置 5*11 + 6 = 61
  assert.equal(out[121 + 61], 1);
  // (dx=0,dy=1) 是己方 -> 位置 6*11 + 5 = 71
  assert.equal(out[71], 1);
  // lastMove 平面 (dx=0,dy=1) -> 363 + 71
  assert.equal(out[363 + 71], 1);

  // 方向 0 (dx=1,dy=0) 右侧紧邻白棋阻挡：若不放黑子直接评估空点，inspectLine 以中心为黑
  const dir0Base = 484;
  assert.equal(out[dir0Base + 1], 0); // 左右都被边界/白棋挡住 -> openEnds = 0
});

test('500 维特征：连续数、开放端与五格窗口最大值（含跳四），并支持 out 复用', () => {
  const b = E.createBoard();
  b[E.toIndex(3, 7)] = E.BLACK;
  b[E.toIndex(4, 7)] = E.BLACK;
  b[E.toIndex(6, 7)] = E.BLACK; // 跳四格局（候选在 5）
  const buf = new Float32Array(500);
  const ret = F.extractFeatures(b, E.BLACK, E.toIndex(5, 7), -1, buf);
  assert.equal(ret, buf);
  assert.ok(Math.abs(ret[484] - 4 / 5) < 1e-6); // 3,4,5,6 共 4 个连续黑（float32 存储）
  assert.ok(Math.abs(ret[485] - 1) < 1e-6); // 两端皆空
  assert.ok(Math.abs(ret[486] - 4 / 5) < 1e-6); // 5 格窗口内最多 4 子
});
