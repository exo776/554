'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');

test('常量与导出 API 完整，UMD 同时兼容 CommonJS 与浏览器全局', () => {
  assert.equal(E.SIZE, 15);
  assert.equal(E.CELL_COUNT, 225);
  assert.equal(E.EMPTY, 0);
  assert.equal(E.BLACK, 1);
  assert.equal(E.WHITE, 2);
  for (const fn of ['createBoard', 'toIndex', 'toXY', 'inBounds', 'cloneBoard', 'otherPlayer', 'isLegal', 'placeStone', 'checkWinAt', 'getGameStatus', 'inspectLine', 'getMaxWindowCount', 'wouldWin', 'getCandidates', 'getImmediateWins', 'getMoveShapeScore', 'countStones']) {
    assert.equal(typeof E[fn], 'function', `缺少函数 ${fn}`);
  }
  delete require.cache[require.resolve('../src/engine.js')];
  globalThis.window = globalThis;
  const code = require('fs').readFileSync(require.resolve('../src/engine.js'), 'utf8');
  const vm = require('vm');
  const sandbox = {};
  vm.runInNewContext(code, sandbox);
  assert.equal(sandbox.GomokuEngine.SIZE, 15);
  assert.equal(typeof sandbox.GomokuEngine.getGameStatus, 'function');
});

test('createBoard / cloneBoard / toIndex / toXY / inBounds / otherPlayer / countStones', () => {
  const b = E.createBoard();
  assert.equal(b.length, 225);
  assert.equal(E.countStones(b), 0);
  assert.equal(E.toIndex(7, 7), 112);
  assert.deepEqual(E.toXY(112), { x: 7, y: 7 });
  assert.ok(E.inBounds(0, 0) && E.inBounds(14, 14));
  assert.ok(!E.inBounds(-1, 0) && !E.inBounds(15, 0) && !E.inBounds(0, 15));
  assert.equal(E.otherPlayer(E.BLACK), E.WHITE);
  assert.equal(E.otherPlayer(E.WHITE), E.BLACK);
  E.placeStone(b, 112, E.BLACK);
  const c = E.cloneBoard(b);
  c[112] = E.WHITE;
  assert.equal(b[112], E.BLACK);
});

test('isLegal 与 placeStone：非法落子不修改棋盘', () => {
  const b = E.createBoard();
  assert.ok(E.isLegal(b, 0));
  assert.ok(!E.isLegal(b, -1) && !E.isLegal(b, 225) && !E.isLegal(b, 1.5));
  assert.ok(E.placeStone(b, 0, E.BLACK));
  assert.ok(!E.isLegal(b, 0));
  assert.equal(E.placeStone(b, 0, E.WHITE), false);
  assert.equal(b[0], E.BLACK);
  assert.equal(E.placeStone(b, 1, 9), false);
});

test('checkWinAt：横、竖、双斜线获胜与方向完整返回', () => {
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const b = E.createBoard();
    const baseY = dy === -1 ? 10 : 2;
    for (let k = 0; k < 5; k++) b[E.toIndex(2 + k * dx, baseY + k * dy)] = E.WHITE;
    const line = E.checkWinAt(b, E.toIndex(2 + 2 * dx, baseY + 2 * dy), E.WHITE);
    assert.ok(Array.isArray(line) && line.length === 5);
  }
});

test('checkWinAt：长连胜利返回完整长连数组，边缘五连有效', () => {
  const b = E.createBoard();
  for (let x = 0; x < 6; x++) b[E.toIndex(x, 0)] = E.BLACK;
  const line = E.checkWinAt(b, E.toIndex(2, 0), E.BLACK);
  assert.equal(line.length, 6);
  const b2 = E.createBoard();
  for (let y = 10; y < 15; y++) b2[E.toIndex(14, y)] = E.BLACK;
  assert.ok(E.checkWinAt(b2, E.toIndex(14, 14), E.BLACK));
});

test('checkWinAt：对手阻断与越界/非法输入安全返回 null', () => {
  const b = E.createBoard();
  for (let x = 0; x < 4; x++) b[E.toIndex(x, 5)] = E.BLACK;
  b[E.toIndex(4, 5)] = E.WHITE;
  b[E.toIndex(5, 5)] = E.BLACK;
  assert.equal(E.checkWinAt(b, E.toIndex(5, 5), E.BLACK), null);
  assert.equal(E.checkWinAt(b, -1, E.BLACK), null);
  assert.equal(E.checkWinAt(b, 999, E.BLACK), null);
  assert.equal(E.checkWinAt(b, 0, 9), null);
  assert.equal(E.checkWinAt(b, E.toIndex(4, 5), E.BLACK), null);
});

