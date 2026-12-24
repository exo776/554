'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const E = require('../src/engine.js');
const F = require('../src/features.js');
const { GomokuModel } = require('../src/model.js');
const modelAsset = require('../src/model-data.js');

test('内置 JS 模型与导出的 .bin 字节、SHA-256 和元数据完全一致', () => {
  const binPath = path.join(__dirname, '../models/gomoku-lite.bin');
  const bin = fs.readFileSync(binPath);
  const decoded = Buffer.from(modelAsset.base64, 'base64');
  assert.ok(bin.equals(decoded), 'base64 解码后必须与 .bin 逐字节一致');
  assert.equal(modelAsset.info.quantizedBytes, bin.length);
  assert.equal(modelAsset.info.parameterCount, 36289);
  assert.equal(crypto.createHash('sha256').update(bin).digest('hex'), modelAsset.info.sha256);
});

test('JS 与 Python 在 12 组代表性棋盘上的 500 维特征和量化 logits 对拍通过', () => {
  const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/model-fixtures.json'), 'utf8'));
  assert.equal(fixtures.format, 'GML1');
  assert.equal(fixtures.inputSize, 500);
  assert.ok(fixtures.cases.length >= 12);

  const model = GomokuModel.fromBase64(modelAsset.base64);
  assert.equal(model.inputSize, 500);
  assert.equal(model.parameterCount, 36289);
  assert.ok(model.byteLength < 45000, `模型本体应保持小体积，实际 ${model.byteLength} 字节`);

  let checked = 0;
  let maxFeatureError = 0;
  let maxLogitError = 0;
  for (const item of fixtures.cases) {
    const board = Uint8Array.from(item.board);
    const before = board.slice();
    const scores = model.scoreCandidates(board, item.player, item.candidates, item.lastMove);
    assert.deepEqual(board, before, '模型推理不能修改棋盘');

    for (let i = 0; i < item.candidates.length; i++) {
      const idx = item.candidates[i];
      assert.equal(board[idx], 0, '夹具候选点必须是空格');
      const f = F.extractFeatures(board, item.player, idx, item.lastMove);
      assert.equal(f.length, 500);
      for (let k = 0; k < 500; k++) {
        const err = Math.abs(f[k] - item.features[i][k]);
        if (err > maxFeatureError) maxFeatureError = err;
      }
      const logitErr = Math.abs(scores[i] - item.logits[i]);
      if (logitErr > maxLogitError) maxLogitError = logitErr;
      checked++;
    }
  }
  assert.ok(maxFeatureError < 1e-6, `Python/JS 特征最大误差 ${maxFeatureError}`);
  assert.ok(maxLogitError < 1e-4, `Python/JS 量化 logits 最大误差 ${maxLogitError}`);
  console.log(`    对拍样本 ${checked} 个候选：特征最大误差=${maxFeatureError.toExponential(2)}，logit 最大误差=${maxLogitError.toExponential(2)}`);
});
