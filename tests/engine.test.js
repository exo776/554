'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const E = require('../src/engine.js');
const {
  SIZE,
  EMPTY,
  BLACK,
  WHITE,
  createBoard,
  toIndex,
  toXY,
  inBounds,
  cloneBoard,
  otherPlayer,
  isLegal,
  placeStone,
  checkWinAt,
  getGameStatus,
  inspectLine,
  getMaxWindowCount,
  wouldWin,
  getCandidates,
  getImmediateWins,
  getMoveShapeScore,
  countStones,
} = E;

function sorted(indices) {
  return Array.from(indices).sort((a, b) => a - b);
}

function putRow(board, y, xStart, player, length = 1, stepX = 1, stepY = 0) {
  for (let i = 0; i < length; i++) {
    board[toIndex(xStart + i * stepX, y + i * stepY)] = player;
  }
}

function makeFullDrawBoard() {
  const board = createBoard();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      board[toIndex(x, y)] = (x + 2 * y) % 4 < 2 ? BLACK : WHITE;
    }
  }
  return board;
}

test('常量与导出 API 完整，UMD 同时兼容 CommonJS 与浏览器全局', () => {
  assert.equal(SIZE, 15);
  assert.equal(EMPTY, 0);
  assert.equal(BLACK, 1);
  assert.equal(WHITE, 2);

  const fns = [
    'createBoard',
    'toIndex',
    'toXY',
    'inBounds',
    'cloneBoard',
    'otherPlayer',
    'isLegal',
    'placeStone',
    'checkWinAt',
    'getGameStatus',
    'inspectLine',
    'getMaxWindowCount',
    'wouldWin',
    'getCandidates',
    'getImmediateWins',
    'getMoveShapeScore',
    'countStones',
  ];
  for (const name of fns) {
    assert.equal(typeof E[name], 'function', `${name} 应为函数`);
  }

  const code = fs.readFileSync(path.join(__dirname, '../src/engine.js'), 'utf8');
  const sandbox = {};
  vm.runInNewContext(code, sandbox);
  assert.ok(sandbox.GomokuEngine, '浏览器环境应挂载 globalThis.GomokuEngine');
  assert.equal(sandbox.GomokuEngine.SIZE, 15);
  assert.equal(sandbox.GomokuEngine.BLACK, 1);
  assert.equal(typeof sandbox.GomokuEngine.checkWinAt, 'function');
  const browserBoard = sandbox.GomokuEngine.createBoard();
  assert.equal(browserBoard.length, 225);
});

test('createBoard / cloneBoard / toIndex / toXY / inBounds / otherPlayer / countStones', () => {
  const b1 = createBoard();
  const b2 = createBoard();
  assert.ok(b1 instanceof Uint8Array);
  assert.equal(b1.length, 225);
  assert.ok(b1.every((v) => v === EMPTY));
  assert.notEqual(b1, b2);
  assert.equal(countStones(b1), 0);

  assert.equal(toIndex(0, 0), 0);
  assert.equal(toIndex(14, 14), 224);
  assert.equal(toIndex(7, 7), 112);
  assert.equal(toIndex(3, 4), 63);
  assert.deepEqual(toXY(0), { x: 0, y: 0 });
  assert.deepEqual(toXY(224), { x: 14, y: 14 });
  assert.deepEqual(toXY(112), { x: 7, y: 7 });
  for (const idx of [0, 1, 14, 15, 112, 224]) {
    const { x, y } = toXY(idx);
    assert.equal(toIndex(x, y), idx);
  }

  assert.equal(inBounds(0, 0), true);
  assert.equal(inBounds(14, 14), true);
  assert.equal(inBounds(-1, 0), false);
  assert.equal(inBounds(15, 0), false);
  assert.equal(inBounds(0, -1), false);
  assert.equal(inBounds(0, 15), false);
  assert.equal(inBounds(0.5, 1), false);

  assert.equal(otherPlayer(BLACK), WHITE);
  assert.equal(otherPlayer(WHITE), BLACK);

  assert.equal(placeStone(b1, toIndex(2, 3), BLACK), true);
  assert.equal(placeStone(b1, toIndex(4, 5), WHITE), true);
  assert.equal(countStones(b1), 2);

  const copy = cloneBoard(b1);
  assert.ok(copy instanceof Uint8Array);
  assert.equal(copy.length, 225);
  assert.notEqual(copy, b1);
  assert.deepEqual(copy, b1);
  copy[0] = WHITE;
  assert.equal(b1[0], EMPTY);
});

