(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./features.js'));
  } else {
    root.GomokuModelModule = factory(root.GomokuFeatures);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (F) {
  'use strict';

  const MAGIC = 'GML1';

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    return Uint8Array.from(unescape(encodeURIComponent(str)), (c) => c.charCodeAt(0));
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(s));
  }

  class GomokuModel {
    constructor(bytes) {
      if (!(bytes instanceof Uint8Array)) bytes = Uint8Array.from(bytes);
      if (bytes.byteLength < 12) throw new Error('模型文件过短');
      const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
      if (magic !== MAGIC) throw new Error('模型魔数无效');
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const jsonLength = dv.getUint32(4, true);
      if (8 + jsonLength > bytes.byteLength) throw new Error('模型头长度越界');
      const jsonText = utf8Decode(bytes.subarray(8, 8 + jsonLength));
      let meta;
      try {
        meta = JSON.parse(jsonText);
      } catch (_) {
        throw new Error('模型头 JSON 解析失败');
      }
      if (!meta || !Array.isArray(meta.layers) || meta.layers.length !== 3) {
        throw new Error('模型层定义不完整');
      }

      const baseOffset = 8 + jsonLength;
      this.header = meta;
      this.inputSize = meta.inputSize || meta.layers[0].in;
      this.parameterCount = meta.parameterCount || 0;
      this.byteLength = bytes.byteLength;
      this.layers = [];

      for (const l of meta.layers) {
        if (l.in * l.out !== l.weightsLength || l.out !== l.scalesLength) {
          throw new Error('模型层尺寸不匹配: ' + l.name);
        }
        const biasLength = l.biasLength != null ? l.biasLength : l.out;
        const scalesStart = baseOffset + l.scalesOffset;
        const weightsStart = baseOffset + l.weightsOffset;
        const biasStart = baseOffset + l.biasOffset;

        const scales = new Float32Array(l.out);
        const biases = new Float32Array(l.out);
        for (let o = 0; o < l.out; o++) {
          scales[o] = dv.getFloat32(scalesStart + o * 4, true);
          biases[o] = dv.getFloat32(biasStart + o * 4, true);
        }
        const weights = new Float32Array(l.in * l.out);
        const qBytes = new Int8Array(bytes.buffer, bytes.byteOffset + weightsStart, l.in * l.out);
        for (let i = 0; i < l.in; i++) {
          const rowBase = i * l.out;
          for (let o = 0; o < l.out; o++) {
            weights[rowBase + o] = qBytes[rowBase + o] * scales[o];
          }
        }
        this.layers.push({ name: l.name, in: l.in, out: l.out, weights, biases });
      }
    }

    static fromBytes(u8) {
      return new GomokuModel(u8);
    }

    static fromBase64(b64) {
      let binary;
      if (typeof atob === 'function') {
        const raw = atob(b64);
        const u8 = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
        binary = u8;
      } else {
        binary = Uint8Array.from(Buffer.from(b64, 'base64'));
      }
      return new GomokuModel(binary);
    }

    static createDefault() {
      let b64 = typeof globalThis !== 'undefined' ? globalThis.GOMOKU_MODEL_BASE64 : null;
      if (!b64 && typeof require === 'function') {
        try {
          b64 = require('./model-data.js').base64;
          if (typeof globalThis !== 'undefined') globalThis.GOMOKU_MODEL_BASE64 = b64;
        } catch (_) { /* 浏览器或无 model-data 环境忽略 */ }
      }
      if (!b64) throw new Error('未找到内置模型数据 GOMOKU_MODEL_BASE64');
      return GomokuModel.fromBase64(b64);
    }

    _forwardOne(feat, outLogits) {
      let prev = feat;
      for (let li = 0; li < this.layers.length; li++) {
        const layer = this.layers[li];
        const next = li === this.layers.length - 1 ? outLogits : (layer._buf || (layer._buf = new Float32Array(layer.out)));
        const isLast = li === this.layers.length - 1;
        for (let o = 0; o < layer.out; o++) {
          let sum = layer.biases[o];
          const w = layer.weights;
          for (let i = 0; i < layer.in; i++) {
            sum += prev[i] * w[i * layer.out + o];
          }
          next[o] = isLast ? sum : (sum > 0 ? sum : 0);
        }
        prev = next;
      }
      return outLogits[0];
    }

    predictFeatures(feat) {
      if (!feat || feat.length !== this.inputSize) throw new Error('特征维度不匹配');
      return this._forwardOne(feat, new Float32Array(1));
    }

    scoreCandidates(board, player, candidates, lastMove = -1) {
      const scores = new Float32Array(candidates.length);
      if (!this._featBuf) this._featBuf = new Float32Array(this.inputSize);
      for (let i = 0; i < candidates.length; i++) {
        F.extractFeatures(board, player, candidates[i], lastMove, this._featBuf);
        scores[i] = this.predictFeatures(this._featBuf);
      }
      return scores;
    }
  }

  return { GomokuModel, MAGIC };
});
