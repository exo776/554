'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const { computeGeometry, pointForIndex, indexFromPoint } = require('../src/board-view.js');

test('棋盘几何：15×15 星位间距均匀，四角与天元往返映射准确', () => {
  const size = 360;
  const g = computeGeometry(size);
  assert.ok(g.margin > 20 && g.margin < 35);
  assert.ok(Math.abs(g.cell * 14 + g.margin * 2 - size) < 1e-9);

  for (const [x, y] of [[0, 0], [14, 0], [0, 14], [14, 14], [7, 7], [3, 11]]) {
    const idx = E.toIndex(x, y);
    const p = pointForIndex(idx, size);
    assert.equal(indexFromPoint(p.x, p.y, size, false), idx);
  }
});

test('触点吸附与容错：相邻线中点附近不会误落，网格外部安全截断', () => {
  const size = 360;
  const g = computeGeometry(size);
  const p = pointForIndex(E.toIndex(7, 7), size);
  assert.equal(indexFromPoint(p.x + g.cell * 0.2, p.y - g.cell * 0.18, size, false), E.toIndex(7, 7));
  assert.equal(indexFromPoint(p.x + g.cell * 0.49, p.y, size, false), null, '过靠近正中间的非交叉点拒绝落子');
  // 触摸拖动模式允许在棋盘边缘外略微滑动，自动夹到边缘交点。
  assert.equal(indexFromPoint(-50, -40, size, true), E.toIndex(0, 0));
  assert.equal(indexFromPoint(size + 50, size + 40, size, true), E.toIndex(14, 14));
});
