import test from 'node:test';
import assert from 'node:assert/strict';
import { routeMessage, validateRouting } from './routing.mjs';
import { sessionId } from './policy.mjs';
const config = { groupSessionMode: 'group', privateChat: true, allowedGroups: '*' };
const group = { kind: 'group', groupOpenid: 'G', senderId: 'A', messageId: '1', rawEventType: 'GROUP_AT_MESSAGE_CREATE' };
const route = (m, app = 'bot2', c = config) => routeMessage(m, c, app, 'G');
test('shared group sessions distinguish groups, apps and private conversations while uploads remain per sender', () => {
  const a = route(group), b = route({ ...group, senderId: 'B' });
  assert.equal(a.id, b.id); assert.notEqual(a.owner, b.owner);
  assert.notEqual(a.id, route({ ...group, groupOpenid: 'H' }).id);
  assert.notEqual(a.id, route(group, 'bot1').id);
  const dm = { ...group, kind: 'c2c', rawEventType: 'C2C_MESSAGE_CREATE', content: 'hello' };
  assert.notEqual(a.id, route(dm).id);
  assert.notEqual(route(dm).id, route({ ...dm, senderId: 'B' }).id);
  assert.notEqual(route(dm).id, route(dm, 'bot1').id);
  assert.deepEqual(route(dm).target, { scope: 'c2c', targetId: 'A' });
  assert.equal(route(dm).owner, route(dm).id);
});
test('legacy routing and identifiers remain unchanged; only permitted incoming messages route', () => {
  assert.equal(route(group, 'bot1', {}).id, sessionId('bot1', 'G', 'A'));
  for (const m of [{ ...group, senderIsBot: true }, { ...group, kind: 'dm' }, { ...group, senderId: '' },
    { ...group, rawEventType: 'GROUP_MESSAGE_CREATE', content: 'chat' }]) assert.equal(route(m), undefined);
  assert.equal(route(group, 'bot2', { ...config, allowedGroups: ['H'] }), undefined);
  assert.equal(route({ ...group, kind: 'c2c', rawEventType: 'C2C_MESSAGE_CREATE' }, 'bot1', {}), undefined);
  const upload = { ...group, rawEventType: 'GROUP_MESSAGE_CREATE', attachments: [{}] };
  assert.equal(route(upload).uploadOnly, true);
  assert.equal(route({ ...upload, mentions: [{ is_you: true }] }).uploadOnly, false);
  assert.equal(route({ ...upload, kind: 'c2c', rawEventType: 'C2C_MESSAGE_CREATE' }).uploadOnly, true);
});
test('invalid routing configuration fails before opening a gateway', () => {
  for (const bad of [{ groupSessionMode: 'bad' }, { privateChat: 'yes' }, { allowedGroups: {} }])
    assert.throws(() => validateRouting(bad), /invalid/);
  validateRouting(config); validateRouting({});
});