test('isLegal 与 placeStone：非法落子不修改棋盘', () => {
  const board = createBoard();
  assert.equal(isLegal(board, 0), true);
  assert.equal(isLegal(board, 224), true);
  assert.equal(isLegal(board, 112), true);
  for (const bad of [-1, 225, 999, 1.5, NaN, '3', null, undefined]) {
    assert.equal(isLegal(board, bad), false, `index=${String(bad)} 应非法`);
  }

  assert.equal(placeStone(board, 112, BLACK), true);
  assert.equal(board[112], BLACK);
  assert.equal(isLegal(board, 112), false);

  const snapshot = board.slice();
  assert.equal(placeStone(board, 112, BLACK), false);
  assert.equal(placeStone(board, 112, WHITE), false);
  for (const badIndex of [-1, 225, 2.5, NaN]) {
    assert.equal(placeStone(board, badIndex, BLACK), false);
  }
  for (const badPlayer of [0, 3, -1, null, undefined, '1']) {
    assert.equal(placeStone(board, 0, badPlayer), false);
  }
  assert.deepEqual(board, snapshot);
});

test('checkWinAt：横、竖、双斜线获胜与方向完整返回', () => {
  const cases = [
    { coords: [[2, 3], [3, 3], [4, 3], [5, 3], [6, 3]], probe: [4, 3] },
    { coords: [[4, 1], [4, 2], [4, 3], [4, 4], [4, 5]], probe: [4, 3] },
    { coords: [[2, 2], [3, 3], [4, 4], [5, 5], [6, 6]], probe: [4, 4] },
    { coords: [[5, 2], [4, 3], [3, 4], [2, 5], [1, 6]], probe: [3, 4] },
  ];

  for (const { coords, probe } of cases) {
    const board = createBoard();
    const expected = coords.map(([x, y]) => toIndex(x, y));
    for (const idx of expected) board[idx] = BLACK;
    for (const [x, y] of coords) {
      const line = checkWinAt(board, toIndex(x, y), BLACK);
      assert.ok(Array.isArray(line), '获胜应返回索引数组');
      assert.equal(line.length, 5);
      assert.deepEqual(sorted(line), sorted(expected));
    }
    const probeLine = checkWinAt(board, toIndex(probe[0], probe[1]), BLACK);
    assert.deepEqual(sorted(probeLine), sorted(expected));
    assert.equal(checkWinAt(board, toIndex(probe[0], probe[1]), WHITE), null);
  }
});

test('checkWinAt：长连胜利返回完整长连数组，边缘五连有效', () => {
  const board6 = createBoard();
  putRow(board6, 7, 2, BLACK, 6);
  const line6 = checkWinAt(board6, toIndex(4, 7), BLACK);
  assert.equal(line6.length, 6);
  assert.deepEqual(sorted(line6), sorted([2, 3, 4, 5, 6, 7].map((x) => toIndex(x, 7))));

  const board7 = createBoard();
  putRow(board7, 0, 3, BLACK, 7, 0, 1);
  const line7 = checkWinAt(board7, toIndex(3, 0), BLACK);
  assert.equal(line7.length, 7);

  const edgeCases = [
    [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]],
    [[14, 10], [14, 11], [14, 12], [14, 13], [14, 14]],
    [[14, 0], [13, 1], [12, 2], [11, 3], [10, 4]],
    [[0, 10], [1, 11], [2, 12], [3, 13], [4, 14]],
  ];
  for (const coords of edgeCases) {
    const board = createBoard();
    for (const [x, y] of coords) board[toIndex(x, y)] = WHITE;
    const [px, py] = coords[2];
    const line = checkWinAt(board, toIndex(px, py), WHITE);
    assert.equal(line.length, 5);
    assert.deepEqual(sorted(line), sorted(coords.map(([x, y]) => toIndex(x, y))));
  }
});

