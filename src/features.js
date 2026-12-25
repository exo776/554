(function (root, factory) {
  const engine = typeof module === 'object' && module.exports ? require('./engine.js') : root.GomokuEngine;
  const api = factory(engine);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.GomokuFeatures = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const WINDOW_RADIUS = 5;
  const PATCH = WINDOW_RADIUS * 2 + 1; // 11
  const PLANE_SIZE = PATCH * PATCH; // 121
  const PLANE_FEATURES = PLANE_SIZE * 4; // 484
  const EXTRA_FEATURES = 16;
  const FEATURE_SIZE = PLANE_FEATURES + EXTRA_FEATURES; // 500

  function extractFeatures(board, player, index, lastMove = -1, out) {
    const feat = out || new Float32Array(FEATURE_SIZE);
    feat.fill(0);
    const opp = E.otherPlayer(player);
    const cx = index % E.SIZE;
    const cy = Math.floor(index / E.SIZE);

    for (let dy = -WINDOW_RADIUS; dy <= WINDOW_RADIUS; dy++) {
      for (let dx = -WINDOW_RADIUS; dx <= WINDOW_RADIUS; dx++) {
        const pos = (dy + WINDOW_RADIUS) * PATCH + (dx + WINDOW_RADIUS);
        const nx = cx + dx;
        const ny = cy + dy;
        if (!E.inBounds(nx, ny)) {
          feat[PLANE_SIZE * 2 + pos] = 1;
        } else {
          const idx = ny * E.SIZE + nx;
          const v = board[idx];
          if (v === player) feat[pos] = 1;
          else if (v === opp) feat[PLANE_SIZE + pos] = 1;
          if (idx === lastMove) feat[PLANE_SIZE * 3 + pos] = 1;
        }
      }
    }

    for (let d = 0; d < E.DIRECTIONS.length; d++) {
      const [dx, dy] = E.DIRECTIONS[d];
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
