import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { monitorConnection } from './connection.mjs';
import { Progress } from './progress.mjs';
import { createTextSender } from './text.mjs';
import { Inbox } from './inbox.mjs';
import { replyText } from './policy.mjs';
import { routeMessage, validateRouting } from './routing.mjs';
import { ConversationQueue } from './queue.mjs';
import { attachmentsOf } from './files.mjs';
const pause = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) { for (let i = 0; i < 100; i++) { if (predicate()) return; await pause(); } assert.fail('condition did not become true'); }

async function channel(appId = 'bot2') {
  const source = readFileSync(new URL('./channel.mjs', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '');
  const root = `/data/plugins/qqbot/instances/${appId}`;
  const config = { groupSessionMode: 'group', privateChat: true, allowedGroups: '*', cwd: '/data/workspace/qq-bot2',
    preset: 'standard', presetPath: '/preset', presetSha256: createHash('sha256').update('preset').digest('hex'),
    api: 'http://dsh', controlUrl: 'http://control', maxInputChars: 8000, maxReplyChars: 3500,
    maxReplyBytes: 3500, textIntervalMs: 0, maxConcurrent: 2, dedupLimit: 100, pollMs: 1,
    files: { maxBytes: 52428800 }, progress: { heartbeatMs: 300000, stageIntervalMs: 60000, tickMs: 1000 },
    connection: { tickMs: 10000, staleMs: 120000, recoverMs: 180000 } };
  const files = {}, handlers = {}, replies = [], uploads = [], prompts = [], histories = new Map(), timers = [];
  let clock = 0;
  class ClockProgress extends Progress { constructor(args) { super({ ...args, now: () => clock }); } }
  const ctx = vm.createContext({ routeMessage, validateRouting, ConversationQueue, monitorConnection,
    Progress: ClockProgress, Inbox, createTextSender, console, Buffer, URL, AbortSignal, Date, Set, Map,
    process: { argv: [], env: { DSH_QQ_ROOT: root }, on() {} },
    readFileSync: path => path.endsWith('channel-config.json') ? JSON.stringify(config) : path.endsWith('credentials.json')
      ? JSON.stringify({ appId }) : path === '/preset' ? 'preset' : files[path] ?? 'token',
    writeFileSync: (path, value) => { files[path] = value; }, renameSync: (a, b) => { files[b] = files[a]; },
    existsSync: path => path in files, mkdirSync() {}, randomUUID, createHash, replyText, attachmentsOf,
    command: async () => 'model-info',
    prepareFiles: async (_base, owner, m) => ({ directory: `/${owner}/${m.messageId}`, outbox: `/${owner}/${m.messageId}/outbox`,
      files: attachmentsOf(m).map(a => ({ name: a.filename, path: `/${owner}/${m.messageId}/${a.filename}`, bytes: 12 })) }),
    deliver: async (transfer, _config, send) => { await send({ name: `${transfer.directory.split('/').at(-1)}.docx`, buffer: Buffer.from('output') }); return { sent: 1 }; },
    transferFor: (_base, _id, directory) => ({ directory }), outgoingFiles() {}, delay: pause,
    setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearInterval() {},
    fetch: async (url, request) => {
      if (url.startsWith('http://control')) return { json: async () => ({ ok: true }) };
      const { method, payload } = JSON.parse(request.body); let value = {};
      if (method === 'session.create' && !histories.has(payload.sessionId)) histories.set(payload.sessionId, []);
      if (method === 'session.prompt') {
        prompts.push({ id: payload.sessionId, content: payload.content[0].text });
        const history = histories.get(payload.sessionId);
        history.push({ seq: history.length, type: 'turn/start', data: { turn: prompts.length } });
      }
      if (method === 'session.history') value = { events: structuredClone(histories.get(payload.sessionId)).map(event => ({ event })) };
      return { json: async () => ({ result: { ok: true, value } }) };
    },
    QQBot: class {
      on(name, fn) { handlers[name] = fn; } async start() { handlers.ready(); } stop() {}
      async sendText(target, text) { replies.push({ target: { ...target }, text }); return { id: 'sent' }; }
      async sendFile(target, _file, options) { uploads.push({ target: { ...target }, name: options.fileName }); return { message: { id: 'sent' } }; }
    },
  });
  await vm.runInContext(`(async()=>{${source}})()`, ctx);
  const send = m => handlers.message(null, { ...m, replyTarget: { scope: m.kind === 'c2c' ? 'c2c' : 'group', targetId: m.groupOpenid ?? m.senderId, msgId: m.messageId } });
  const complete = id => {
    const history = histories.get(id), turn = history.at(-1).data.turn;
    history.push({ seq: history.length, type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: `完成:${id}` }] } } });
    history.push({ seq: history.length, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });
  };
  return { root, config, files, replies, uploads, prompts, send, complete,
    heartbeat: async () => { clock += 300000; timers.find(t => t.ms === 1000).fn(); await pause(); } };
}