test('checkWinAt：对手阻断与越界/非法输入安全返回 null', () => {
  const board = createBoard();
  putRow(board, 5, 2, BLACK, 4);
  board[toIndex(1, 5)] = WHITE;
  board[toIndex(6, 5)] = WHITE;
  assert.equal(checkWinAt(board, toIndex(3, 5), BLACK), null);

  assert.equal(checkWinAt(board, toIndex(1, 5), BLACK), null, '白子位置不能算黑棋获胜');
  assert.equal(checkWinAt(board, toIndex(0, 5), BLACK), null, '空格不能算获胜');

  const mixed = createBoard();
  mixed[toIndex(2, 5)] = BLACK;
  mixed[toIndex(3, 5)] = BLACK;
  mixed[toIndex(4, 5)] = WHITE;
  mixed[toIndex(5, 5)] = BLACK;
  mixed[toIndex(6, 5)] = BLACK;
  mixed[toIndex(7, 5)] = BLACK;
  assert.equal(checkWinAt(mixed, toIndex(3, 5), BLACK), null, '中间白子阻断连续同色');

  board[toIndex(6, 5)] = BLACK;
  assert.equal(checkWinAt(board, toIndex(3, 5), BLACK).length, 5, '五连之外的白子不影响五连获胜');

  for (const bad of [-1, 225, 9999, -100, 1.5, NaN, null, undefined]) {
    assert.equal(checkWinAt(board, bad, BLACK), null);
  }
});

test('getGameStatus：进行中、优先判胜、满盘和棋及优先于和棋的获胜', () => {
  const empty = createBoard();
  assert.deepEqual(getGameStatus(empty), { over: false, winner: 0, draw: false, line: [] });

  const winBoard = createBoard();
  putRow(winBoard, 4, 3, WHITE, 5);
  const last = toIndex(5, 4);
  const status = getGameStatus(winBoard, last, WHITE);
  assert.equal(status.over, true);
  assert.equal(status.winner, WHITE);
  assert.equal(status.draw, false);
  assert.deepEqual(sorted(status.line), sorted([3, 4, 5, 6, 7].map((x) => toIndex(x, 4))));

  const nonWinningStatus = getGameStatus(winBoard, toIndex(0, 0), BLACK);
  assert.deepEqual(nonWinningStatus, { over: false, winner: 0, draw: false, line: [] });

  const drawBoard = makeFullDrawBoard();
  for (let i = 0; i < 225; i++) {
    assert.equal(checkWinAt(drawBoard, i, drawBoard[i]), null, `测试棋盘本身不应有连五: ${i}`);
  }
  assert.deepEqual(getGameStatus(drawBoard, 224, drawBoard[224]), {
    over: true,
    winner: 0,
    draw: true,
    line: [],
  });
  assert.deepEqual(getGameStatus(drawBoard), { over: true, winner: 0, draw: true, line: [] });

  const fullWithFive = drawBoard.slice();
  putRow(fullWithFive, 14, 5, BLACK, 5); // 覆盖满盘最后一行 5 格为黑棋，构造最后一手成五的满盘
  const winIndex = toIndex(7, 14);
  assert.ok(checkWinAt(fullWithFive, winIndex, BLACK));
  const fullWin = getGameStatus(fullWithFive, winIndex, BLACK);
  assert.equal(fullWin.over, true);
  assert.equal(fullWin.winner, BLACK);
  assert.equal(fullWin.draw, false);
  assert.ok(fullWin.line.length >= 5);
});

