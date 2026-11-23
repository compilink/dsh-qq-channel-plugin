import test from 'node:test';
import assert from 'node:assert/strict';
import { ConversationQueue } from './queue.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
test('one conversation runs FIFO while different conversations share bounded concurrency', async () => {
  const started = [], gates = [deferred(), deferred(), deferred()];
  let saved;
  const queue = new ConversationQueue({ persist: value => { saved = structuredClone(value); }, maxConcurrent: 2,
    run: async n => { started.push(n); await gates[n].promise; } });
  const jobs = [queue.enqueue('g', 'a', () => 0), queue.enqueue('g', 'b', () => 1), queue.enqueue('dm', 'c', () => 2)];
  await tick(); assert.deepEqual(started, []);
  queue.start(); await tick(); assert.deepEqual(started, [0, 2]);
  assert.equal(saved.filter(j => j.state === 'running').length, 2);
  gates[0].resolve(); await tick(); assert.deepEqual(started, [0, 2, 1]);
  gates[1].resolve(); gates[2].resolve(); await Promise.all(jobs); assert.deepEqual(saved, []);
});
test('preparation order is preserved; a failed later download cannot unlock a running conversation', async () => {
  const first = deferred(), running = deferred(), fail = deferred(), started = [];
  const queue = new ConversationQueue({ persist() {}, maxConcurrent: 3, run: async n => { started.push(n); if (!n) await running.promise; } });
  queue.start();
  const a = queue.enqueue('g', 'a', async () => { await first.promise; return 0; });
  const b = queue.enqueue('g', 'b', async () => { await fail.promise; throw Error('download'); });
  const rejected = assert.rejects(b, /download/);
  const c = queue.enqueue('g', 'c', () => 2);
  await tick(); assert.deepEqual(started, []);
  first.resolve(); await tick(); assert.deepEqual(started, [0]);
  fail.resolve(); await rejected; await tick(); assert.deepEqual(started, [0]);
  running.resolve(); await Promise.all([a, c]); assert.deepEqual(started, [0, 2]);
});
test('restart resumes only durable unsubmitted jobs, and waits for recovered active sessions', async () => {
  const calls = []; let blocked = true;
  const queue = new ConversationQueue({ maxConcurrent: 1, persist() {}, blocked: () => blocked,
    records: [{ id: 'g', state: 'running', payload: 0 }, { id: 'x', state: 'preparing' }, { id: 'g', state: 'queued', payload: 1 }],
    run: async n => { calls.push(n); } });
  queue.start(); await tick(); assert.deepEqual(calls, []);
  assert.equal(queue.records.filter(j => j.state === 'interrupted').length, 2);
  blocked = false; queue.pump(); await tick(); assert.deepEqual(calls, [1]);
});
test('worker errors release the queue; invalid capacity and unpersisted enqueue fail loudly', async () => {
  assert.throws(() => new ConversationQueue({ maxConcurrent: 0 }), /invalid/);
  const queue = new ConversationQueue({ maxConcurrent: 1, persist() {}, run: async () => { throw Error('worker'); } });
  queue.start(); await assert.rejects(queue.enqueue('g', 'a', () => 0), /worker/);
  await assert.rejects(queue.enqueue('g', 'b', () => 1), /worker/);
  queue.persist = () => { throw Error('disk'); };
  assert.throws(() => queue.enqueue('g', 'c', () => 2), /disk/);
  assert.deepEqual(queue.records, []);
});
