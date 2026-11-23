import test from 'node:test';
import assert from 'node:assert/strict';
import { Progress, activity } from './progress.mjs';
function setup(records = {}) {
  let now = 0, snapshot;
  const messages = [];
  const p = new Progress({ records, config: { heartbeatMs: 300000, stageIntervalMs: 60000, tickMs: 1000 },
    now: () => now, persist: value => { snapshot = structuredClone(value); }, send: async text => { messages.push(text); } });
  return { p, messages, time: value => { now = value; }, snapshot: () => snapshot };
}
test('five-minute heartbeat stays fixed despite stage messages and stops on completion', async () => {
  const { p, messages, time } = setup(); p.start('a', 'm'); p.phase('a', '正在读取文档');
  time(60000); await p.tick(); assert.equal(messages.length, 1);
  time(299999); await p.tick(); assert.equal(messages.length, 1);
  time(300000); await p.tick(); assert.equal(messages.length, 2); assert.match(messages[1], /仍未结束/);
  time(600000); await p.tick(); assert.equal(messages.length, 3);
  p.finish('a', '已结束'); time(900000); await p.tick(); assert.equal(messages.length, 3);
});
test('phase labels never expose arguments, reasoning, tool names or outputs', () => {
  assert.equal(activity({ type: 'tool/call', data: { name: 'documents', arguments: '{"operation":"render","spec":"secret"}' } }), '正在生成文档预览');
  assert.equal(activity({ type: 'assistant/chunk', data: { chunk: { type: 'reasoning-delta', text: 'secret' } } }), undefined);
  assert.equal(activity({ type: 'tool/call', data: { name: 'secret-tool', arguments: 'secret' } }), '正在执行处理步骤');
  assert.equal(activity({ type: 'tool/call', data: { name: 'documents', arguments: 'invalid' } }), '正在处理文档');
});
test('only new events in this task turn affect progress', () => {
  const { p } = setup(); p.start('a', 'm'); p.baseline('a', 10);
  p.observe('a', [{seq:9,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
    {seq:11,type:'turn/start',data:{turn:2}},
    {seq:12,type:'tool/call',data:{turn:2,name:'documents',arguments:'{"operation":"edit"}'}}]);
  assert.match(p.text('a'), /修改文档/);
  p.observe('a', [{seq:13,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}},
    {seq:14,type:'tool/call',data:{turn:3,name:'documents',arguments:'{"operation":"read"}'}}]);
  assert.equal(p.records.a.modelEnd,'completed'); assert.match(p.text('a'), /准备回复/);
});
test('notification and storage failures do not fail work or future heartbeats', async () => {
  const {p,time}=setup(); p.start('a','m');
  p.send=async()=>{throw Object.assign(new Error('secret'),{bizCode:40034105});};
  time(300000); await p.tick(); assert.equal(p.records.a.notificationError,40034105);
  p.persist=()=>{throw Error('disk');}; p.phase('a','正在处理'); assert.equal(p.storageFailed,true);
  p.send=async()=>{}; time(600000); await p.tick(); assert.equal(p.records.a.notificationError,null);
});
test('members are isolated and persisted schedule survives reload', async () => {
  const {p,snapshot}=setup(); p.start('a','one'); p.baseline('a',20); p.start('b','two');
  assert.notEqual(p.records.a.label,p.records.b.label); assert.match(p.text('missing'), /暂无/);
  const restored=setup(snapshot()); restored.time(300000); await restored.p.tick();
  assert.equal(restored.messages.length,2); assert.equal(restored.p.records.a.baseline,20);
});
test('slow sends do not overlap or send a backlog of missed heartbeats', async () => {
  const {p,time}=setup(); p.start('a','m'); let release, count=0;
  p.send=()=>{count++; return new Promise(resolve=>{release=resolve;});};
  time(900000); const pending=p.tick(); await p.tick(); assert.equal(count,1);
  release(); await pending; assert.equal(p.records.a.nextBeat,1200000);
});
test('stale observation and invalid configuration are explicit', () => {
  const {p,time}=setup(); p.start('a','m'); time(600000); assert.match(p.text('a'),/没有新的运行事件/);
  assert.throws(()=>new Progress({config:{heartbeatMs:0}}),/invalid-progress-config/);
});
