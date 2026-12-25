(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.GomokuFeatures = factory(root.GomokuEngine);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const WINDOW_RADIUS = 5;
  const WINDOW_SIDE = WINDOW_RADIUS * 2 + 1; // 11
  const PLANE_AREA = WINDOW_SIDE * WINDOW_SIDE; // 121
  const PLANE_COUNT = 4; // 己方、对手、越界阻挡、上一手
  const PLANE_FEATURES = PLANE_AREA * PLANE_COUNT; // 484
  const EXTRA_FEATURES = 16; // 4 个方向 × 4 个统计量
  const FEATURE_SIZE = PLANE_FEATURES + EXTRA_FEATURES; // 500
  const DIRS = E.DIRECTIONS;

  function extractFeatures(board, player, index, lastMove = -1, out) {
    const feat = out && out.length === FEATURE_SIZE ? out : new Float32Array(FEATURE_SIZE);
    feat.fill(0);
    const opp = E.otherPlayer(player);
    const cx = index % E.SIZE;
    const cy = Math.floor(index / E.SIZE);

    const pOwn = 0;
    const pOpp = PLANE_AREA;
    const pWall = PLANE_AREA * 2;
    const pLast = PLANE_AREA * 3;

    for (let dy = -WINDOW_RADIUS; dy <= WINDOW_RADIUS; dy++) {
      const y = cy + dy;
      const rowOff = (dy + WINDOW_RADIUS) * WINDOW_SIDE + WINDOW_RADIUS;
      for (let dx = -WINDOW_RADIUS; dx <= WINDOW_RADIUS; dx++) {
        const x = cx + dx;
        const cellOff = rowOff + dx;
        if (!E.inBounds(x, y)) {
          feat[pWall + cellOff] = 1;
          continue;
        }
        const idx = y * E.SIZE + x;
        const v = board[idx];
        if (v === player) feat[pOwn + cellOff] = 1;
        else if (v === opp) feat[pOpp + cellOff] = 1;
        if (idx === lastMove) feat[pLast + cellOff] = 1;
      }
    }

    for (let d = 0; d < 4; d++) {
      const dx = DIRS[d][0];
      const dy = DIRS[d][1];
      const info = E.inspectLine(board, index, player, dx, dy);
      const base = PLANE_FEATURES + d * 4;
      feat[base] = info.count / 5;
      feat[base + 1] = info.openEnds / 2;
      feat[base + 2] = E.getMaxWindowCount(board, index, player, dx, dy, 5) / 5;
      feat[base + 3] = E.getMaxWindowCount(board, index, opp, dx, dy, 5) / 5;
    }

    return feat;
  }

  return { extractFeatures, FEATURE_SIZE, PLANE_FEATURES, WINDOW_RADIUS };
});
