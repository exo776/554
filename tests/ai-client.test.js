'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AIClient } = require('../src/ai-client.js');
const { GomokuModel } = require('../src/model.js');
const E = require('../src/engine.js');

test('AIClient 在无 Worker 环境下本地降级推理并返回合法着法', async () => {
  const model = GomokuModel.createDefault();
  const client = new AIClient({ model, useWorker: false });
  const board = E.createBoard();
  board[112] = E.BLACK;
  const r = await client.chooseMove({ board, player: E.WHITE, lastMove: 112, difficulty: 'standard' });
  assert.ok(E.isLegal(board, r.index));
  assert.equal(typeof r.thinkMs, 'number');
  assert.ok(r.thinkMs >= 0);
});

test('AIClient.runBenchmark 实测返回正耗时统计', () => {
  const model = GomokuModel.createDefault();
  const client = new AIClient({ model, useWorker: false });
  const r = client.runBenchmark({ iterations: 5 });
  assert.equal(r.iterations, 5);
  assert.ok(r.candidates > 0);
  assert.ok(r.msPerMove > 0);
  assert.ok(r.msPerMove < 500);
  client.destroy();
});
