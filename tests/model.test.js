'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const E = require('../src/engine.js');
const F = require('../src/features.js');
const { GomokuModel } = require('../src/model.js');

function packTestModel(layers, extraHeader = {}) {
  const headerLayers = [];
  const chunks = [];
  let offset = 0;

  for (const layer of layers) {
    const { in: nin, out: nout, W, b } = layer;
    const scales = new Float32Array(nout);
    const q = new Int8Array(nout * nin);
    for (let r = 0; r < nout; r++) {
      let maxAbs = 0;
      for (let c = 0; c < nin; c++) maxAbs = Math.max(maxAbs, Math.abs(W[r][c]));
      const scale = maxAbs > 0 ? maxAbs / 127 : 1;
      scales[r] = scale;
      for (let c = 0; c < nin; c++) {
        const value = W[r][c] / scale;
        const floor = Math.floor(value);
        const frac = value - floor;
        const rounded = frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
        q[r * nin + c] = Math.max(-127, Math.min(127, rounded));
      }
    }

    const scaleBytes = new Uint8Array(scales.buffer);
    const qBytes = new Uint8Array(q.buffer);
    const bArr = new Float32Array(b);
    const bBytes = new Uint8Array(bArr.buffer);
    headerLayers.push({
      name: layer.name,
      in: nin,
      out: nout,
      scalesOffset: offset,
      scalesLength: nout,
      weightsOffset: offset + scaleBytes.length,
      weightsLength: qBytes.length,
      biasOffset: offset + scaleBytes.length + qBytes.length,
      biasLength: nout,
    });
    chunks.push(scaleBytes, qBytes, bBytes);
    offset += scaleBytes.length + qBytes.length + bBytes.length;
  }

  const header = {
    format: 'GML1',
    name: 'Synthetic-Test',
    version: '1.0.0',
    featureVersion: 'local11-v1',
    inputSize: layers[0].in,
    hidden1: layers[0].out,
    hidden2: layers[1].out,
    outputSize: 1,
    parameterCount: layers.reduce((s, l) => s + l.in * l.out + l.out, 0),
    quantization: 'int8-per-output-row',
    layers: headerLayers,
    metadata: { tag: 'synthetic' },
    ...extraHeader,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(8 + headerBytes.length + offset);
  out.set([0x47, 0x4d, 0x4c, 0x31], 0);
  new DataView(out.buffer).setUint32(4, headerBytes.length, true);
  out.set(headerBytes, 8);
  let pos = 8 + headerBytes.length;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

const TINY_LAYERS = [
  { name: 'fc1', in: 2, out: 2, W: [[1.1, 2], [3.1, 4]], b: [0.5, -1] },
  { name: 'fc2', in: 2, out: 2, W: [[1, 0], [0.6, -1]], b: [0, 0.25] },
  { name: 'fc3', in: 2, out: 1, W: [[2, -1]], b: [0.125] },
];

function referenceQuantPredict(layers, input) {
  let vector = input.slice();
  for (const layer of layers) {
    const next = [];
    for (let r = 0; r < layer.out; r++) {
      let maxAbs = 0;
      for (let c = 0; c < layer.in; c++) maxAbs = Math.max(maxAbs, Math.abs(layer.W[r][c]));
      const scale = maxAbs > 0 ? maxAbs / 127 : 1;
      let sum = layer.b[r];
      for (let c = 0; c < layer.in; c++) {
        const raw = layer.W[r][c] / scale;
        const floor = Math.floor(raw);
        const frac = raw - floor;
        const q = frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
        sum += Math.max(-127, Math.min(127, q)) * scale * vector[c];
      }
      next.push(layer.out === 1 && layer.name === 'fc3' ? sum : Math.max(0, sum));
    }
    vector = next;
  }
  return vector[0];
}

function makeTinyModelBytes() {
  return packTestModel(TINY_LAYERS);
}

test('500 维特征：空盘中心、平面布局与 16 个附加特征精确正确', () => {
  const board = E.createBoard();
  const f = F.extractFeatures(board, E.BLACK, E.toIndex(7, 7), -1);
  assert.ok(f instanceof Float32Array);
  assert.equal(f.length, F.INPUT_SIZE);
  assert.equal(F.PATCH_RADIUS, 5);
  for (let i = 0; i < 484; i++) assert.equal(f[i], 0, `空盘中心前 484 维 ${i} 应为 0`);
  assert.equal(f[484], 0);
  assert.equal(f[485], 1);
  assert.equal(f[486], 0);
  assert.equal(f[487], 0);
  for (let k = 0; k < 4; k++) {
    assert.ok(Math.abs(f[488 + k] - 1 / 9) < 1e-7);
    assert.equal(f[492 + k], 1);
    assert.ok(Math.abs(f[496 + k] - 0.2) < 1e-7);
  }
});

test('500 维特征：角落越界、对手/己方、lastMove 平面与方向阻挡', () => {
  const board = E.createBoard();
  board[E.toIndex(0, 0)] = E.BLACK;
  board[E.toIndex(0, 1)] = E.WHITE;
  const cand = E.toIndex(1, 1);
  const lastMove = E.toIndex(0, 0);
  const f = F.extractFeatures(board, E.WHITE, cand, lastMove);

  // dx=-1,dy=-1 -> (0,0) 是对手黑棋且为 lastMove；局部坐标 (4,4)=48。
  assert.equal(f[0 * 121 + 48], 0);
  assert.equal(f[1 * 121 + 48], 1);
  assert.equal(f[2 * 121 + 48], 0);
  assert.equal(f[3 * 121 + 48], 1);

  // dx=-1,dy=0 -> (0,1) 是己方白棋；局部 x=4,y=5，索引 5*11+4=59。
  assert.equal(f[0 * 121 + 59], 1);
  assert.equal(f[1 * 121 + 59], 0);
  assert.equal(f[3 * 121 + 59], 0);

  // dx=-2,dy=-2 -> (-1,-1) 越界；局部坐标 (3,3)=36。
  assert.equal(f[0 * 121 + 36], 0);
  assert.equal(f[1 * 121 + 36], 0);
  assert.equal(f[2 * 121 + 36], 1);
  assert.equal(f[3 * 121 + 36], 0);

  assert.ok(Math.abs(f[485] - (1 - 12 / 14)) < 1e-7);
  assert.ok(Math.abs(f[487] - 1 / 15) < 1e-7, '15个界内非中心格中只有(0,0)一个对手子，(0,1)是己方');
});

test('500 维特征：连续数、开放端与五格窗口最大值（含跳四）', () => {
  const board = E.createBoard();
  board[E.toIndex(3, 7)] = E.BLACK;
  board[E.toIndex(4, 7)] = E.BLACK;
  board[E.toIndex(6, 7)] = E.WHITE;
  const f = F.extractFeatures(board, E.BLACK, E.toIndex(5, 7));
  assert.ok(Math.abs(f[488] - 3 / 9) < 1e-7);
  assert.equal(f[492], 0.5);
  assert.ok(Math.abs(f[496] - 3 / 5) < 1e-7);
  assert.ok(Math.abs(f[489] - 1 / 9) < 1e-7);
  assert.equal(f[493], 1);
  assert.ok(Math.abs(f[497] - 0.2) < 1e-7);

  const jump = E.createBoard();
  for (const x of [2, 3, 5, 6]) jump[E.toIndex(x, 7)] = E.BLACK;
  const fj = F.extractFeatures(jump, E.BLACK, E.toIndex(4, 7));
  assert.ok(Math.abs(fj[488] - 5 / 9) < 1e-7, '连续数只算紧邻');
  assert.ok(Math.abs(fj[496] - 1) < 1e-7, '五格窗口最大值能识别跳四补全为五');
});

test('GML1 解析、INT8 反量化与两层 ReLU 前向结果正确', () => {
  const bytes = makeTinyModelBytes();
  const model = GomokuModel.fromBytes(bytes);
  assert.equal(model.header.name, 'Synthetic-Test');
  assert.equal(model.inputSize, 2);
  assert.equal(model.parameterCount, 15);
  assert.equal(model.layers.length, 3);
  assert.ok(model.layers[0].weights instanceof Float32Array);

  const x = new Float32Array([1, 2]);
  const out = model.predictFeatures(x);
  const expected = referenceQuantPredict(TINY_LAYERS, [1, 2]);
  assert.ok(Math.abs(out - expected) < 1e-4, `实际输出 ${out}，期望 ${expected}`);
});

test('Base64 加载、错误二进制拒绝与 scoreCandidates 复用推理', () => {
  const b64 = toBase64(makeTinyModelBytes());
  const m1 = GomokuModel.fromBase64(b64);
  assert.ok(Math.abs(m1.predictFeatures([1, 2]) - referenceQuantPredict(TINY_LAYERS, [1, 2])) < 1e-4);

  assert.throws(() => GomokuModel.fromBytes(new Uint8Array([1, 2, 3, 4, 0, 0, 0, 0])), /GML1|格式|magic/i);
  const truncated = makeTinyModelBytes().slice(0, 40);
  assert.throws(() => GomokuModel.fromBytes(truncated), /截断|长度|header|JSON/i);

  const fullBytes = packTestModel([
    { name: 'fc1', in: 500, out: 4, W: Array.from({ length: 4 }, (_, r) => Float64Array.from({ length: 500 }, (_, c) => (c === r * 121 + 60 ? 1 + r : 0))), b: [0, 0, 0, 0] },
    { name: 'fc2', in: 4, out: 4, W: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], b: [0, 0, 0, 0] },
    { name: 'fc3', in: 4, out: 1, W: [[1, 2, 3, 4]], b: [0] },
  ]);
  const model = GomokuModel.fromBytes(fullBytes);
  const board = E.createBoard();
  board[E.toIndex(3, 3)] = E.BLACK;
  board[E.toIndex(4, 3)] = E.WHITE;
  const candidates = [E.toIndex(3, 4), E.toIndex(4, 4), E.toIndex(5, 5)];
  const lastMove = E.toIndex(4, 3);
  const scores = model.scoreCandidates(board, E.BLACK, candidates, lastMove);
  assert.ok(scores instanceof Float32Array);
  assert.equal(scores.length, candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    const expected = model.predictFeatures(F.extractFeatures(board, E.BLACK, candidates[i], lastMove));
    assert.ok(Math.abs(scores[i] - expected) < 1e-6, `候选 ${candidates[i]} 分数一致`);
  }
});

test('标准尺寸模型在真实候选集合上推理迅速且输出有限', () => {
  const nin = 500;
  const W1 = Array.from({ length: 64 }, (_, r) => Float64Array.from({ length: nin }, (_, c) => ((r * 31 + c * 17) % 23 - 11) / 23));
  const W2 = Array.from({ length: 64 }, (_, r) => Float64Array.from({ length: 64 }, (_, c) => ((r * 13 + c * 7) % 19 - 9) / 19));
  const W3 = [Array.from({ length: 64 }, (_, c) => ((c * 11) % 13 - 6) / 13)];
  const bytes = packTestModel([
    { name: 'fc1', in: 500, out: 64, W: W1, b: new Array(64).fill(0.01) },
    { name: 'fc2', in: 64, out: 64, W: W2, b: new Array(64).fill(0.02) },
    { name: 'fc3', in: 64, out: 1, W: W3, b: [0.03] },
  ]);
  const model = GomokuModel.fromBytes(bytes);
  const board = E.createBoard();
  for (let i = 0; i < 40; i++) board[(i * 37 + 11) % 225] = (i % 2) + 1;
  // 上面的伪随机位置可能重复，只确保合法落子由 AI 过滤；这里直接选所有空格。
  const candidates = E.getCandidates(board, 2);
  const start = performance.now();
  const scores = model.scoreCandidates(board, E.BLACK, candidates, 88);
  const elapsed = performance.now() - start;
  assert.equal(scores.length, candidates.length);
  assert.ok(scores.every((v) => Number.isFinite(v)));
  assert.ok(elapsed < 1000, `50~80 个候选推理不应超过 1000ms，实际 ${elapsed.toFixed(1)}ms`);
});