test('inspectLine：四方向计数、左右连续子数、开放端与假设落子语义', () => {
  const board = createBoard();
  putRow(board, 7, 3, BLACK, 2);
  board[toIndex(6, 7)] = WHITE;
  const idx = toIndex(5, 7);
  assert.deepEqual(inspectLine(board, idx, BLACK, 1, 0), {
    count: 3,
    leftRun: 2,
    rightRun: 0,
    openEnds: 1,
  });
  board[toIndex(6, 7)] = EMPTY;
  assert.equal(inspectLine(board, idx, BLACK, 1, 0).openEnds, 2);

  const vBoard = createBoard();
  vBoard[toIndex(6, 4)] = BLACK;
  vBoard[toIndex(6, 5)] = BLACK;
  vBoard[toIndex(6, 7)] = BLACK;
  assert.deepEqual(inspectLine(vBoard, toIndex(6, 6), BLACK, 0, 1), {
    count: 4,
    leftRun: 2,
    rightRun: 1,
    openEnds: 2,
  });
  const topV = createBoard();
  topV[toIndex(0, 0)] = BLACK;
  topV[toIndex(0, 1)] = BLACK;
  const topRes = inspectLine(topV, toIndex(0, 2), BLACK, 0, 1);
  assert.equal(topRes.leftRun, 2);
  assert.equal(topRes.rightRun, 0);
  assert.equal(topRes.count, 3);
  assert.equal(topRes.openEnds, 1, '一侧越界不算开放端');

  const dBoard = createBoard();
  dBoard[toIndex(4, 4)] = BLACK;
  dBoard[toIndex(5, 5)] = BLACK;
  dBoard[toIndex(7, 7)] = BLACK;
  dBoard[toIndex(8, 8)] = BLACK;
  const dRes = inspectLine(dBoard, toIndex(6, 6), BLACK, 1, 1);
  assert.equal(dRes.count, 5);
  assert.equal(dRes.leftRun, 2);
  assert.equal(dRes.rightRun, 2);
  assert.equal(dRes.openEnds, 2);
  dBoard[toIndex(3, 3)] = WHITE;
  assert.equal(inspectLine(dBoard, toIndex(6, 6), BLACK, 1, 1).openEnds, 1);

  const aBoard = createBoard();
  aBoard[toIndex(4, 10)] = BLACK;
  aBoard[toIndex(6, 8)] = BLACK;
  aBoard[toIndex(7, 7)] = BLACK;
  const aRes = inspectLine(aBoard, toIndex(5, 9), BLACK, 1, -1);
  assert.equal(aRes.leftRun, 1);
  assert.equal(aRes.rightRun, 2);
  assert.equal(aRes.count, 4);
  assert.equal(aRes.openEnds, 2);

  const occ = createBoard();
  putRow(occ, 8, 2, BLACK, 2);
  occ[toIndex(4, 8)] = WHITE;
  occ[toIndex(5, 8)] = BLACK;
  const occRes = inspectLine(occ, toIndex(4, 8), BLACK, 1, 0);
  assert.equal(occRes.count, 4, '已有对手子时仍按假设放 player 计算');
  assert.equal(occRes.leftRun, 2);
  assert.equal(occRes.rightRun, 1);
  assert.equal(occ[toIndex(4, 8)], WHITE, 'inspectLine 不得修改棋盘');

  for (const badIdx of [-1, 225, 500]) {
    const r = inspectLine(occ, badIdx, BLACK, 1, 0);
    assert.equal(typeof r.count, 'number');
    assert.equal(r.count >= 1, true);
    assert.ok(Number.isInteger(r.openEnds) && r.openEnds >= 0 && r.openEnds <= 2);
  }
});

test('getMaxWindowCount：窗口最大值、跳四、边缘越界跳过与短对角线兜底', () => {
  const board = createBoard();
  putRow(board, 7, 2, BLACK, 5);
  board[toIndex(4, 7)] = EMPTY; // 1 1 0 1 1 跳四
  assert.equal(getMaxWindowCount(board, toIndex(4, 7), BLACK, 1, 0, 5), 5);
  assert.equal(getMaxWindowCount(board, toIndex(2, 7), BLACK, 1, 0, 5), 4);

  const edge = createBoard();
  putRow(edge, 0, 1, BLACK, 3);
  assert.equal(getMaxWindowCount(edge, toIndex(0, 0), BLACK, 1, 0, 5), 4);
  assert.equal(getMaxWindowCount(edge, toIndex(0, 0), BLACK, 1, 0), 4, '默认 windowSize 为 5');
  assert.equal(getMaxWindowCount(edge, toIndex(0, 0), BLACK, 0, 1, 4), 1);

  const oppWindow = createBoard();
  oppWindow[toIndex(1, 4)] = BLACK;
  oppWindow[toIndex(2, 4)] = WHITE;
  oppWindow[toIndex(3, 4)] = BLACK;
  oppWindow[toIndex(4, 4)] = BLACK;
  assert.equal(getMaxWindowCount(oppWindow, toIndex(0, 4), BLACK, 1, 0, 5), 4);

  const corner = createBoard();
  assert.equal(getMaxWindowCount(corner, toIndex(0, 14), BLACK, 1, 1, 5), 1);
  corner[toIndex(1, 14)] = BLACK;
  const shortDiag = getMaxWindowCount(corner, toIndex(0, 13), BLACK, 1, 1, 5);
  assert.ok(Number.isInteger(shortDiag) && shortDiag >= 1 && shortDiag <= 2, `短对角线合理最大值: ${shortDiag}`);
});

