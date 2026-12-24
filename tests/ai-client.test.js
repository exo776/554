'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AIClient } = require('../src/ai-client.js');

class FakeWorker {
  constructor() {
    this.sent = [];
    this.terminated = false;
    this.onmessage = null;
    this.onerror = null;
  }
  postMessage(msg) { this.sent.push(msg); }
  terminate() { this.terminated = true; }
  emit(data) { if (this.onmessage) this.onmessage({ data }); }
  fail(message = 'worker crashed') { if (this.onerror) this.onerror({ message, preventDefault() {} }); }
}

test('AIClient 用 Worker 并发请求按 id 配对，乱序返回也不会串局', async () => {
  const workers = [];
  const client = new AIClient({
    createWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    localChoose: () => { throw new Error('不应走本地降级'); },
  });
  const p1 = client.chooseMove({ board: new Array(225).fill(0), player: 1 });
  const p2 = client.chooseMove({ board: new Array(225).fill(0), player: 2 });
  const w = workers[0];
  assert.equal(w.sent.length, 2);
  const [m1, m2] = w.sent;
  w.emit({ type: 'result', id: m2.id, result: { index: 113, kind: 'model' } });
  w.emit({ type: 'result', id: m1.id, result: { index: 112, kind: 'model' } });
  assert.equal((await p2).index, 113);
  assert.equal((await p1).index, 112);
  assert.equal(client.getMode(), 'worker');
  client.dispose();
  assert.equal(w.terminated, true);
});

test('Worker 崩溃或返回错误时，未完成的请求自动用本地推理完成而不卡死', async () => {
  const w = new FakeWorker();
  const localCalls = [];
  const client = new AIClient({
    createWorker: () => w,
    localChoose: (payload) => {
      localCalls.push(payload.player);
      return { index: 112, kind: 'fallback', source: 'heuristic-fallback' };
    },
  });
  const pending = client.chooseMove({ board: new Array(225).fill(0), player: 1, lastMove: -1 });
  w.fail();
  const result = await pending;
  assert.equal(result.index, 112);
  assert.deepEqual(localCalls, [1]);
  assert.equal(client.getMode(), 'local');
  assert.equal(w.terminated, true);

  const next = await client.chooseMove({ board: new Array(225).fill(0), player: 2, lastMove: -1 });
  assert.equal(next.index, 112, '降级后后续请求直接走本地');
});
