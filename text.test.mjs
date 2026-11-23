import test from 'node:test';
import assert from 'node:assert/strict';
import {splitText,createTextSender} from './text.mjs';

test('empty, exact and over-limit ASCII, Chinese and emoji preserve all characters',()=>{
  for(const text of ['', 'x'.repeat(3500), 'x'.repeat(3501), '汉'.repeat(6000), '😀🧑🏽‍💻\r\n'.repeat(1200)]) {
    const parts=splitText(text,3500,3500);
    assert.equal(parts.join(''),text);
    for(const part of parts){assert.ok(part.length<=3500);assert.ok(Buffer.byteLength(part)<=3500);assert.ok(part.isWellFormed());}
  }
});
test('paragraphs take precedence over lines, with hard cuts for unbroken text',()=>{
  assert.deepEqual(splitText('abcdef\n\nghijklmnop',12,100),['abcdef\n\n','ghijklmnop']);
  assert.deepEqual(splitText('abcdef\nghijklmnop',12,100),['abcdef\n','ghijklmnop']);
  assert.deepEqual(splitText('abcdefghijklmnop',8,100),['abcdefgh','ijklmnop']);
  assert.throws(()=>splitText('x',1,3500),/invalid-text-limits/);
  assert.throws(()=>createTextSender({maxChars:10,maxBytes:10,intervalMs:-1}),/invalid-text-interval/);
});
test('more than five parts use proactive targets, preserve order and allow status between parts',async()=>{
  let now=0;const sent=[];
  const sender=createTextSender({maxChars:10,maxBytes:10,intervalMs:4000,now:()=>now,sleep:async ms=>{now+=ms;},send:async(target,text)=>{sent.push({target,text,time:now});return{id:'ok'};}});
  const target={scope:'group',targetId:'g',msgId:'m'};
  await Promise.all([sender(target,'a'.repeat(65)),sender(target,'short')]);
  assert.equal(sent.length,8);assert.equal(sent.filter(r=>r.text!=='short').map(r=>r.text).join(''),'a'.repeat(65));
  assert.ok(sent.filter(r=>r.text!=='short').every(r=>r.target.msgId===undefined));
  assert.equal(sent[1].text,'short');assert.equal(sent[1].target.msgId,'m');
  assert.deepEqual(sent.map(r=>r.time),[0,4000,8000,12000,16000,20000,24000,28000]);
});
test('failed segment stops without retries; later reply still sends',async()=>{
  let count=0;
  const sender=createTextSender({maxChars:10,maxBytes:10,intervalMs:0,send:async()=>{if(++count===2)throw Object.assign(new Error('denied'),{bizCode:40034105});return{id:'ok'};}});
  const t={scope:'group',targetId:'g'};
  await assert.rejects(sender(t,'a'.repeat(30)),e=>e.sentTextParts===1&&e.totalTextParts===3&&e.bizCode===40034105);
  assert.equal(count,2);await sender(t,'new');assert.equal(count,3);
});
test('unconfirmed delivery is not counted as successful',async()=>{
  const sender=createTextSender({maxChars:10,maxBytes:10,intervalMs:0,send:async()=>({})});
  await assert.rejects(sender({scope:'group',targetId:'g'},'text'),e=>e.sentTextParts===0&&e.message==='text-delivery-unconfirmed');
});