test('assembled multi-bot channel serializes group members, isolates pending uploads and sends private results privately', async () => {
  const c = await channel();
  const group = { kind: 'group', groupOpenid: 'G', senderId: 'A', messageId: 'a', content: '处理', rawEventType: 'GROUP_AT_MESSAGE_CREATE' };
  const upload = { ...group, content: '', rawEventType: 'GROUP_MESSAGE_CREATE' };
  await c.send({ ...upload, messageId: 'upload-a', attachments: [{ filename: 'a.docx', url: 'https://qq.com/a' }] });
  await c.send({ ...upload, senderId: 'B', messageId: 'upload-b', attachments: [{ filename: 'b.docx', url: 'https://qq.com/b' }] });
  const receipts = c.replies.length;
  const a = c.send(group);
  await until(() => c.prompts.length === 1);
  const b = c.send({ ...group, senderId: 'B', messageId: 'b' });
  const dm = { kind: 'c2c', senderId: 'A', messageId: 'dm', content: '私聊', rawEventType: 'C2C_MESSAGE_CREATE' };
  const privateTask = c.send(dm);
  await until(() => c.prompts.length === 2);
  assert.match(c.prompts[0].content, /a.docx/); assert.doesNotMatch(c.prompts[0].content, /b.docx/);
  assert.match(c.prompts[1].content, /独立私聊/); assert.doesNotMatch(c.prompts[1].content, /a.docx|b.docx/);
  assert.notEqual(c.prompts[0].id, c.prompts[1].id);
  assert.equal(c.replies.length, receipts, 'no acceptance, queue or attachment progress messages');
  await c.send({ ...group, senderId: 'B', messageId: 'status', content: '/status' });
  assert.match(c.replies.at(-1).text, /1 条消息排队/);
  await c.heartbeat();
  assert.equal(c.replies.length, receipts + 1, 'only the requested status reply after five minutes');
  c.complete(c.prompts[0].id); await a;
  await until(() => c.prompts.length === 3);
  assert.equal(c.prompts[0].id, c.prompts[2].id);
  assert.match(c.prompts[2].content, /b.docx/); assert.doesNotMatch(c.prompts[2].content, /a.docx/);
  assert.notEqual(c.prompts[0].content.match(/发送者标识：([^；]+)/)[1], c.prompts[2].content.match(/发送者标识：([^；]+)/)[1]);
  c.complete(c.prompts[1].id); c.complete(c.prompts[2].id); await Promise.all([b, privateTask]);
  assert.deepEqual(c.replies.slice(receipts + 1).map(r => r.text).sort(), c.prompts.map(p => `完成:${p.id}`).sort());
  assert.equal(c.uploads.length, 3);
  assert.deepEqual(c.uploads.find(x => x.name === 'dm.docx').target, { scope: 'c2c', targetId: 'A' });
  for (const file of c.uploads.filter(x => x.name !== 'dm.docx')) assert.deepEqual(file.target, { scope: 'group', targetId: 'G' });
  assert.deepEqual(JSON.parse(c.files[`${c.root}/queue.json`]), []);
  await c.send({ ...dm, messageId: 'retry', content: '/files' });
  assert.deepEqual(c.uploads.at(-1).target, { scope: 'c2c', targetId: 'A' });
  const another = await channel('bot3'); const task = another.send(group);
  await until(() => another.prompts.length === 1);
  assert.notEqual(another.prompts[0].id, c.prompts[0].id);
  another.complete(another.prompts[0].id); await task;
});

test('private file-only upload waits for same-user instructions and multi-attachment tasks download before waiting', async () => {
  const c = await channel();
  const dm = { kind: 'c2c', senderId: 'A', messageId: 'up', content: '', rawEventType: 'C2C_MESSAGE_CREATE',
    attachments: [{ filename: 'private.docx', url: 'https://qq.com/private' }] };
  await c.send(dm); assert.equal(c.prompts.length, 0);
  const task = c.send({ ...dm, messageId: 'use', content: '处理', attachments: [] });
  await until(() => c.prompts.length === 1);
  assert.match(c.prompts[0].content, /private.docx/);
  const next = c.send({ ...dm, messageId: 'next', content: '接着处理', attachments: [
    { filename: 'one.docx', url: 'https://qq.com/1' }, { filename: 'two.docx', url: 'https://qq.com/2' }] });
  await until(() => JSON.parse(c.files[`${c.root}/queue.json`]).some(j => j.state === 'queued'));
  const stored = JSON.parse(c.files[`${c.root}/queue.json`]).find(j => j.state === 'queued');
  assert.equal(stored.payload.transfer.files.length, 2);
  assert.doesNotMatch(JSON.stringify(stored), /https:/);
  c.complete(c.prompts[0].id); await task;
  await until(() => c.prompts.length === 2);
  assert.match(c.prompts[1].content, /one.docx/); assert.match(c.prompts[1].content, /two.docx/);
  assert.doesNotMatch(c.prompts[1].content, /private.docx/);
  c.complete(c.prompts[1].id); await next;
});
