(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.GomokuAI = factory(root.GomokuEngine);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const DIRECTIONS = E.DIRECTIONS;

  const DIFFICULTIES = {
    beginner: {
      id: 'beginner',
      label: '入门',
      subtitle: '模型随性发挥',
      description: '保留一手必胜和单点必堵，其余交给小模型并保留较多探索。',
      temperature: 1.2,
      topK: 10,
      lookahead: false,
    },
    standard: {
      id: 'standard',
      label: '标准',
      subtitle: '小模型主力对弈',
      description: '主要由训练后的小模型决策，带适量变化，并做一手必胜与必堵保护。',
      temperature: 0.55,
      topK: 6,
      lookahead: false,
    },
    hard: {
      id: 'hard',
      label: '挑战',
      subtitle: '模型 + 浅层战术',
      description: '小模型与候选战术搜索共同排序，优先制造双杀并避开对手下一手双威胁。',
      temperature: 0.16,
      topK: 3,
      lookahead: true,
    },
  };

  function now() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  function noMoveResult(reason) {
    return {
      index: -1,
      kind: 'none',
      source: 'none',
      safety: false,
      reason,
      inferenceMs: 0,
      totalMs: 0,
      candidatesEvaluated: 0,
    };
  }

  // 计算在 index 放下 player 后，player 拥有的“一手成五点”个数（最多计到 limit）。
  function countImmediateWinningPointsAfterMove(board, index, player, limit = 2) {
    if (!E.isLegal(board, index) || (player !== E.BLACK && player !== E.WHITE)) return 0;
    const ix = index % E.SIZE;
    const iy = Math.floor(index / E.SIZE);
    const seenX = new Int32Array(32);
    const seenY = new Int32Array(32);
    let seenCount = 0;
    let total = 0;

    for (let d = 0; d < 4; d++) {
      const dx = DIRECTIONS[d][0];
      const dy = DIRECTIONS[d][1];
      for (let s = -4; s <= 0; s++) {
        let count = 0;
        let emptyOff = -99;
        let blocked = false;
        for (let k = 0; k < 5; k++) {
          const step = s + k;
          const x = ix + step * dx;
          const y = iy + step * dy;
          if (!E.inBounds(x, y)) {
            blocked = true;
            break;
          }
          const idx = y * E.SIZE + x;
          if (step === 0 || board[idx] === player) count++;
          else if (board[idx] === E.EMPTY) emptyOff = step;
          else {
            blocked = true;
            break;
          }
        }
        if (!blocked && count === 4 && emptyOff !== -99) {
          const wx = ix + emptyOff * dx;
          const wy = iy + emptyOff * dy;
          let dup = false;
          for (let j = 0; j < seenCount; j++) {
            if (seenX[j] === wx && seenY[j] === wy) { dup = true; break; }
          }
          if (!dup) {
            if (seenCount < 32) {
              seenX[seenCount] = wx;
              seenY[seenCount] = wy;
              seenCount++;
            }
            total++;
            if (total >= limit) return total;
          }
        }
      }
    }
    return total;
  }

  function isGameOverBoard(board, lastMove) {
    if (!board) return true;
    if (E.countStones(board) >= E.CELL_COUNT) return true;
    if (Number.isInteger(lastMove) && lastMove >= 0 && lastMove < E.CELL_COUNT) {
      if (E.getGameStatus(board, lastMove, board[lastMove]).over) return true;
    }
    return E.hasAnyFive(board);
  }

  function chooseBestFromSubset(board, subset, player) {
    let best = subset[0];
    let bestScore = -1;
    for (const idx of subset) {
      const s = E.getMoveShapeScore(board, idx, player);
      if (s > bestScore || (s === bestScore && idx < best)) {
        bestScore = s;
        best = idx;
      }
    }
    return best;
  }

  function heuristicOrder(board, player, candidates) {
    return candidates
      .map((idx) => ({ idx, score: E.getMoveShapeScore(board, idx, player) }))
      .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
      .map((x) => x.idx);
  }

  function chooseMove(board, player, model, options = {}) {
    const t0 = now();
    const difficultyId = DIFFICULTIES[options.difficulty] ? options.difficulty : 'standard';
    const cfg = DIFFICULTIES[difficultyId];
    const rng = typeof options.rng === 'function' ? options.rng : Math.random;
    const lastMove = Number.isInteger(options.lastMove) ? options.lastMove : -1;

    if (isGameOverBoard(board, lastMove)) {
      const r = noMoveResult('对局已结束');
      r.totalMs = now() - t0;
      return r;
    }

    const opp = E.otherPlayer(player);
    const sourceTag = model ? 'model' : 'heuristic-fallback';

    // 1. 一手必胜保护
    const myWins = E.getImmediateWins(board, player);
    if (myWins.length > 0) {
      const chosen = myWins[0];
      return {
        index: chosen,
        kind: 'win',
        source: sourceTag,
        safety: true,
        reason: '一手成五必胜保护',
        inferenceMs: 0,
        totalMs: now() - t0,
        candidatesEvaluated: 0,
      };
    }

    // 2. 对手一手成五封堵保护
    const oppWins = E.getImmediateWins(board, opp);
    if (oppWins.length > 0) {
      const chosen = chooseBestFromSubset(board, oppWins, player);
      return {
        index: chosen,
        kind: 'block',
        source: sourceTag,
        safety: true,
        reason: '封堵对手一手成五',
        inferenceMs: 0,
        totalMs: now() - t0,
        candidatesEvaluated: oppWins.length,
      };
    }

    // 3. 候选集合
    const candidates = E.getCandidates(board, 2);
    if (!candidates.length) {
      const r = noMoveResult('无合法落子点');
      r.totalMs = now() - t0;
      return r;
    }

    const tempOption = options.temperature;
    const explicitTemp = typeof tempOption === 'number' && Number.isFinite(tempOption);

    // 无模型或模型异常 -> 棋形启发兜底
    let modelScores = null;
    let modelFailed = !model || typeof model.scoreCandidates !== 'function';
    if (!modelFailed) {
      const m0 = now();
      try {
        modelScores = model.scoreCandidates(board, player, candidates, lastMove);
      } catch (_) {
        modelFailed = true;
      }
      var modelMs = now() - m0;
    } else {
      var modelMs = 0;
    }

    if (modelFailed || !modelScores) {
      const ordered = heuristicOrder(board, player, candidates);
      return {
        index: ordered[0],
        kind: 'fallback',
        source: 'heuristic-fallback',
        safety: false,
        reason: '模型暂不可用，已切换棋形评估兜底',
        inferenceMs: 0,
        totalMs: now() - t0,
        candidatesEvaluated: candidates.length,
      };
    }

    // temperature = 0：严格按模型 argmax（同分按 candidates 顺序）
    if (explicitTemp && tempOption === 0) {
      let bestIdx = candidates[0];
      let bestScore = modelScores[0];
      for (let i = 1; i < candidates.length; i++) {
        if (modelScores[i] > bestScore) {
          bestScore = modelScores[i];
          bestIdx = candidates[i];
        }
      }
      return {
        index: bestIdx,
        kind: 'model',
        source: 'model',
        safety: false,
        reason: '模型最高分选点（temperature=0）',
        inferenceMs: modelMs,
        totalMs: now() - t0,
        candidatesEvaluated: candidates.length,
      };
    }

    const orderedIndices = candidates.map((_, i) => i).sort((a, b) => modelScores[b] - modelScores[a]);
    let chosenLocal = 0;
    let chosenKind = 'model';

    if (cfg.lookahead) {
      // 挑战档：模型前列候选 + 浅层战术搜索（双杀制造、避开对手下一手强杀/双威胁）
      const poolSize = Math.min(candidates.length, Math.max(10, cfg.topK * 3));
      const pool = orderedIndices.slice(0, poolSize).map((i) => candidates[i]);
      const maxScore = modelScores[orderedIndices[0]];
      let minScore = maxScore;
      for (let i = 0; i < poolSize; i++) minScore = Math.min(minScore, modelScores[orderedIndices[i]]);
      const span = Math.max(0.5, maxScore - minScore);

      let bestVal = -Infinity;
      let bestIdx = pool[0];
      const simBoard = E.cloneBoard(board);
      for (const idx of pool) {
        const mi = candidates.indexOf(idx);
        const modelNorm = (modelScores[mi] - minScore) / span; // 0..1

        // 制造己方双杀威胁（两个及以上一手成五点）
        const winThreats = countImmediateWinningPointsAfterMove(board, idx, player, 3);
        let bonus = 0;
        if (winThreats >= 2) bonus += 1000 + winThreats * 50;

        // 评估对手下一手反击风险
        simBoard[idx] = player;
        const oppImmediateWins = E.getImmediateWins(simBoard, opp).length;
        let oppDoubleThreat = false;
        if (!oppImmediateWins && !winThreats) {
          // 若我方没有持续成五威胁，检查对手能否一手做出双杀（活四或双三冲）
          const oppCands = E.getCandidates(simBoard, 1);
          for (const oc of oppCands) {
            if (countImmediateWinningPointsAfterMove(simBoard, oc, opp, 2) >= 2) {
              oppDoubleThreat = true;
              break;
            }
          }
        }
        simBoard[idx] = E.EMPTY;

        if (oppImmediateWins > 0 && winThreats < 2) bonus -= 500;
        if (oppDoubleThreat) bonus -= 300;
        bonus += Math.log1p(E.getMoveShapeScore(board, idx, player)) * 1.4;

        const val = modelNorm + bonus;
        if (val > bestVal) {
          bestVal = val;
          bestIdx = idx;
          chosenLocal = mi;
        }
      }
      return {
        index: bestIdx,
        kind: 'model',
        source: 'model',
        safety: false,
        reason: '模型 + 浅层战术搜索选点',
        inferenceMs: modelMs,
        totalMs: now() - t0,
        candidatesEvaluated: candidates.length,
      };
    }

    const temperature = explicitTemp ? Math.max(0.01, tempOption) : cfg.temperature;
    const topK = Math.min(orderedIndices.length, Math.max(1, cfg.topK));
    const top = orderedIndices.slice(0, topK);
    const topMax = modelScores[top[0]];
    const weights = top.map((i) => Math.exp((modelScores[i] - topMax) / temperature));
    const sumW = weights.reduce((a, b) => a + b, 0);
    let r = rng() * sumW;
    for (let k = 0; k < top.length; k++) {
      r -= weights[k];
      if (r <= 0) {
        chosenLocal = top[k];
        break;
      }
    }
    if (top.every((v) => v !== chosenLocal)) chosenLocal = top[0];

    return {
      index: candidates[chosenLocal],
      kind: 'model',
      source: 'model',
      safety: false,
      reason: '小模型温度采样选点',
      inferenceMs: modelMs,
      totalMs: now() - t0,
      candidatesEvaluated: candidates.length,
    };
  }

  return {
    DIFFICULTIES,
    chooseMove,
    countImmediateWinningPointsAfterMove,
  };
});
