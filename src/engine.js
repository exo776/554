(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory();
  } else {
    root.GomokuEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SIZE = 15;
  const CELL_COUNT = SIZE * SIZE;
  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const CENTER = 7;
  const CENTER_INDEX = CENTER * SIZE + CENTER;
  const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ];

  const SCORE_FIVE = 1000000;
  const SCORE_OPEN_FOUR = 100000;
  const SCORE_RUSH_FOUR = 15000;
  const SCORE_OPEN_THREE = 6000;
  const SCORE_RUSH_THREE = 1000;
  const DEFENSE_WEIGHT = 0.85;

  const shapeBuf = new Uint8Array(9);

  function isValidIndex(index) {
    return Number.isInteger(index) && index >= 0 && index < CELL_COUNT;
  }

  function createBoard() {
    return new Uint8Array(CELL_COUNT);
  }

  function toIndex(x, y) {
    return y * SIZE + x;
  }

  function toXY(index) {
    return { x: index % SIZE, y: Math.floor(index / SIZE) };
  }

  function inBounds(x, y) {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < SIZE && y >= 0 && y < SIZE;
  }

  function cloneBoard(board) {
    return new Uint8Array(board);
  }

  function otherPlayer(player) {
    return player === BLACK ? WHITE : BLACK;
  }

  function isLegal(board, index) {
    return Boolean(board) && isValidIndex(index) && board[index] === EMPTY;
  }

  function placeStone(board, index, player) {
    if (!isLegal(board, index)) return false;
    if (player !== BLACK && player !== WHITE) return false;
    board[index] = player;
    return true;
  }

  function collectLine(board, index, player, dx, dy) {
    const ix = index % SIZE;
    const iy = Math.floor(index / SIZE);
    const before = [];
    let x = ix - dx;
    let y = iy - dy;
    while (inBounds(x, y)) {
      const idx = y * SIZE + x;
      if (board[idx] !== player) break;
      before.push(idx);
      x -= dx;
      y -= dy;
    }

    const line = [];
    for (let i = before.length - 1; i >= 0; i--) line.push(before[i]);
    line.push(index);

    x = ix + dx;
    y = iy + dy;
    while (inBounds(x, y)) {
      const idx = y * SIZE + x;
      if (board[idx] !== player) break;
      line.push(idx);
      x += dx;
      y += dy;
    }
    return line;
  }

  function checkWinAt(board, index, player) {
    if (!board || !isValidIndex(index)) return null;
    if (player !== BLACK && player !== WHITE) return null;
    if (board[index] !== player) return null;

    for (let d = 0; d < DIRECTIONS.length; d++) {
      const dx = DIRECTIONS[d][0];
      const dy = DIRECTIONS[d][1];
      const line = collectLine(board, index, player, dx, dy);
      if (line.length >= 5) return line;
    }
    return null;
  }

  function countStones(board) {
    if (!board) return 0;
    let count = 0;
    for (let i = 0; i < CELL_COUNT; i++) {
      if (board[i] !== EMPTY) count++;
    }
    return count;
  }

  function getGameStatus(board, lastIndex = -1, lastPlayer = 0) {
    if (isValidIndex(lastIndex)) {
      let player = lastPlayer;
      if (player !== BLACK && player !== WHITE) {
        player = board ? board[lastIndex] : EMPTY;
      }
      const line = checkWinAt(board, lastIndex, player);
      if (line) {
        return { over: true, winner: player, draw: false, line };
      }
    }
    if (countStones(board) === CELL_COUNT) {
      return { over: true, winner: 0, draw: true, line: [] };
    }
    return { over: false, winner: 0, draw: false, line: [] };
  }

  function inspectLine(board, index, player, dx, dy) {
    const ix = index % SIZE;
    const iy = Math.floor(index / SIZE);

    if (dx === 0 && dy === 0) {
      return { count: 1, leftRun: 0, rightRun: 0, openEnds: 0 };
    }

    let leftRun = 0;
    let lx = ix - dx;
    let ly = iy - dy;
    while (inBounds(lx, ly) && board[ly * SIZE + lx] === player) {
      leftRun++;
      lx -= dx;
      ly -= dy;
    }

    let rightRun = 0;
    let rx = ix + dx;
    let ry = iy + dy;
    while (inBounds(rx, ry) && board[ry * SIZE + rx] === player) {
      rightRun++;
      rx += dx;
      ry += dy;
    }

    let openEnds = 0;
    const leftEndX = ix - (leftRun + 1) * dx;
    const leftEndY = iy - (leftRun + 1) * dy;
    if (inBounds(leftEndX, leftEndY) && board[leftEndY * SIZE + leftEndX] === EMPTY) {
      openEnds++;
    }
    const rightEndX = ix + (rightRun + 1) * dx;
    const rightEndY = iy + (rightRun + 1) * dy;
    if (inBounds(rightEndX, rightEndY) && board[rightEndY * SIZE + rightEndX] === EMPTY) {
      openEnds++;
    }

    return {
      count: leftRun + 1 + rightRun,
      leftRun,
      rightRun,
      openEnds,
    };
  }

  function getMaxWindowCount(board, index, player, dx, dy, windowSize = 5) {
    const w = Number.isInteger(windowSize) && windowSize > 0 ? windowSize : 5;
    const ix = index % SIZE;
    const iy = Math.floor(index / SIZE);
    let foundFull = false;
    let bestFull = 0;
    let bestPartial = 0;

    for (let start = -(w - 1); start <= 0; start++) {
      let full = true;
      let count = 0;
      for (let k = 0; k < w; k++) {
        const step = start + k;
        const x = ix + step * dx;
        const y = iy + step * dy;
        if (!inBounds(x, y)) {
          full = false;
          continue;
        }
        if (step === 0 || board[y * SIZE + x] === player) count++;
      }
      if (full) {
        foundFull = true;
        if (count > bestFull) bestFull = count;
      } else if (count > bestPartial) {
        bestPartial = count;
      }
    }

    return foundFull ? bestFull : bestPartial;
  }

  function wouldWin(board, index, player) {
    if (!isLegal(board, index)) return false;
    if (player !== BLACK && player !== WHITE) return false;
    for (let d = 0; d < DIRECTIONS.length; d++) {
      const dx = DIRECTIONS[d][0];
      const dy = DIRECTIONS[d][1];
      if (inspectLine(board, index, player, dx, dy).count >= 5) return true;
    }
    return false;
  }

  function getCandidates(board, radius = 2) {
    let hasStone = false;
    for (let i = 0; i < CELL_COUNT; i++) {
      if (board[i] !== EMPTY) {
        hasStone = true;
        break;
      }
    }
    if (!hasStone) return [CENTER_INDEX];

    const marks = new Uint8Array(CELL_COUNT);
    const r = Math.floor(radius);
    if (r >= 0) {
      for (let i = 0; i < CELL_COUNT; i++) {
        if (board[i] === EMPTY) continue;
        const cx = i % SIZE;
        const cy = Math.floor(i / SIZE);
        const x0 = Math.max(0, cx - r);
        const x1 = Math.min(SIZE - 1, cx + r);
        const y0 = Math.max(0, cy - r);
        const y1 = Math.min(SIZE - 1, cy + r);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const idx = y * SIZE + x;
            if (board[idx] === EMPTY) marks[idx] = 1;
          }
        }
      }
    }

    const candidates = [];
    for (let i = 0; i < CELL_COUNT; i++) {
      if (marks[i] && board[i] === EMPTY) candidates.push(i);
    }

    if (candidates.length === 0) {
      for (let i = 0; i < CELL_COUNT; i++) {
        if (board[i] === EMPTY) candidates.push(i);
      }
      return candidates;
    }

    candidates.sort((a, b) => {
      const da = Math.abs((a % SIZE) - CENTER) + Math.abs(Math.floor(a / SIZE) - CENTER);
      const db = Math.abs((b % SIZE) - CENTER) + Math.abs(Math.floor(b / SIZE) - CENTER);
      return da !== db ? da - db : a - b;
    });
    return candidates;
  }

  function getImmediateWins(board, player) {
    const wins = [];
    if (!board) return wins;
    for (let i = 0; i < CELL_COUNT; i++) {
      if (board[i] === EMPTY && wouldWin(board, i, player)) wins.push(i);
    }
    return wins;
  }

  function scanWindows(buf) {
    let mask = 0;
    let bestP = 0;
    for (let s = 0; s <= 4; s++) {
      let p = 0;
      let emptyPos = -1;
      let blocked = false;
      for (let j = s; j < s + 5; j++) {
        const v = buf[j];
        if (v === 2) {
          blocked = true;
          break;
        }
        if (v === 1) p++;
        else emptyPos = j;
      }
      if (blocked) continue;
      if (p > bestP) bestP = p;
      if (p === 5) return -1;
      if (p === 4) mask |= 1 << emptyPos;
    }

    let winPoints = 0;
    while (mask !== 0) {
      mask &= mask - 1;
      winPoints++;
    }
    return winPoints | (bestP << 8);
  }

  function directionScore(board, ix, iy, player, dx, dy) {
    for (let i = 0; i < 9; i++) {
      const off = i - 4;
      if (off === 0) {
        shapeBuf[i] = 1;
        continue;
      }
      const x = ix + off * dx;
      const y = iy + off * dy;
      if (!inBounds(x, y)) {
        shapeBuf[i] = 2;
        continue;
      }
      const v = board[y * SIZE + x];
      shapeBuf[i] = v === player ? 1 : v === EMPTY ? 0 : 2;
    }

    const code = scanWindows(shapeBuf);
    if (code === -1) return SCORE_FIVE;
    const winPoints = code & 255;
    const bestP = (code >>> 8) & 255;

    if (winPoints >= 2) return SCORE_OPEN_FOUR;
    if (winPoints === 1) return SCORE_RUSH_FOUR;

    if (bestP >= 3) {
      for (let t = 0; t < 9; t++) {
        if (shapeBuf[t] !== 0) continue;
        shapeBuf[t] = 1;
        const next = scanWindows(shapeBuf);
        shapeBuf[t] = 0;
        if (next !== -1 && (next & 255) >= 2) return SCORE_OPEN_THREE;
      }
      return SCORE_RUSH_THREE;
    }

    let lRun = 0;
    let rRun = 0;
    for (let i = 3; i >= 0 && shapeBuf[i] === 1; i--) lRun++;
    for (let i = 5; i < 9 && shapeBuf[i] === 1; i++) rRun++;
    const leftPos = 3 - lRun;
    const rightPos = 5 + rRun;
    const leftOpen = leftPos >= 0 && shapeBuf[leftPos] === 0 ? 1 : 0;
    const rightOpen = rightPos < 9 && shapeBuf[rightPos] === 0 ? 1 : 0;
    const openEnds = leftOpen + rightOpen;

    if (bestP === 2) return openEnds === 2 ? 42 : 14;
    return openEnds === 2 ? 8 : 2;
  }

  function getMoveShapeScore(board, index, player) {
    if (!E_isUsableBoard(board) || !isValidIndex(index)) return 0;
    const x = index % SIZE;
    const y = Math.floor(index / SIZE);
    const opp = otherPlayer(player);
    const atk = [];
    const def = [];
    for (let d = 0; d < DIRECTIONS.length; d++) {
      const dx = DIRECTIONS[d][0];
      const dy = DIRECTIONS[d][1];
      atk.push(directionScore(board, x, y, player, dx, dy));
      def.push(directionScore(board, x, y, opp, dx, dy));
    }
    atk.sort((a, b) => b - a);
    def.sort((a, b) => b - a);

    let attack = atk[0] + atk[1] * 0.9 + atk[2] * 0.7 + atk[3] * 0.5;
    if (atk[0] >= SCORE_OPEN_THREE && atk[1] >= SCORE_OPEN_THREE) attack += 8000;
    let defense = def[0] + def[1] * 0.8 + def[2] * 0.5 + def[3] * 0.3;
    if (def[0] >= SCORE_OPEN_THREE && def[1] >= SCORE_OPEN_THREE) defense += 5000;

    const total = attack + defense * DEFENSE_WEIGHT;
    return Number.isFinite(total) && total > 0 ? Math.round(total) : 0;
  }

  function E_isUsableBoard(board) {
    return Boolean(board) && board.length === CELL_COUNT;
  }

  function hasAnyFive(board) {
    for (let i = 0; i < CELL_COUNT; i++) {
      const v = board[i];
      if (v === EMPTY) continue;
      const x = i % SIZE;
      const y = Math.floor(i / SIZE);
      for (let d = 0; d < DIRECTIONS.length; d++) {
        const dx = DIRECTIONS[d][0];
        const dy = DIRECTIONS[d][1];
        if (!inBounds(x - dx, y - dy)) {
          let count = 1;
          let nx = x + dx;
          let ny = y + dy;
          while (inBounds(nx, ny) && board[ny * SIZE + nx] === v) {
            count++;
            nx += dx;
            ny += dy;
          }
          if (count >= 5) return true;
        }
      }
    }
    return false;
  }

  return {
    SIZE,
    CELL_COUNT,
    EMPTY,
    BLACK,
    WHITE,
    CENTER,
    CENTER_INDEX,
    DIRECTIONS,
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
    hasAnyFive,
  };
});
