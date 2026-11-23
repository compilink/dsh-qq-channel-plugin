import test from 'node:test';
import assert from 'node:assert/strict';
import { admitted, receivesFiles, sessionId, replyText } from './policy.mjs';
const message = { kind: 'group', rawEventType: 'GROUP_AT_MESSAGE_CREATE', groupOpenid: 'allowed', senderId: 'one', messageId: 'm' };
test('ordinary messages admit only human attachments in the paired group', () => {
  const upload = { ...message, rawEventType: 'GROUP_MESSAGE_CREATE', attachments: [{ url: 'https://a.qq.com/a' }] };
  assert.equal(receivesFiles(upload, 'allowed'), true);
  for (const change of [{attachments:[]},{senderIsBot:true},{groupOpenid:'other'},{senderId:''},{kind:'c2c'}])
    assert.equal(receivesFiles({...upload,...change},'allowed'),false);
  assert.equal(admitted(upload,'allowed'),false);
});
test('only paired group mentions are admitted', () => {
  assert.equal(admitted(message, 'allowed'), true);
  for (const change of [{ kind: 'c2c' }, { groupOpenid: 'other' }, { rawEventType: 'GROUP_MESSAGE_CREATE' }, { senderId: '' }])
    assert.equal(admitted({ ...message, ...change }, 'allowed'), false);
});
test('members and groups have distinct stable sessions', () => {
  assert.equal(sessionId('a', 'g', 'u'), sessionId('a', 'g', 'u'));
  assert.notEqual(sessionId('a', 'g', 'u'), sessionId('a', 'g', 'v'));
  assert.notEqual(sessionId('a', 'g', 'u'), sessionId('a', 'h', 'u'));
});
test('full-message mode recognizes self mentions but ignores chat, names and other mentions', () => {
  const full={...message,rawEventType:'GROUP_MESSAGE_CREATE'};
  assert.equal(admitted({...full,mentions:[{is_you:true}]},'allowed','123'),true);
  for(const content of ['<@123> do it','<@!123> do it'])assert.equal(admitted({...full,content},'allowed','123'),true);
  for(const change of [{content:'normal chat'},{content:'@cc do it'},{content:'<@1234> do it'},{mentions:[{is_you:false}]},{mentions:[{is_you:'true'}]}])
    assert.equal(admitted({...full,...change},'allowed','123'),false);
  for(const change of [{senderIsBot:true},{groupOpenid:'other'},{senderId:''},{rawEventType:'unknown'}])
    assert.equal(admitted({...full,mentions:[{is_you:true}],...change},'allowed','123'),false);
});
test('reply excludes reasoning, tools and previous turns', () => {
  const event = { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'thinking', text: 'private' }, { type: 'text', text: 'answer' }] } } };
  assert.equal(replyText([event], 1), 'answer');
  assert.equal(replyText([event], 2), '');
});