test('wouldWin：非破坏性立即获胜检测', () => {
  const board = createBoard();
  putRow(board, 3, 2, BLACK, 4);
  const snapshot = board.slice();
  assert.equal(wouldWin(board, toIndex(1, 3), BLACK), true);
  assert.equal(wouldWin(board, toIndex(6, 3), BLACK), true);
  assert.equal(wouldWin(board, toIndex(7, 3), BLACK), false);
  assert.equal(wouldWin(board, toIndex(2, 3), BLACK), false, '非空格不能落子');
  assert.equal(wouldWin(board, -1, BLACK), false);
  assert.equal(wouldWin(board, 225, BLACK), false);

  putRow(board, 10, 3, WHITE, 5);
  board[toIndex(5, 10)] = EMPTY; // 白棋 1 1 0 1 1，x=5 为跳四缺口
  const snapshot2 = board.slice();
  assert.equal(wouldWin(board, toIndex(5, 10), WHITE), true, '跳四白棋一手获胜');
  assert.equal(wouldWin(board, toIndex(5, 10), BLACK), false);
  assert.deepEqual(board, snapshot2);
});

test('wouldWin 与 getImmediateWins 均不修改棋盘，结果升序且确定', () => {
  const board = createBoard();
  putRow(board, 2, 3, BLACK, 4); // x=3..6，两端 x=2,7 可胜
  board[toIndex(8, 9)] = BLACK;
  board[toIndex(9, 9)] = BLACK;
  board[toIndex(11, 9)] = BLACK;
  board[toIndex(12, 9)] = BLACK; // x=8,9,_,11,12，gap x=10 可胜
  putRow(board, 12, 2, WHITE, 4);

  const snapshot = board.slice();
  const winsBlack = getImmediateWins(board, BLACK);
  const expectedBlack = sorted([toIndex(2, 2), toIndex(7, 2), toIndex(10, 9)]);
  assert.deepEqual(winsBlack, expectedBlack);
  assert.deepEqual(getImmediateWins(board, BLACK), expectedBlack, '多次调用结果确定');
  assert.deepEqual(getImmediateWins(board, WHITE), [toIndex(1, 12), toIndex(6, 12)]);
  assert.deepEqual(board, snapshot);
  for (const w of winsBlack) assert.equal(wouldWin(board, w, BLACK), true);

  const fullDraw = makeFullDrawBoard();
  assert.deepEqual(getImmediateWins(fullDraw, BLACK), []);
});

test('getCandidates：空盘中心、切比雪夫半径过滤与 (曼哈顿距离, index) 排序', () => {
  const empty = createBoard();
  assert.deepEqual(getCandidates(empty), [112]);
  assert.deepEqual(getCandidates(empty, 5), [112]);

  const centerStone = createBoard();
  centerStone[toIndex(7, 7)] = BLACK;
  assert.deepEqual(getCandidates(centerStone, 1), [97, 111, 113, 127, 96, 98, 126, 128]);

  const cornerStone = createBoard();
  cornerStone[toIndex(0, 0)] = WHITE;
  assert.deepEqual(getCandidates(cornerStone, 1), [16, 1, 15]);
  assert.deepEqual(getCandidates(cornerStone, 2), [32, 17, 31, 2, 16, 30, 1, 15]);

  const twoStones = createBoard();
  twoStones[toIndex(0, 0)] = BLACK;
  twoStones[toIndex(14, 14)] = WHITE;
  const cands = getCandidates(twoStones, 1);
  assert.equal(cands.length, 6);
  assert.ok(!cands.includes(toIndex(0, 0)) && !cands.includes(toIndex(14, 14)));
  for (const idx of cands) {
    const { x, y } = toXY(idx);
    const near = Math.max(Math.abs(x), Math.abs(y)) <= 1 || Math.max(Math.abs(x - 14), Math.abs(y - 14)) <= 1;
    assert.ok(near);
  }

  const fallbackExpected = [];
  for (let i = 0; i < 225; i++) if (i !== toIndex(7, 7)) fallbackExpected.push(i);
  assert.deepEqual(getCandidates(centerStone, 0), fallbackExpected, '候选为空时返回所有空格');

  const full = makeFullDrawBoard();
  assert.deepEqual(getCandidates(full, 2), []);
});

