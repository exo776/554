(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.GomokuEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SIZE = 15;
  const CELL_COUNT = SIZE * SIZE;
  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const CENTER = 7;
  const CENTER_INDEX = CENTER * SIZE + CENTER;
  const DIRECTIONS = [[1, 0], [0, 1], [1, 1], [1, -1]];

  const SCORE_FIVE = 1e6;
  const SCORE_OPEN_FOUR = 100000;
  const SCORE_RUSH_FOUR = 15000;
  const SCORE_OPEN_THREE = 6000;
  const SCORE_RUSH_THREE = 1000;
  const DEFENSE_WEIGHT = 0.85;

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
    return x >= 0 && x < SIZE && y >= 0 && y < SIZE;
  }

  function cloneBoard(board) {
    return new Uint8Array(board);
  }

  function otherPlayer(player) {
    return player === BLACK ? WHITE : BLACK;
  }

  function isLegal(board, index) {
    return Number.isInteger(index) && index >= 0 && index < CELL_COUNT && board[index] === EMPTY;
  }

  function placeStone(board, index, player) {
    if (!isLegal(board, index)) throw new Error('非法落子位置: ' + index);
    if (player !== BLACK && player !== WHITE) throw new Error('非法执子方: ' + player);
    board[index] = player;
    return board;
  }

  // 假想 index 处为 player 时的连线统计（index 本身为空或已为 player 均适用）
  function inspectLine(board, index, player, dx, dy) {
    if (index < 0 || index >= CELL_COUNT) return { count: 0, openEnds: 0, leftOpen: false, rightOpen: false };
    const { x, y } = toXY(index);
    let count = 1;
    let leftOpen = false;
    let rightOpen = false;

    let nx = x + dx;
    let ny = y + dy;
    while (inBounds(nx, ny) && board[toIndex(nx, ny)] === player) {
      count++;
      nx += dx;
      ny += dy;
    }
    if (inBounds(nx, ny) && board[toIndex(nx, ny)] === EMPTY) leftOpen = true;

    nx = x - dx;
    ny = y - dy;
    while (inBounds(nx, ny) && board[toIndex(nx, ny)] === player) {
      count++;
      nx -= dx;
      ny -= dy;
    }
    if (inBounds(nx, ny) && board[toIndex(nx, ny)] === EMPTY) rightOpen = true;

    return {
      count,
      openEnds: (leftOpen ? 1 : 0) + (rightOpen ? 1 : 0),
      leftOpen,
      rightOpen
    };
  }

  // 假想 index 处为 player，在长度 winSize 的窗口中最多能形成的 player 棋子数（跳过含对手/越界的窗口）
  function getMaxWindowCount(board, index, player, dx, dy, winSize = 5) {
    if (index < 0 || index >= CELL_COUNT) return 0;
    const { x, y } = toXY(index);
    const opp = otherPlayer(player);
    let best = 0;
    for (let start = -(winSize - 1); start <= 0; start++) {
      let cnt = 0;
      let blocked = false;
      for (let k = 0; k < winSize; k++) {
        const step = start + k;
        const nx = x + step * dx;
        const ny = y + step * dy;
        if (!inBounds(nx, ny)) {
          blocked = true;
          break;
        }
        const v = board[toIndex(nx, ny)];
        if (v === opp) {
          blocked = true;
          break;
        }
        if (step === 0 || v === player) cnt++;
      }
      if (!blocked && cnt > best) best = cnt;
    }
    return best;
  }

  function checkWinAt(board, index) {
    if (!Number.isInteger(index) || index < 0 || index >= CELL_COUNT) return null;
    const player = board[index];
    if (player !== BLACK && player !== WHITE) return null;
    for (const [dx, dy] of DIRECTIONS) {
      const info = inspectLine(board, index, player, dx, dy);
      if (info.count >= 5) {
        const { x, y } = toXY(index);
        const cells = [];
        let sx = x;
        let sy = y;
        while (inBounds(sx - dx, sy - dy) && board[toIndex(sx - dx, sy - dy)] === player) {
          sx -= dx;
          sy -= dy;
        }
        while (inBounds(sx, sy) && board[toIndex(sx, sy)] === player) {
          cells.push(toIndex(sx, sy));
          sx += dx;
          sy += dy;
        }
        return { player, direction: [dx, dy], line: cells };
      }
    }
    return null;
  }

  function countStones(board) {
    let n = 0;
    for (let i = 0; i < CELL_COUNT; i++) if (board[i] !== EMPTY) n++;
    return n;
  }

  function hasAnyFive(board) {
    for (let i = 0; i < CELL_COUNT; i++) {
      if (board[i] !== EMPTY && checkWinAt(board, i)) return true;
    }
    return false;
  }

  function getGameStatus(board, lastMove = -1) {
    if (lastMove >= 0) {
      const win = checkWinAt(board, lastMove);
      if (win) {
        return { over: true, winner: win.player, reason: 'five', winLine: win.line, line: win.line };
      }
    }
    if (countStones(board) >= CELL_COUNT) {
      return { over: true, winner: EMPTY, reason: 'draw', winLine: null };
    }
    return { over: false, winner: EMPTY, reason: null, winLine: null };
  }

  function wouldWin(board, index, player) {
    if (!isLegal(board, index)) return false;
    board[index] = player;
    const win = checkWinAt(board, index) !== null;
    board[index] = EMPTY;
    return win;
  }

  function getImmediateWins(board, player) {
    const wins = [];
    for (let i = 0; i < CELL_COUNT; i++) {
      if (board[i] === EMPTY && wouldWin(board, i, player)) wins.push(i);
    }
    return wins;
  }

  function lineShapeScore(count, openEnds) {
    if (count >= 5) return SCORE_FIVE;
    if (count === 4) return openEnds === 2 ? SCORE_OPEN_FOUR : openEnds === 1 ? SCORE_RUSH_FOUR : 0;
    if (count === 3) return openEnds === 2 ? SCORE_OPEN_THREE : openEnds === 1 ? SCORE_RUSH_THREE : 0;
    if (count === 2) return openEnds === 2 ? 320 : openEnds === 1 ? 80 : 0;
    if (count === 1) return openEnds === 2 ? 24 : openEnds === 1 ? 6 : 0;
    return 0;
  }

  function getMoveShapeScore(board, index, player) {
    if (!isLegal(board, index)) return -Infinity;
    const opp = otherPlayer(player);
    const off = [];
    const def = [];
    let openThrees = 0;
    let rushFours = 0;
    let openFours = 0;
    for (const [dx, dy] of DIRECTIONS) {
      const a = inspectLine(board, index, player, dx, dy);
      const b = inspectLine(board, index, opp, dx, dy);
      const sa = lineShapeScore(a.count, a.openEnds);
      const sb = lineShapeScore(b.count, b.openEnds);
      off.push(sa);
      def.push(sb);
      if (a.count === 3 && a.openEnds === 2) openThrees++;
      if (a.count === 4 && a.openEnds === 1) rushFours++;
      if (a.count === 4 && a.openEnds === 2) openFours++;
    }
    off.sort((p, q) => q - p);
    def.sort((p, q) => q - p);
    let offense = off[0] + off[1] * 0.6 + off[2] * 0.25 + off[3] * 0.1;
    let defense = def[0] + def[1] * 0.6 + def[2] * 0.25 + def[3] * 0.1;
    if (openThrees >= 2) offense += 18000;
    if (rushFours >= 2 || (rushFours >= 1 && openThrees >= 1)) offense += 36000;
    if (openFours >= 1) offense += 120000;
    const { x, y } = toXY(index);
    const centerBonus = Math.max(0, 14 - (Math.abs(x - CENTER) + Math.abs(y - CENTER))) * 3;
    return offense + defense * DEFENSE_WEIGHT + centerBonus;
  }

  function getCandidates(board, lastMove = -1, radius = 2) {
    let stones = 0;
    const near = new Uint8Array(CELL_COUNT);
    for (let i = 0; i < CELL_COUNT; i++) {
      if (board[i] === EMPTY) continue;
      stones++;
      const { x, y } = toXY(i);
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (inBounds(nx, ny)) near[toIndex(nx, ny)] = 1;
        }
      }
    }
    const out = [];
    if (stones === 0) {
      out.push(CENTER_INDEX);
      return out;
    }
    for (let i = 0; i < CELL_COUNT; i++) {
      if (board[i] === EMPTY && near[i]) out.push(i);
    }
    if (!out.length) {
      for (let i = 0; i < CELL_COUNT; i++) if (board[i] === EMPTY) out.push(i);
    }
    return out;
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
    SCORE_FIVE,
    SCORE_OPEN_FOUR,
    SCORE_RUSH_FOUR,
    SCORE_OPEN_THREE,
    SCORE_RUSH_THREE,
    DEFENSE_WEIGHT,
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
    hasAnyFive
  };
});
