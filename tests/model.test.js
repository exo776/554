'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const E = require('../src/engine.js');
const F = require('../src/features.js');
const { GomokuModel } = require('../src/model.js');
const modelData = require('../src/model-data.js');

test('内置 JS 模型与导出的 .bin 字节、SHA-256 和元数据完全一致', () => {
  const bin = fs.readFileSync(path.join(__dirname, '../models/gomoku-lite.bin'));
  const sha = crypto.createHash('sha256').update(bin).digest('hex');
  assert.equal(modelData.info.sha256, sha);
  const fromB64 = Buffer.from(modelData.base64, 'base64');
  assert.ok(fromB64.equals(bin));
  assert.equal(modelData.info.parameterCount, 36289);
  assert.ok(bin.length > 35000 && bin.length < 45000, `模型体积应在 37KB 左右，实际 ${bin.length}`);
});

test('Base64 加载、错误二进制拒绝与 scoreCandidates 复用推理', () => {
  const m = GomokuModel.fromBase64(modelData.base64);
  assert.equal(m.inputSize, 500);
  assert.equal(m.byteLength, fs.statSync(path.join(__dirname, '../models/gomoku-lite.bin')).size);
  assert.throws(() => GomokuModel.fromBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])));

  const b = E.createBoard();
  b[112] = E.BLACK;
  b[111] = E.WHITE;
  const cands = E.getCandidates(b, 2).slice(0, 12);
  const s = m.scoreCandidates(b, E.WHITE, cands, 111);
  assert.equal(s.length, cands.length);
  for (let i = 0; i < cands.length; i++) {
    const f = F.extractFeatures(b, E.WHITE, cands[i], 111);
    assert.ok(Math.abs(m.predictFeatures(f) - s[i]) < 1e-5);
  }
});

test('JS 与 Python 在 12 组代表性棋盘上的 500 维特征和量化 logits 对拍通过', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/model-fixtures.json'), 'utf8'));
  assert.equal(fx.modelSha256, modelData.info.sha256);
  assert.equal(fx.cases.length, 12);
  const m = GomokuModel.createDefault();
  let maxFeatErr = 0;
  let maxLogitErr = 0;
  for (const c of fx.cases) {
    const board = Uint8Array.from(c.board);
    const s = m.scoreCandidates(board, c.player, c.candidates, c.lastMove);
    for (let i = 0; i < c.candidates.length; i++) {
      const f = Array.from(F.extractFeatures(board, c.player, c.candidates[i], c.lastMove));
      for (let j = 0; j < 500; j++) maxFeatErr = Math.max(maxFeatErr, Math.abs(f[j] - c.features[i][j]));
      maxLogitErr = Math.max(maxLogitErr, Math.abs(s[i] - c.logits[i]));
    }
  }
  assert.ok(maxFeatErr < 1e-5, `特征对拍误差 ${maxFeatErr}`);
  assert.ok(maxLogitErr < 1e-4, `logits 对拍误差 ${maxLogitErr}`);
  console.log(`    对拍最大特征误差=${maxFeatErr.toExponential(2)}, logits 误差=${maxLogitErr.toExponential(2)}`);
});

test('标准尺寸模型在真实候选集合上推理迅速且输出有限', () => {
  const m = GomokuModel.createDefault();
  const b = E.createBoard();
  [112, 113, 97, 111, 96, 128, 110, 127, 81, 95, 109, 126].forEach((idx, i) => { b[idx] = i % 2 === 0 ? E.BLACK : E.WHITE; });
  const cands = E.getCandidates(b, 2);
  const t0 = performance.now();
  for (let k = 0; k < 20; k++) m.scoreCandidates(b, E.BLACK, cands, 126);
  const avgMs = (performance.now() - t0) / 20;
  const out = m.scoreCandidates(b, E.BLACK, cands, 126);
  assert.ok(Array.from(out).every(Number.isFinite));
  assert.ok(avgMs < 80, `平均推理耗时 ${avgMs.toFixed(2)}ms 应远低于手机可接受阈值`);
});
