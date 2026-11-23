import test from 'node:test';
import assert from 'node:assert/strict';
import { Inbox } from './inbox.mjs';
test('pending files survive reload, deduplicate paths and remain member scoped', () => {
  let saved; const inbox = new Inbox({persist:r=>{saved=structuredClone(r);}});
  inbox.add('a',[{path:'/a/one'}]); inbox.add('a',[{path:'/a/one'},{path:'/a/two'}]);inbox.add('b',[{path:'/b/one'}]);
  const restored=new Inbox({records:saved,persist:()=>{}});
  assert.equal(restored.snapshot('a').length,2);assert.deepEqual(restored.snapshot('b'),[{path:'/b/one'}]);
  restored.consume('a',[{path:'/a/one'}]);assert.deepEqual(restored.snapshot('a'),[{path:'/a/two'}]);
  assert.deepEqual(restored.snapshot('b'),[{path:'/b/one'}]);
});
test('mention waits for preceding downloads but not subsequent uploads',async()=>{
  const inbox=new Inbox({persist:()=>{}});let release;
  const gate=new Promise(r=>{release=r;});
  const first=inbox.serial('a',async()=>{await gate;inbox.add('a',[{path:'/first'}]);});
  const snapshot=inbox.serial('a',()=>inbox.snapshot('a'));
  const later=inbox.serial('a',()=>inbox.add('a',[{path:'/later'}]));
  release();await first;const files=await snapshot;await later;
  assert.deepEqual(files,[{path:'/first'}]);inbox.consume('a',files);assert.deepEqual(inbox.snapshot('a'),[{path:'/later'}]);
});
test('failed download does not lose earlier files or poison the queue',async()=>{
  const inbox=new Inbox({persist:()=>{}});inbox.add('a',[{path:'/saved'}]);
  await assert.rejects(inbox.serial('a',()=>{throw Error('download');}));
  assert.deepEqual(await inbox.serial('a',()=>inbox.snapshot('a')),[{path:'/saved'}]);
});
test('failed persistence does not clear in-memory pending files',()=>{
  const inbox=new Inbox({persist:()=>{}});inbox.add('a',[{path:'/saved'}]);
  inbox.persist=()=>{throw Error('disk');};assert.throws(()=>inbox.consume('a',inbox.snapshot('a')));
  assert.deepEqual(inbox.snapshot('a'),[{path:'/saved'}]);
});
