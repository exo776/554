(function (root, factory) {
  let features = root.GomokuFeatures;
  if (typeof module === 'object' && module.exports) {
    features = require('./features.js');
    module.exports = factory(features);
  } else {
    root.GomokuModelModule = factory(features);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (F) {
  'use strict';

  const MAGIC = 'GML1';

  function decodeBase64(b64) {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }

  class GomokuModel {
    constructor(header, layers, byteLength) {
      this.header = header;
      this.layers = layers;
      this.byteLength = byteLength;
      this.inputSize = header.inputSize || 500;
      this.parameterCount = layers.reduce((sum, l) => sum + l.in * l.out + l.out, 0);
    }

    static fromBytes(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (u8.byteLength < 8) throw new Error('模型文件过短');
      const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
      if (magic !== MAGIC) throw new Error('模型魔数不匹配: ' + magic);
      const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const jsonLength = view.getUint32(4, true);
      const headerEnd = 8 + jsonLength;
      if (headerEnd > u8.byteLength) throw new Error('模型头越界');
      const headerJson = new TextDecoder('utf-8').decode(u8.subarray(8, headerEnd));
      const header = JSON.parse(headerJson);
      const baseOffset = headerEnd;
      const layers = header.layers.map((l) => {
        const out = l.out;
        const weightsStart = baseOffset + l.weightsOffset;
        const rawInt8 = new Int8Array(u8.buffer, u8.byteOffset + weightsStart, l.in * l.out);
        const scales = new Float32Array(out);
        for (let o = 0; o < out; o++) {
          scales[o] = view.getFloat32(baseOffset + l.scalesOffset + o * 4, true);
        }
        const weights = new Float32Array(l.in * l.out);
        for (let i = 0; i < l.in; i++) {
          const row = i * l.out;
          for (let o = 0; o < out; o++) {
            weights[row + o] = rawInt8[i * out + o] * scales[o];
          }
        }
        const biases = new Float32Array(out);
        for (let o = 0; o < out; o++) {
          biases[o] = view.getFloat32(baseOffset + l.biasOffset + o * 4, true);
        }
        return { name: l.name, in: l.in, out, activation: l.activation, scales, weights, biases };
      });
      return new GomokuModel(header, layers, u8.byteLength);
    }

    static fromBase64(b64) {
      return GomokuModel.fromBytes(decodeBase64(b64));
    }

    static createDefault() {
      let b64 = typeof globalThis !== 'undefined' ? globalThis.GOMOKU_MODEL_BASE64 : null;
      if (!b64 && typeof require === 'function') {
        b64 = require('./model-data.js').base64;
      }
      if (!b64) throw new Error('未找到内嵌模型数据 GOMOKU_MODEL_BASE64');
      return GomokuModel.fromBase64(b64);
    }

    predictFeatures(feat) {
      let input = feat;
      for (let li = 0; li < this.layers.length; li++) {
        const layer = this.layers[li];
        const nIn = layer.in;
        const nOut = layer.out;
        const w = layer.weights;
        const b = layer.biases;
        const out = new Float32Array(nOut);
        const relu = layer.activation === 'relu';
        for (let o = 0; o < nOut; o++) {
          let sum = b[o];
          for (let i = 0; i < nIn; i++) sum += input[i] * w[i * nOut + o];
          out[o] = relu && sum < 0 ? 0 : sum;
        }
        input = out;
      }
      return input[0];
    }

    scoreCandidates(board, player, candidates, lastMove = -1) {
      if (!Array.isArray(candidates) && !(candidates instanceof Int32Array) && !(candidates instanceof Uint16Array)) {
        candidates = Array.from(candidates || []);
      }
      if (candidates.length === 0) return [];
      const buf = new Float32Array(F.FEATURE_SIZE);
      const scores = new Array(candidates.length);
      for (let k = 0; k < candidates.length; k++) {
        F.extractFeatures(board, player, candidates[k], lastMove, buf);
        scores[k] = this.predictFeatures(buf);
      }
      return scores;
    }
  }

  return { GomokuModel, MAGIC };
});
