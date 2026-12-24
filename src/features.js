(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.GomokuFeatures = factory(root.GomokuEngine);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const INPUT_SIZE = 500;
  const PATCH_RADIUS = 5;
  const PATCH_SIZE = 11;
  const PATCH_PLANE = PATCH_SIZE * PATCH_SIZE;
  const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ];

  function extractFeatures(board, player, index, lastMove = -1, out) {
    const target = out || new Float32Array(INPUT_SIZE);
    target.fill(0);

    const cx = index % E.SIZE;
    const cy = Math.floor(index / E.SIZE);
    const opp = E.otherPlayer(player);
    const lm = Number.isInteger(lastMove) && lastMove >= 0 && lastMove < 225 ? lastMove : -1;

    for (let dy = -PATCH_RADIUS; dy <= PATCH_RADIUS; dy++) {
      const by = cy + dy;
      const rowInBounds = by >= 0 && by < E.SIZE;
      for (let dx = -PATCH_RADIUS; dx <= PATCH_RADIUS; dx++) {
        const bx = cx + dx;
        const cell = (dy + PATCH_RADIUS) * PATCH_SIZE + (dx + PATCH_RADIUS);
        if (!rowInBounds || bx < 0 || bx >= E.SIZE) {
          target[2 * PATCH_PLANE + cell] = 1;
          continue;
        }
        const flat = by * E.SIZE + bx;
        const value = board[flat];
        if (value === player) target[cell] = 1;
        else if (value === opp) target[PATCH_PLANE + cell] = 1;
        if (flat === lm) target[3 * PATCH_PLANE + cell] = 1;
      }
    }

    const stones = E.countStones(board);
    target[484] = stones / 225;
    target[485] = 1 - (Math.abs(cx - 7) + Math.abs(cy - 7)) / 14;

    let ownNear = 0;
    let oppNear = 0;
    let validNear = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx >= E.SIZE || ny < 0 || ny >= E.SIZE) continue;
        validNear++;
        const v = board[ny * E.SIZE + nx];
        if (v === player) ownNear++;
        else if (v === opp) oppNear++;
      }
    }
    const denom = Math.max(1, validNear);
    target[486] = ownNear / denom;
    target[487] = oppNear / denom;

    for (let d = 0; d < DIRECTIONS.length; d++) {
      const dx = DIRECTIONS[d][0];
      const dy = DIRECTIONS[d][1];
      const line = E.inspectLine(board, index, player, dx, dy);
      target[488 + d] = line.count / 9;
      target[492 + d] = line.openEnds / 2;
      target[496 + d] = E.getMaxWindowCount(board, index, player, dx, dy, 5) / 5;
    }
    return target;
  }

  return {
    INPUT_SIZE,
    PATCH_RADIUS,
    PATCH_SIZE,
    DIRECTIONS,
    extractFeatures,
  };
});