test('getMoveShapeScore：棋形价值层级、非负有限、非破坏性与双活三加成', () => {
  const fiveB = createBoard();
  putRow(fiveB, 7, 3, BLACK, 4);
  const scoreFive = getMoveShapeScore(fiveB, toIndex(7, 7), BLACK);

  const openFourB = createBoard();
  putRow(openFourB, 7, 4, BLACK, 3);
  const scoreOpenFour = getMoveShapeScore(openFourB, toIndex(7, 7), BLACK);

  const rushFourB = createBoard();
  rushFourB[toIndex(3, 7)] = WHITE;
  putRow(rushFourB, 7, 4, BLACK, 3);
  const scoreRushFour = getMoveShapeScore(rushFourB, toIndex(7, 7), BLACK);

  const openThreeB = createBoard();
  putRow(openThreeB, 7, 4, BLACK, 2);
  const scoreOpenThree = getMoveShapeScore(openThreeB, toIndex(6, 7), BLACK);

  const sleepyThreeB = createBoard();
  sleepyThreeB[toIndex(3, 7)] = WHITE;
  putRow(sleepyThreeB, 7, 4, BLACK, 2);
  const scoreSleepyThree = getMoveShapeScore(sleepyThreeB, toIndex(6, 7), BLACK);

  const twoB = createBoard();
  twoB[toIndex(5, 7)] = BLACK;
  const scoreTwo = getMoveShapeScore(twoB, toIndex(6, 7), BLACK);

  const scores = [scoreFive, scoreOpenFour, scoreRushFour, scoreOpenThree, scoreSleepyThree, scoreTwo];
  for (const s of scores) {
    assert.equal(typeof s, 'number');
    assert.ok(Number.isFinite(s) && s >= 0, `分数应为有限非负数: ${s}`);
  }

  assert.ok(scoreFive > scoreOpenFour * 5, `五连(${scoreFive}) 应远高于活四(${scoreOpenFour})`);
  assert.ok(scoreOpenFour > scoreRushFour, `活四(${scoreOpenFour}) 应高于冲四(${scoreRushFour})`);
  assert.ok(scoreOpenFour > scoreOpenThree, `活四(${scoreOpenFour}) 应高于活三(${scoreOpenThree})`);
  assert.ok(scoreOpenThree > scoreSleepyThree, `活三(${scoreOpenThree}) 应高于普通三(${scoreSleepyThree})`);
  assert.ok(scoreOpenThree > scoreTwo, `活三(${scoreOpenThree}) 应高于二(${scoreTwo})`);

  const doubleThreeB = createBoard();
  doubleThreeB[toIndex(5, 7)] = BLACK;
  doubleThreeB[toIndex(6, 7)] = BLACK;
  doubleThreeB[toIndex(7, 5)] = BLACK;
  doubleThreeB[toIndex(7, 6)] = BLACK;
  const center = toIndex(7, 7);
  assert.equal(wouldWin(doubleThreeB, center, BLACK), false);
  const scoreDoubleOpenThree = getMoveShapeScore(doubleThreeB, center, BLACK);

  const scatterB = createBoard();
  scatterB[toIndex(0, 0)] = BLACK;
  const scoreScatter = getMoveShapeScore(scatterB, center, BLACK);
  const scoreEmptyCenter = getMoveShapeScore(createBoard(), center, BLACK);
  assert.ok(scoreDoubleOpenThree > scoreScatter, `双活三(${scoreDoubleOpenThree}) 应高于单子散点(${scoreScatter})`);
  assert.ok(scoreDoubleOpenThree > scoreEmptyCenter);

  const defenseB = createBoard();
  putRow(defenseB, 4, 3, WHITE, 3); // 白棋活三点在 (6,4)
  const defenseScore = getMoveShapeScore(defenseB, toIndex(6, 4), BLACK);
  const ignoreScore = getMoveShapeScore(defenseB, toIndex(6, 12), BLACK);
  assert.ok(defenseScore > ignoreScore, '防守价值应让堵截对手活三的点分数更高');

  const snap = doubleThreeB.slice();
  getMoveShapeScore(doubleThreeB, center, BLACK);
  getMoveShapeScore(doubleThreeB, center, WHITE);
  assert.deepEqual(doubleThreeB, snap, 'getMoveShapeScore 不得修改棋盘');
  for (const badIdx of [-1, 225]) {
    const s = getMoveShapeScore(doubleThreeB, badIdx, BLACK);
    assert.ok(Number.isFinite(s) && s >= 0);
  }
});
