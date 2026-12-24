(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.GomokuAI = factory(root.GomokuEngine);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ];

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

  // 计算在 index 放下 player 后，player 在棋盘上拥有的“一手成五点”个数（最多数到 limit）。
  // 新形成的五连必经过新落下的 index，因此只需扫描经过中心的 9 格局部线段。
  function countImmediateWinningPointsAfterMove(board, index, player, limit = 2) {
    if (!E.isLegal(board, index) || (player !== E.BLACK && player !== E.WHITE)) return 0;
    const ix = index % E.SIZE;
    const iy = Math.floor(index / E.SIZE);
    const winSquares = [];

    for (let d = 0; d < DIRECTIONS.length; d++) {
      const dx = DIRECTIONS[d][0];
      const dy = DIRECTIONS[d][1];
      const buf = [0, 0, 0, 0, 1, 0, 0, 0, 0];
      for (let i = 0; i < 9; i++) {
        const off = i - 4;
        if (off === 0) continue;
        const x = ix + off * dx;
        const y = iy + off * dy;
        if (x < 0 || x >= E.SIZE || y < 0 || y >= E.SIZE) buf[i] = 2;
        else {
          const v = board[y * E.SIZE + x];
          buf[i] = v === player ? 1 : v === E.EMPTY ? 0 : 2;
        }
      }

      for (let s = 0; s <= 4; s++) {
        let stones = 0;
        let zeroPos = -1;
        let blocked = false;
        for (let j = s; j < s + 5; j++) {
          if (buf[j] === 2) {
            blocked = true;
            break;
          }
          if (buf[j] === 1) stones++;
          else zeroPos = j;
        }
        if (blocked || stones !== 4 || zeroPos < 0) continue;
        const step = zeroPos - 4;
        const winIndex = (iy + step * dy) * E.SIZE + (ix + step * dx);
        if (!winSquares.includes(winIndex)) {
          winSquares.push(winIndex);
          if (winSquares.length >= limit) return winSquares.length;
        }
      }
    }
    return winSquares.length;
  }

  function rankIndices(indices, values) {
    return indices.slice().sort((a, b) => {
      const diff = values[b] - values[a];
      return Number.isFinite(diff) && diff !== 0 ? diff : a - b;
    });
  }

  function pickFromScores(ranked, scoresByCandidate, temperature, topK, rng) {
    const pool = ranked.slice(0, Math.max(1, Math.min(topK, ranked.length)));
    if (temperature <= 1e-6 || pool.length === 1) return pool[0];

    let maxLogit = -Infinity;
    for (const idx of pool) {
      const v = scoresByCandidate[idx];
      if (v > maxLogit) maxLogit = v;
    }
    const weights = pool.map((idx) => Math.exp(Math.max(-60, (scoresByCandidate[idx] - maxLogit) / temperature)));
    const sum = weights.reduce((a, b) => a + b, 0);
    const sample = Math.min(0.999999999999, Math.max(0, Number(rng()) || 0)) * sum;
    let cumulative = 0;
    for (let i = 0; i < pool.length; i++) {
      cumulative += weights[i];
      if (sample <= cumulative) return pool[i];
    }
    return pool[0];
  }

  function scoreWithModel(board, player, candidates, lastMove, model) {
    const start = now();
    const scores = model.scoreCandidates(board, player, candidates, lastMove);
    const inferenceMs = Math.max(0, now() - start);
    if (!scores || scores.length !== candidates.length) throw new Error('模型返回的分数数量不正确');
    const byCandidate = new Float64Array(225).fill(-1e9);
    for (let i = 0; i < candidates.length; i++) {
      const value = Number(scores[i]);
      if (!Number.isFinite(value)) throw new Error('模型输出了非有限分数');
      byCandidate[candidates[i]] = value;
    }
    return { byCandidate, inferenceMs, modelUsed: true };
  }

  function heuristicScores(board, player, candidates) {
    const byCandidate = new Float64Array(225).fill(-1e9);
    for (const idx of candidates) byCandidate[idx] = E.getMoveShapeScore(board, idx, player) / 8000;
    return byCandidate;
  }

  function hardRank(board, player, candidates, modelScores) {
    const opp = E.otherPlayer(player);
    const modelTop = rankIndices(candidates, modelScores).slice(0, 14);
    const shapeScores = new Float64Array(225);
    for (const idx of candidates) shapeScores[idx] = E.getMoveShapeScore(board, idx, player);
    const shapeTop = rankIndices(candidates, shapeScores).slice(0, 10);
    const shortlist = [];
    for (const idx of modelTop.concat(shapeTop)) {
      if (!shortlist.includes(idx)) shortlist.push(idx);
    }

    let mean = 0;
    for (const idx of shortlist) mean += modelScores[idx];
    mean /= Math.max(1, shortlist.length);
    let variance = 0;
    for (const idx of shortlist) variance += (modelScores[idx] - mean) ** 2;
    const std = Math.max(0.35, Math.sqrt(variance / Math.max(1, shortlist.length)));

    const combined = new Float64Array(225).fill(-1e12);
    for (const idx of shortlist) {
      const ownShape = shapeScores[idx];
      const threatWins = countImmediateWinningPointsAfterMove(board, idx, player, 2);
      const forcedBonus = threatWins >= 2 ? 140000 : 0;

      board[idx] = player;
      const opponentCandidates = E.getCandidates(board, 1);
      const oppPrelim = opponentCandidates
        .map((c) => ({ index: c, score: E.getMoveShapeScore(board, c, opp) }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, 10);

      let opponentRisk = 0;
      for (const item of oppPrelim) {
        const oppWinPoints = countImmediateWinningPointsAfterMove(board, item.index, opp, 2);
        const threatPenalty = oppWinPoints >= 2 ? 65000 : oppWinPoints === 1 ? 5500 : 0;
        const risk = threatPenalty + Math.min(120000, item.score) * 0.16;
        if (risk > opponentRisk) opponentRisk = risk;
      }
      board[idx] = E.EMPTY;

      const z = (modelScores[idx] - mean) / std;
      combined[idx] = z * 4200 + Math.min(180000, ownShape) * 0.35 + forcedBonus - opponentRisk;
    }

    return { ranked: shortlist.sort((a, b) => combined[b] - combined[a] || a - b), combined };
  }

  function pickByUtility(ranked, utilities, temperature, topK, rng) {
    const pool = ranked.slice(0, Math.max(1, Math.min(topK, ranked.length)));
    if (temperature <= 1e-6 || pool.length === 1) return pool[0];
    const maxValue = utilities[pool[0]];
    const weights = pool.map((idx) => Math.exp(Math.max(-60, (utilities[idx] - maxValue) / temperature)));
    const sum = weights.reduce((a, b) => a + b, 0);
    const sample = Math.min(0.999999999999, Math.max(0, Number(rng()) || 0)) * sum;
    let cumulative = 0;
    for (let i = 0; i < pool.length; i++) {
      cumulative += weights[i];
      if (sample <= cumulative) return pool[i];
    }
    return pool[0];
  }

  function chooseMove(board, player, model, options = {}) {
    const totalStart = now();
    const difficulty = DIFFICULTIES[options.difficulty] || DIFFICULTIES.standard;
    const rng = typeof options.rng === 'function' ? options.rng : Math.random;
    const temperature = options.temperature !== undefined ? Number(options.temperature) : difficulty.temperature;
    const lastMove = Number.isInteger(options.lastMove) ? options.lastMove : -1;

    if (!board || player !== E.BLACK && player !== E.WHITE) return noMoveResult('非法行棋方');
    if (lastMove >= 0 && lastMove < 225 && E.getGameStatus(board, lastMove, board[lastMove]).over) {
      return noMoveResult('棋局已结束');
    }
    if (E.countStones(board) >= E.SIZE * E.SIZE) return noMoveResult('棋盘已满，和棋');

    const ownWins = E.getImmediateWins(board, player);
    const opponentWins = E.getImmediateWins(board, E.otherPlayer(player));
    const urgent = ownWins.length ? ownWins : opponentWins;
    const urgentKind = ownWins.length ? 'win' : 'block';

    if (urgent.length) {
      let chosen = urgent[0];
      let modelUsed = false;
      let inferenceMs = 0;
      if (model && typeof model.scoreCandidates === 'function') {
        try {
          const scored = scoreWithModel(board, player, urgent, lastMove, model);
          inferenceMs = scored.inferenceMs;
          modelUsed = true;
          const ranked = rankIndices(urgent, scored.byCandidate);
          chosen = ranked[0];
        } catch (_) {
          chosen = urgent[0];
        }
      }
      return {
        index: chosen,
        kind: urgentKind,
        source: modelUsed ? 'model' : 'heuristic-fallback',
        safety: true,
        reason: urgentKind === 'win' ? '小模型完成一手成五' : urgent.length > 1 ? '对手多点成五，优先封堵' : '对手即将成五，立即封堵',
        inferenceMs,
        totalMs: Math.max(0, now() - totalStart),
        candidatesEvaluated: urgent.length,
      };
    }

    const candidates = E.getCandidates(board, 2).filter((idx) => E.isLegal(board, idx));
    if (!candidates.length) return noMoveResult('没有可落子的空格');

    let byCandidate = null;
    let inferenceMs = 0;
    let modelUsed = false;
    if (model && typeof model.scoreCandidates === 'function') {
      try {
        const scored = scoreWithModel(board, player, candidates, lastMove, model);
        byCandidate = scored.byCandidate;
        inferenceMs = scored.inferenceMs;
        modelUsed = true;
      } catch (_) {
        modelUsed = false;
      }
    }

    if (!modelUsed) {
      byCandidate = heuristicScores(board, player, candidates);
      const ranked = rankIndices(candidates, byCandidate);
      return {
        index: pickFromScores(ranked, byCandidate, temperature, difficulty.topK, rng),
        kind: 'fallback',
        source: 'heuristic-fallback',
        safety: false,
        reason: '模型暂不可用，已切换棋形评估兜底',
        inferenceMs,
        totalMs: Math.max(0, now() - totalStart),
        candidatesEvaluated: candidates.length,
      };
    }

    let index;
    if (difficulty.lookahead) {
      const hard = hardRank(board, player, candidates, byCandidate);
      index = pickByUtility(hard.ranked, hard.combined, temperature * 12000, 3, rng);
    } else {
      const ranked = rankIndices(candidates, byCandidate);
      index = pickFromScores(ranked, byCandidate, temperature, difficulty.topK, rng);
    }

    return {
      index,
      kind: 'model',
      source: 'model',
      safety: false,
      reason: difficulty.lookahead ? '结合模型判断与战术风险落子' : '小模型策略网络落子',
      inferenceMs,
      totalMs: Math.max(0, now() - totalStart),
      candidatesEvaluated: candidates.length,
    };
  }

  return {
    DIFFICULTIES,
    countImmediateWinningPointsAfterMove,
    chooseMove,
  };
});
