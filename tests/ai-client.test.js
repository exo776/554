'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.js');
const { AIClient } = require('../src/ai-client.js');

class FakeWorker {
  constructor() {
    this.sent = [];
    this.onmessage = null;
    this.onerror = null;
    this.terminated = false;
  }
  postMessage(msg) {
    this.sent.push(msg);
  }
  terminate() {
    this.terminated = true;
  }
}

test('AIClient 用 Worker 并发请求按 id 配对，乱序返回也不会串局', async () => {
  const w = new FakeWorker();
  const client = new AIClient({ createWorker: () => w });
  assert.equal(client.getMode(), 'worker');
  const b1 = E.createBoard();
  const p1 = client.chooseMove({ board: b1, player: E.BLACK, difficulty: 'standard', lastMove: -1 });
  const b2 = E.createBoard();
  b2[112] = E.BLACK;
  const p2 = client.chooseMove({ board: b2, player: E.WHITE, difficulty: 'hard', lastMove: 112 });

  const id1 = w.sent[0].id;
  const id2 = w.sent[1].id;
  // 第二个请求先返回
  w.onmessage({ data: { type: 'result', id: id2, result: { index: 50, kind: 'model', inferenceMs: 2 } } });
  w.onmessage({ data: { type: 'result', id: id1, result: { index: 60, kind: 'model', inferenceMs: 3 } } });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.index, 60);
  assert.equal(r2.index, 50);
  assert.equal(r1.execution, 'worker');
});

test('Worker 崩溃或返回错误时，未完成的请求自动用本地推理完成而不卡死', async () => {
  const w = new FakeWorker();
  const client = new AIClient({
    createWorker: () => w,
    localChoose: (payload) => ({ index: 111, kind: 'model', source: 'model', execution: 'local', lastMoveEcho: payload.lastMove }),
  });
  const p = client.chooseMove({ board: E.createBoard(), player: E.BLACK, difficulty: 'standard', lastMove: 7 });
  assert.equal(w.sent.length, 1);
  // 模拟 Worker 内部异常响应
  w.onmessage({ data: { type: 'error', id: w.sent[0].id, message: 'inner crash' } });
  const r = await p;
  assert.equal(r.index, 111);
  assert.equal(r.lastMoveEcho, 7);

  // Worker 直接 error 事件 -> 切换本地模式
  const w2 = new FakeWorker();
  const client2 = new AIClient({ createWorker: () => w2, localChoose: () => ({ index: 99 }) });
  const p2 = client2.chooseMove({ board: E.createBoard(), player: E.BLACK });
  w2.onerror({ preventDefault() {} });
  assert.equal(client2.getMode(), 'local');
  assert.equal(w2.terminated, true);
  assert.equal((await p2).index, 99);

  // 不支持 Worker 构造环境 -> 直接本地
  const c3 = new AIClient({ forceLocal: true, localChoose: () => ({ index: 88 }) });
  assert.equal(c3.getMode(), 'local');
  assert.equal((await c3.chooseMove({ board: E.createBoard() })).index, 88);
  client.dispose();
  client2.dispose();
  c3.dispose();
});
