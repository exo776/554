'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');

test('基本常量与坐标转换', () => {
  assert.equal(E.SIZE, 15);
  assert.equal(E.CELL_COUNT, 225);
  assert.equal(E.CENTER_INDEX, 112);
  assert.equal(E.toIndex(7, 7), 112);
  assert.deepEqual(E.toXY(112), { x: 7, y: 7 });
  assert.ok(E.inBounds(0, 0) && E.inBounds(14, 14));
  assert.ok(!E.inBounds(-1, 0) && !E.inBounds(15, 3));
  const b = E.createBoard();
  assert.equal(b.length, 225);
  assert.equal(E.countStones(b), 0);
});

test('落子合法性校验与克隆独立性', () => {
  const b = E.createBoard();
  assert.ok(E.isLegal(b, 112));
  E.placeStone(b, 112, E.BLACK);
  assert.equal(b[112], E.BLACK);
  assert.ok(!E.isLegal(b, 112));
  assert.throws(() => E.placeStone(b, 112, E.WHITE));
  const c = E.cloneBoard(b);
  c[0] = E.WHITE;
  assert.equal(b[0], E.EMPTY);
});

test('横、竖、斜、反斜五连与长连胜负判定', () => {
  // 横
  let b = E.createBoard();
  for (let x = 3; x <= 7; x++) E.placeStone(b, E.toIndex(x, 7), E.BLACK);
  let s = E.getGameStatus(b, E.toIndex(7, 7));
  assert.equal(s.over, true);
  assert.equal(s.winner, E.BLACK);
  assert.equal(s.winLine.length, 5);

  // 长连（6 子连珠）同样算赢
  b = E.createBoard();
  for (let x = 3; x <= 8; x++) E.placeStone(b, E.toIndex(x, 7), E.WHITE);
  s = E.getGameStatus(b, E.toIndex(8, 7));
  assert.equal(s.over, true);
  assert.equal(s.winner, E.WHITE);
  assert.equal(E.hasAnyFive(b), true);

  // 竖、主斜、副斜
  for (const [dx, dy] of E.DIRECTIONS) {
    b = E.createBoard();
    for (let k = 0; k < 5; k++) E.placeStone(b, E.toIndex(5 + k * dx, 5 + k * dy), E.WHITE);
    assert.ok(E.checkWinAt(b, E.toIndex(7, 7) + 0 * dx) || E.checkWinAt(b, E.toIndex(5 + 2 * dx, 5 + 2 * dy)));
  }

  // 四子不算赢
  b = E.createBoard();
  for (let x = 3; x <= 6; x++) E.placeStone(b, E.toIndex(x, 7), E.BLACK);
  assert.equal(E.getGameStatus(b, E.toIndex(6, 7)).over, false);
  assert.equal(E.hasAnyFive(b), false);
});

test('inspectLine 假想落子连线与开放端统计', () => {
  const b = E.createBoard();
  // (4,7)(5,7)(6,7) 黑，(3,7) 白封左端，假想 (7,7) 下黑 -> 4 连且只有右端开放
  E.placeStone(b, E.toIndex(4, 7), E.BLACK);
  E.placeStone(b, E.toIndex(5, 7), E.BLACK);
  E.placeStone(b, E.toIndex(6, 7), E.BLACK);
  E.placeStone(b, E.toIndex(3, 7), E.WHITE);
  const info = E.inspectLine(b, E.toIndex(7, 7), E.BLACK, 1, 0);
  assert.equal(info.count, 4);
  assert.equal(info.openEnds, 1);
  // 不修改原棋盘
  assert.equal(b[E.toIndex(7, 7)], E.EMPTY);
});

test('getMaxWindowCount 计算窗口内最大成子数', () => {
  const b = E.createBoard();
  for (const x of [3, 4, 6, 7]) E.placeStone(b, E.toIndex(x, 7), E.BLACK);
  assert.equal(E.getMaxWindowCount(b, E.toIndex(5, 7), E.BLACK, 1, 0, 5), 5);
});

test('一手成五点与棋形分优先级', () => {
  const b = E.createBoard();
  for (let x = 3; x <= 6; x++) E.placeStone(b, E.toIndex(x, 7), E.BLACK);
  const wins = E.getImmediateWins(b, E.BLACK);
  assert.deepEqual(wins, [E.toIndex(2, 7), E.toIndex(7, 7)]);

  const b2 = E.createBoard();
  // 活四：左右均空
  for (const x of [4, 5, 6]) E.placeStone(b2, E.toIndex(x, 4), E.BLACK);
  const openFourScore = E.getMoveShapeScore(b2, E.toIndex(7, 4), E.BLACK);
  assert.ok(openFourScore > E.SCORE_OPEN_FOUR);
});

test('候选点生成围绕已有棋子且排除已占点', () => {
  const empty = E.createBoard();
  assert.deepEqual(E.getCandidates(empty, -1, 2), [E.CENTER_INDEX]);
  E.placeStone(empty, 112, E.BLACK);
  const cands = E.getCandidates(empty, 112, 2);
  assert.ok(cands.length > 0);
  assert.ok(!cands.includes(112));
  assert.ok(cands.includes(E.toIndex(7, 6)));
  assert.ok(cands.includes(E.toIndex(9, 9)));
  assert.ok(!cands.includes(E.toIndex(12, 12)));
});
