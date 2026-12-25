(function (root, factory) {
  let engine, features;
  if (typeof module === 'object' && module.exports) {
    engine = require('./engine.js');
    features = require('./features.js');
    module.exports = factory(engine, features);
  } else {
    engine = root.GomokuEngine;
    features = root.GomokuFeatures;
    root.GomokuAI = factory(engine, features);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E, F) {
  'use strict';

  const DIFFICULTIES = {
    beginner: { label: '入门', temperature: 1.2, topK: 10, lookahead: false },
    standard: { label: '标准', temperature: 0.55, topK: 6, lookahead: false },
    hard: { label: '困难', temperature: 0.16, topK: 3, lookahead: true }
  };

  function nowMs() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  function heuristicScores(board, player, candidates) {
    return candidates.map((idx) => E.getMoveShapeScore(board, idx, player));
  }

  function softmaxSample(items, scores, temperature, topK, rng) {
    const order = scores.map((s, i) => i).sort((a, b) => scores[b] - scores[a] || items[a] - items[b]);
    const k = Math.max(1, Math.min(topK || items.length, items.length));
    const pool = order.slice(0, k);
    const t = Math.max(0.01, temperature || 1);
    const maxS = scores[pool[0]];
    const weights = pool.map((i) => Math.exp((scores[i] - maxS) / t));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = rng() * total;
    for (let p = 0; p < pool.length; p++) {
      r -= weights[p];
      if (r <= 0) return pool[p];
    }
    return pool[pool.length - 1];
  }

  function chooseMove(board, player, model, options = {}) {
    const started = nowMs();
    const difficulty = options.difficulty || 'standard';
    const cfg = DIFFICULTIES[difficulty] || DIFFICULTIES.standard;
    const rng = typeof options.rng === 'function' ? options.rng : Math.random;
    const lastMove = Number.isInteger(options.lastMove) ? options.lastMove : findLastMove(board);
    const opp = E.otherPlayer(player);

    if (E.countStones(board) >= E.CELL_COUNT) {
      return { index: -1, kind: 'draw', safety: false, source: 'none', thinkMs: nowMs() - started };
    }

    // 一手必胜保护
    const wins = E.getImmediateWins(board, player);
    if (wins.length) {
      const idx = pickHighestShape(board, player, wins);
      return { index: idx, kind: 'win', safety: true, source: 'rule-win', thinkMs: nowMs() - started };
    }

    // 对手一手成五必堵保护
    const oppWins = E.getImmediateWins(board, opp);
    if (oppWins.length) {
      const idx = pickHighestShape(board, player, oppWins);
      return { index: idx, kind: 'block', safety: true, source: 'rule-block', thinkMs: nowMs() - started };
    }

    const candidates = E.getCandidates(board, lastMove, 2);
    let modelScores = null;
    let usedModel = false;
    if (model && typeof model.scoreCandidates === 'function') {
      try {
        modelScores = model.scoreCandidates(board, player, candidates, lastMove);
        if (modelScores && modelScores.length === candidates.length && modelScores.every((v) => Number.isFinite(v))) {
          usedModel = true;
        } else {
          modelScores = null;
        }
      } catch (_) {
        modelScores = null;
      }
    }

    if (!usedModel) {
      const hScores = heuristicScores(board, player, candidates);
      let chosen;
      if (options.temperature === 0) {
        chosen = argmaxIndex(hScores);
      } else {
        chosen = softmaxSample(candidates, hScores, options.temperature != null ? options.temperature : 0.8, options.topK || 4, rng);
      }
      const idx = candidates[chosen];
      return {
        index: idx,
        kind: 'fallback',
        safety: false,
        source: 'heuristic-fallback',
        thinkMs: nowMs() - started,
        score: hScores[chosen]
      };
    }

    const explicitZeroTemp = options.temperature === 0;
    const useLookahead = options.lookahead != null ? options.lookahead : Boolean(cfg.lookahead && !explicitZeroTemp);

    if (!useLookahead) {
      let chosen;
      if (explicitZeroTemp) {
        chosen = argmaxIndex(modelScores);
      } else {
        const temp = options.temperature != null ? options.temperature : cfg.temperature;
        const topK = options.topK != null ? options.topK : cfg.topK;
        chosen = softmaxSample(candidates, modelScores, temp, topK, rng);
      }
      const idx = candidates[chosen];
      return {
        index: idx,
        kind: 'move',
        safety: false,
        source: 'model',
        thinkMs: nowMs() - started,
        score: modelScores[chosen],
        topIndices: topIndices(candidates, modelScores, 3)
      };
    }

    // hard 档：模型前 M 名 + 浅层攻防评估（活四/双杀优先，避免送出对手一手胜）
    const mCount = Math.max(10, cfg.topK * 3);
    const ranked = modelScores.map((s, i) => i).sort((a, b) => modelScores[b] - modelScores[a]).slice(0, mCount);
    const mMax = modelScores[ranked[0]];
    const mMin = modelScores[ranked[ranked.length - 1]];
    const span = Math.max(1e-6, mMax - mMin);
    let bestIdx = candidates[ranked[0]];
    let bestScore = -Infinity;
    for (const i of ranked) {
      const idx = candidates[i];
      const next = E.cloneBoard(board);
      next[idx] = player;
      const myWins = E.getImmediateWins(next, player).length;
      const oppAfterWins = E.getImmediateWins(next, opp).length;
      let tactical = 0;
      if (myWins >= 2) tactical += 300000 + myWins * 20000; // 双杀 / 活四
      else if (myWins === 1) tactical += 40000;
      if (oppAfterWins >= 1) tactical -= 900000 * oppAfterWins; // 让对手下一手直接成五，重罚
      const ownShape = E.getMoveShapeScore(board, idx, player);
      const score = tactical + ownShape + ((modelScores[i] - mMin) / span) * 500;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
    return {
      index: bestIdx,
      kind: 'move',
      safety: false,
      source: 'model-lookahead',
      thinkMs: nowMs() - started,
      topIndices: topIndices(candidates, modelScores, 3)
    };
  }

  function pickHighestShape(board, player, indices) {
    let best = indices[0];
    let bestS = -Infinity;
    for (const idx of indices) {
      const s = E.getMoveShapeScore(board, idx, player);
      if (s > bestS) {
        bestS = s;
        best = idx;
      }
    }
    return best;
  }

  function argmaxIndex(scores) {
    let best = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
    return best;
  }

  function topIndices(candidates, scores, n) {
    return scores.map((s, i) => i).sort((a, b) => scores[b] - scores[a]).slice(0, n).map((i) => candidates[i]);
  }

  function findLastMove(board) {
    for (let i = E.CELL_COUNT - 1; i >= 0; i--) if (board[i] !== E.EMPTY) return i;
    return -1;
  }

  return { DIFFICULTIES, chooseMove, heuristicScores };
});
