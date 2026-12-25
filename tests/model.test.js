'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { GomokuModel } = require('../src/model.js');
const { extractFeatures } = require('../src/features.js');
const modelData = require('../src/model-data.js');

const ROOT = path.resolve(__dirname, '..');

test('内嵌 base64、.bin 文件与 SHA-256 三者完全一致', () => {
  const bin = fs.readFileSync(path.join(ROOT, 'models', 'gomoku-lite.bin'));
  const fromB64 = Buffer.from(modelData.base64, 'base64');
  assert.ok(fromB64.equals(bin), 'model-data.js base64 解码后应与 models/gomoku-lite.bin 逐字节一致');
  assert.equal(bin.length, modelData.info.quantizedBytes);
  const sha = crypto.createHash('sha256').update(bin).digest('hex');
  assert.equal(sha, modelData.info.sha256);

  const model = GomokuModel.fromBytes(new Uint8Array(bin));
  assert.equal(model.inputSize, 500);
  assert.equal(model.parameterCount, 36289);
  assert.equal(model.byteLength, bin.length);
  assert.equal(model.layers.length, 3);

  const def = GomokuModel.createDefault();
  assert.equal(def.parameterCount, 36289);
});

test('Python 导出的量化权重与特征和 JS 推理逐点对拍一致', () => {
  const fxPath = path.join(ROOT, 'tests', 'fixtures', 'model-fixtures.json');
  const fx = JSON.parse(fs.readFileSync(fxPath, 'utf8'));
  assert.equal(fx.modelSha256, modelData.info.sha256);
  assert.equal(fx.fixtures.length, 12);

  const model = GomokuModel.createDefault();
  let maxFeatErr = 0;
  let maxLogitErr = 0;
  for (const item of fx.fixtures) {
    for (let k = 0; k < item.candidates.length; k++) {
      const f = extractFeatures(new Uint8Array(item.board), item.player, item.candidates[k], item.lastMove);
      for (let i = 0; i < 500; i++) {
        maxFeatErr = Math.max(maxFeatErr, Math.abs(f[i] - item.features[k][i]));
      }
      const logit = model.predictFeatures(f);
      maxLogitErr = Math.max(maxLogitErr, Math.abs(logit - item.logits[k]));
    }
  }
  console.log(`对拍最大特征误差=${maxFeatErr.toExponential(2)}, logits 误差=${maxLogitErr.toExponential(2)}`);
  assert.ok(maxFeatErr < 1e-5, `特征误差过大: ${maxFeatErr}`);
  assert.ok(maxLogitErr < 1e-4, `logits 对拍误差过大: ${maxLogitErr}`);
});

test('scoreCandidates 输出长度与确定性正确', () => {
  const model = GomokuModel.createDefault();
  const b = new Uint8Array(225);
  b[112] = 1; b[113] = 2;
  const cands = [110, 111, 114, 115];
  const s1 = model.scoreCandidates(b, 1, cands, 113);
  const s2 = model.scoreCandidates(b, 1, cands, 113);
  assert.equal(s1.length, cands.length);
  assert.ok(s1.every((v) => Number.isFinite(v)));
  assert.deepEqual(s1, s2);
  assert.deepEqual(model.scoreCandidates(b, 1, [], -1), []);
});
