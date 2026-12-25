'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const { computeGeometry, pointForIndex, indexFromPoint, coordLabel } = require('../src/board-view.js');

test('棋盘几何计算与像素坐标映射自洽', () => {
  const geom = computeGeometry(360);
  assert.ok(Math.abs(geom.padding * 2 + geom.gridSize - 360) < 1e-6);
  assert.ok(Math.abs(geom.cell * 14 - geom.gridSize) < 1e-6);

  const centerPt = pointForIndex(E.CENTER_INDEX, geom);
  assert.ok(Math.abs(centerPt.x - 180) < 1e-6);
  assert.ok(Math.abs(centerPt.y - 180) < 1e-6);

  for (let i = 0; i < 225; i++) {
    const pt = pointForIndex(i, geom);
    assert.equal(indexFromPoint(pt.x, pt.y, geom), i);
  }
  assert.equal(indexFromPoint(-80, -80, geom), -1);
  assert.equal(indexFromPoint(800, 800, geom), -1);
});

test('坐标标签跳过字母 I（符合棋类记谱惯例）', () => {
  assert.equal(coordLabel(E.toIndex(0, 0)), 'A15');
  assert.equal(coordLabel(E.toIndex(7, 7)), 'H8');
  assert.equal(coordLabel(E.toIndex(8, 7)), 'J8');
  assert.equal(coordLabel(E.toIndex(14, 14)), 'P1');
  assert.equal(coordLabel(-1), '');
});
