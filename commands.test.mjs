import test from 'node:test';
import assert from 'node:assert/strict';
import { command } from './commands.mjs';
import { installGuard } from './session-control.mjs';
const directory = { current: { provider: 'a', model: 'gpt', reasoningEffort: 'medium' }, groups: [
  { id: 'a', models: [{ id: 'gpt', reasoning: { efforts: [{ id: 'medium' }, { id: 'high' }] } }, { id: 'plain' }] },
  { id: 'b', models: [{ id: 'plain' }] },
] };
test('list commands and invalid inputs never write', async () => {
  const select = () => { throw new Error('unexpected write'); };
  for (const input of ['/model', '/effort', '/effort impossible', '/model missing', '/model plain', '/bash rm', '/effort high extra'])
    assert.ok(await command(input, directory, select));
});
test('effort switch preserves the provider and model', async () => {
  let selected;
  await command('/effort high', directory, async value => (selected = value));
  assert.deepEqual(selected, { provider: 'a', model: 'gpt', reasoningEffort: 'high' });
});
test('explicit provider resolves ambiguity and clears unsupported effort', async () => {
  let selected;
  await command('/model b plain', directory, async value => (selected = value));
  assert.deepEqual(selected, { provider: 'b', model: 'plain' });
});
test('concurrent QQ default writes are suppressed while normal writes persist', async () => {
  const saved = [];
  const service = { async saveSelection(s) { saved.push(s); } };
  const original = service.saveSelection;
  const guard = installGuard(service);
  const ok = { result: { ok: true } };
  try {
    await Promise.all([
      guard.run(async () => { await new Promise(r => setTimeout(r, 10)); await service.saveSelection('qq-a'); return ok; }),
      guard.run(async () => { await service.saveSelection('qq-b'); return ok; }),
      service.saveSelection('web'),
    ]);
    assert.deepEqual(saved, ['web']);
    await assert.rejects(guard.run(async () => ok), /incompatible-model-selection/);
    await assert.rejects(guard.run(async () => { throw new Error('failure'); }), /failure/);
    await service.saveSelection('after-error');
    assert.deepEqual(saved, ['web', 'after-error']);
  } finally { guard.dispose(); }
  assert.equal(service.saveSelection, original);
});
