import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliver, transferFor } from './delivery.mjs';
test('member cannot select another member or escape a transfer', () => {
  const a = 'qq-full-' + 'a'.repeat(32), b = 'qq-full-' + 'b'.repeat(32);
  const directory = `/data/workspace/qq/users/${a}/transfers/${'c'.repeat(24)}`;
  assert.equal(transferFor('/data/workspace/qq', a, directory).outbox, directory + '/outbox');
  assert.throws(() => transferFor('/data/workspace/qq', b, directory));
  assert.throws(() => transferFor('/data/workspace/qq', a, directory + '/../../other'));
});
test('confirmed deliveries persist and are not repeated after a new call', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'qq-delivery-test-')));
  const transfer = { directory, outbox: join(directory, 'outbox') }; await mkdir(transfer.outbox);
  try {
    await writeFile(join(transfer.outbox, 'file.docx'), 'test'); let calls = 0;
    const send = async () => { calls++; return { message: {} }; };
    assert.deepEqual(await deliver(transfer, { maxBytes: 50 }, send), { sent: 1, skipped: 0 });
    assert.deepEqual(await deliver(transfer, { maxBytes: 50 }, send), { sent: 0, skipped: 1 });
    assert.equal(calls, 1);
  } finally { await rm(directory, { recursive: true }); }
});
test('uncertain sends require an explicit retry and never silently repeat', async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'qq-delivery-test-')));
  const transfer = { directory, outbox: join(directory, 'outbox') }; await mkdir(transfer.outbox);
  try {
    await writeFile(join(transfer.outbox, 'file.docx'), 'test');
    await assert.rejects(deliver(transfer, { maxBytes: 50 }, async () => { throw new Error('network'); }), /network/);
    const send = async () => ({ message: {} });
    await assert.rejects(deliver(transfer, { maxBytes: 50 }, send), /delivery-uncertain/);
    assert.equal((await deliver(transfer, { maxBytes: 50 }, send, true)).sent, 1);
  } finally { await rm(directory, { recursive: true }); }
});
