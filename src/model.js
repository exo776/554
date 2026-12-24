(function (root, factory) {
  if (typeof module === 'object' && module !== null && module.exports) {
    module.exports = factory(require('./features.js'));
  } else {
    root.GomokuModelModule = factory(root.GomokuFeatures);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (F) {
  'use strict';

  const MAGIC = [0x47, 0x4d, 0x4c, 0x31]; // GML1

  function asUint8(bytes) {
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    throw new TypeError('模型二进制必须是 Uint8Array 或 ArrayBuffer');
  }

  function readFloat32Array(view, byteOffset, count, label) {
    const byteLength = count * 4;
    if (byteOffset < 0 || byteOffset + byteLength > view.byteLength) {
      throw new Error(`模型数据截断: ${label}`);
    }
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = view.getFloat32(byteOffset + i * 4, true);
    return out;
  }

  function denseInto(input, layer, relu, output) {
    const weights = layer.weights;
    const bias = layer.bias;
    const nin = layer.in;
    const nout = layer.out;
    for (let r = 0; r < nout; r++) {
      const base = r * nin;
      let sum = bias[r];
      for (let c = 0; c < nin; c++) sum += input[c] * weights[base + c];
      output[r] = relu && sum < 0 ? 0 : sum;
    }
    return output;
  }

  class GomokuModel {
    constructor(layers, header, byteLength) {
      this.layers = layers;
      this.header = header;
      this.inputSize = header.inputSize;
      this.hidden1 = header.hidden1;
      this.hidden2 = header.hidden2;
      this.parameterCount = layers.reduce((sum, l) => sum + l.in * l.out + l.out, 0);
      this.byteLength = byteLength || 0;
      this._featureBuffer = null;
      this._h1 = new Float32Array(this.hidden1);
      this._h2 = new Float32Array(this.hidden2);
    }

    static fromBytes(bytesLike) {
      const bytes = asUint8(bytesLike);
      if (bytes.byteLength < 8) throw new Error('模型文件截断：小于 GML1 头部长度');
      for (let i = 0; i < 4; i++) {
        if (bytes[i] !== MAGIC[i]) throw new Error('模型 magic 无效：期望 GML1 格式');
      }

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const headerLength = view.getUint32(4, true);
      const payloadStart = 8 + headerLength;
      if (headerLength <= 0 || payloadStart > bytes.byteLength) {
        throw new Error('模型 header 长度越界或文件截断');
      }

      let header;
      try {
        header = JSON.parse(new TextDecoder('utf-8').decode(bytes.subarray(8, payloadStart)));
      } catch (err) {
        throw new Error(`模型 header JSON 解析失败: ${err.message}`);
      }
      if (!header || header.format !== 'GML1') throw new Error('模型 header format 不是 GML1');
      if (header.quantization !== 'int8-per-output-row') {
        throw new Error(`不支持的量化格式: ${String(header.quantization)}`);
      }
      if (!Number.isInteger(header.inputSize) || header.inputSize <= 0 || !Array.isArray(header.layers) || header.layers.length !== 3) {
        throw new Error('模型 header 网络层定义不完整');
      }

      const layers = header.layers.map((spec, index) => {
        if (!Number.isInteger(spec.in) || !Number.isInteger(spec.out) || spec.in <= 0 || spec.out <= 0) {
          throw new Error(`第 ${index + 1} 层维度非法`);
        }
        const scalesByteOffset = spec.scalesOffset;
        const weightsByteOffset = spec.weightsOffset;
        const biasByteOffset = spec.biasOffset;
        if (!Number.isInteger(scalesByteOffset) || !Number.isInteger(weightsByteOffset) || !Number.isInteger(biasByteOffset)) {
          throw new Error(`第 ${index + 1} 层缺少偏移字段`);
        }
        const scales = readFloat32Array(view, payloadStart + scalesByteOffset, spec.out, `${spec.name || index}.scales`);
        const weightsStart = payloadStart + weightsByteOffset;
        const weightsLength = spec.in * spec.out;
        if (weightsStart < payloadStart || weightsStart + weightsLength > bytes.byteLength || spec.weightsLength !== weightsLength) {
          throw new Error(`模型权重数据截断: 第 ${index + 1} 层`);
        }
        const biases = readFloat32Array(view, payloadStart + biasByteOffset, spec.out, `${spec.name || index}.bias`);

        const q = new Int8Array(bytes.buffer, bytes.byteOffset + weightsStart, weightsLength);
        const weights = new Float32Array(weightsLength);
        for (let r = 0; r < spec.out; r++) {
          const scale = scales[r];
          const rowOffset = r * spec.in;
          for (let c = 0; c < spec.in; c++) {
            weights[rowOffset + c] = q[rowOffset + c] * scale;
          }
        }
        return { name: spec.name || `layer${index + 1}`, in: spec.in, out: spec.out, weights, bias: biases };
      });

      if (layers[0].in !== header.inputSize || layers[0].out !== layers[1].in || layers[1].out !== layers[2].in || layers[2].out !== 1) {
        throw new Error('模型层间维度不衔接');
      }
      return new GomokuModel(layers, header, bytes.byteLength);
    }

    static fromBase64(base64) {
      if (typeof base64 !== 'string' || !base64) throw new Error('模型 base64 数据为空');
      let bytes;
      if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
        const buf = Buffer.from(base64, 'base64');
        bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      } else {
        const binary = globalThis.atob(base64);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      }
      return GomokuModel.fromBytes(bytes);
    }

    static createDefault() {
      if (!globalThis.GOMOKU_MODEL_BASE64) throw new Error('未找到内置模型 GOMOKU_MODEL_BASE64');
      return GomokuModel.fromBase64(globalThis.GOMOKU_MODEL_BASE64);
    }

    predictFeatures(input) {
      if (!input || input.length !== this.inputSize) {
        throw new Error(`输入特征长度应为 ${this.inputSize}，实际 ${input && input.length}`);
      }
      const h1 = denseInto(input, this.layers[0], true, new Float32Array(this.layers[0].out));
      const h2 = denseInto(h1, this.layers[1], true, new Float32Array(this.layers[1].out));
      const out = denseInto(h2, this.layers[2], false, new Float32Array(1));
      return out[0];
    }

    scoreCandidates(board, player, candidates, lastMove = -1) {
      if (!this._featureBuffer) this._featureBuffer = new Float32Array(this.inputSize);
      const scores = new Float32Array(candidates.length);
      for (let i = 0; i < candidates.length; i++) {
        const features = F.extractFeatures(board, player, candidates[i], lastMove, this._featureBuffer);
        denseInto(features, this.layers[0], true, this._h1);
        denseInto(this._h1, this.layers[1], true, this._h2);
        scores[i] = denseInto(this._h2, this.layers[2], false, new Float32Array(1))[0];
      }
      return scores;
    }
  }

  return { GomokuModel };
});