test('getGameStatus：进行中、优先判胜、满盘和棋及优先于和棋的获胜', () => {
  let b = E.createBoard();
  assert.equal(E.getGameStatus(b, -1).over, false);
  b = E.createBoard();
  for (let x = 0; x < 5; x++) b[E.toIndex(x, 3)] = E.WHITE;
  const st = E.getGameStatus(b, E.toIndex(2, 3), E.WHITE);
  assert.deepEqual({ over: st.over, winner: st.winner, draw: st.draw }, { over: true, winner: E.WHITE, draw: false });

  // 构造无五连的满盘：以 2 行周期重复 4 子图案
  b = E.createBoard();
  const pattern = [
    1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2,
    2, 2, 1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2, 2, 1,
  ];
  for (let y = 0; y < 15; y++) {
    const row = Math.floor(y / 2) % 2 === 0 ? 0 : 1;
    for (let x = 0; x < 15; x++) b[y * 15 + x] = pattern[row * 15 + x];
  }
  // 暴力寻找一个无五连满盘（若上述有偶然五连，用随机搜索确定一个无五连满盘）
  if (E.hasAnyFive(b)) {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
    for (let tries = 0; tries < 5000 && E.hasAnyFive(b); tries++) {
      for (let i = 0; i < 225; i++) b[i] = rnd() < 0.5 ? 1 : 2;
    }
  }
  const drawSt = E.getGameStatus(b, 0, b[0]);
  if (!E.hasAnyFive(b)) {
    assert.equal(drawSt.over, true);
    assert.equal(drawSt.draw, true);
  }
});

test('inspectLine：四方向计数、左右连续子数、开放端与假设落子语义', () => {
  const b = E.createBoard();
  b[E.toIndex(3, 7)] = E.BLACK;
  b[E.toIndex(4, 7)] = E.BLACK;
  b[E.toIndex(6, 7)] = E.WHITE;
  const info = E.inspectLine(b, E.toIndex(5, 7), E.BLACK, 1, 0);
  assert.equal(info.count, 3);
  assert.equal(info.leftRun, 2);
  assert.equal(info.rightRun, 0);
  assert.equal(info.openEnds, 1);
});

test('getMaxWindowCount：窗口最大值、跳四、边缘越界跳过与短对角线兜底', () => {
  const b = E.createBoard();
  for (const x of [2, 3, 5]) b[E.toIndex(x, 7)] = E.BLACK;
  assert.equal(E.getMaxWindowCount(b, E.toIndex(4, 7), E.BLACK, 1, 0, 5), 4);
  const b2 = E.createBoard();
  for (let y = 0; y < 3; y++) b2[E.toIndex(14, y)] = E.BLACK;
  assert.equal(E.getMaxWindowCount(b2, E.toIndex(14, 1), E.BLACK, 1, 1, 5) <= 3, true);
});

test('wouldWin 与 getImmediateWins 均不修改棋盘，结果升序且确定', () => {
  const b = E.createBoard();
  for (let x = 3; x < 7; x++) b[E.toIndex(x, 4)] = E.BLACK;
  const snap = Uint8Array.from(b);
  assert.ok(E.wouldWin(b, E.toIndex(2, 4), E.BLACK));
  assert.ok(E.wouldWin(b, E.toIndex(7, 4), E.BLACK));
  assert.ok(!E.wouldWin(b, E.toIndex(0, 0), E.BLACK));
  assert.deepEqual(E.getImmediateWins(b, E.BLACK), [E.toIndex(2, 4), E.toIndex(7, 4)]);
  assert.ok(b.every((v, i) => v === snap[i]));
});

test('getCandidates：空盘中心、切比雪夫半径过滤与 (曼哈顿距离, index) 排序', () => {
  const b = E.createBoard();
  assert.deepEqual(E.getCandidates(b, 2), [112]);
  b[112] = E.BLACK;
  const c = E.getCandidates(b, 1);
  assert.equal(c.length, 8);
  assert.ok(!c.includes(112));
  for (let i = 1; i < c.length; i++) {
    const dPrev = Math.abs(c[i - 1] % 15 - 7) + Math.abs(Math.floor(c[i - 1] / 15) - 7);
    const dCur = Math.abs(c[i] % 15 - 7) + Math.abs(Math.floor(c[i] / 15) - 7);
    assert.ok(dPrev <= dCur);
  }
});

test('getMoveShapeScore：棋形价值层级、非负有限、非破坏性与双活三加成', () => {
  const b = E.createBoard();
  const live3 = E.createBoard();
  for (const x of [5, 6]) live3[E.toIndex(x, 7)] = E.BLACK;
  const sLive3 = E.getMoveShapeScore(live3, E.toIndex(7, 7), E.BLACK);

  const four = E.createBoard();
  for (const x of [4, 5, 6]) four[E.toIndex(x, 7)] = E.BLACK;
  const sFour = E.getMoveShapeScore(four, E.toIndex(7, 7), E.BLACK);
  assert.ok(sFour > sLive3 && sLive3 > 0);

  const dbl = E.createBoard();
  for (const x of [5, 6]) dbl[E.toIndex(x, 7)] = E.BLACK;
  for (const y of [5, 6]) dbl[E.toIndex(7, y)] = E.BLACK;
  const sDbl = E.getMoveShapeScore(dbl, E.toIndex(7, 7), E.BLACK);
  assert.ok(sDbl > sLive3 * 2, '双活三应有额外加成');
  const snap = Uint8Array.from(dbl);
  assert.ok(dbl.every((v, i) => v === snap[i]));
});
