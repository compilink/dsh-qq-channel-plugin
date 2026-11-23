import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { monitorConnection } from './connection.mjs';
import { Progress } from './progress.mjs';
import { createTextSender } from './text.mjs';
import { Inbox } from './inbox.mjs';
import { admitted, receivesFiles } from './policy.mjs';
import { routeMessage, validateRouting } from './routing.mjs';
import { ConversationQueue } from './queue.mjs';

for (const answer of ['处理完毕', '这是长回复测试😀\n\n'.repeat(1500).trim(), '附件关联测试', '文字发送失败', '文件发送失败']) test(`assembled channel handles ${answer.slice(0, 10)} without an extra model call`, async () => {
  const source = readFileSync(new URL('./channel.mjs', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '');
  const config = { cwd:'/data/workspace/qq', preset:'standard', presetPath:'/preset', presetSha256:'hash', api:'http://dsh', controlUrl:'http://control', maxInputChars:8000,maxReplyChars:3500,maxConcurrent:2,dedupLimit:100,pollMs:1,files:{maxBytes:52428800},progress:{heartbeatMs:300000,stageIntervalMs:60000,tickMs:1000} };
  const replies=[], handlers={}, files={}, fileTargets=[]; let prompted=0, release, promptContent;
  const waiting = new Promise(resolve=>{release=resolve;});
  config.maxReplyBytes=3500; config.textIntervalMs=0;
  config.connection={tickMs:10000,staleMs:120000,recoverMs:180000};
  const routeLegacy = (...args) => {
    const route = routeMessage(...args);
    if (route) route.id = route.owner = args[0].senderId === 'other' ? 'qq-full-other' : 'qq-full-test';
    return route;
  };
  const ctx=vm.createContext({ routeMessage: routeLegacy, validateRouting, ConversationQueue, monitorConnection, Progress, Inbox, receivesFiles, createTextSender, console, Buffer, URL, AbortSignal, Date, Set, Map,
    process:{argv:[],on(){}},
    readFileSync:path=>path.endsWith('channel-config.json')?JSON.stringify(config):path.endsWith('credentials.json')?'{}':path.endsWith('paired-group.json')?'{"groupOpenid":"test-group"}':'safe',
    writeFileSync:(path,value)=>{files[path]=value;},renameSync:(a,b)=>{files[b]=files[a];},existsSync:()=>false,mkdirSync(){},
    randomUUID:()=> 'uuid',createHash:()=>({update(){return this;},digest:()=> 'hash'}),
    admitted,sessionId:(_a,_g,user)=> user==='other'?'qq-full-other':'qq-full-test',attachmentsOf:m=>m.attachments??[],
    replyText:()=> answer,command:()=>{throw Error('status must not enter commands');},
    prepareFiles:async(_base,id,m)=>({directory:'/transfer',outbox:'/outbox',files:(m.attachments??[]).map(a=>({name:a.filename,path:`/${id}/${a.filename}`,bytes:12}))}),deliver:async(_t,_c,send)=>{await send({name:'result.docx',buffer:Buffer.from('result')});return{sent:1,skipped:0};},transferFor(){},outgoingFiles(){},
    delay:()=>waiting,setInterval:()=>1,clearInterval(){},
    fetch:async(url,request)=>{
      if(url.startsWith('http://control'))return{json:async()=>({ok:true})};
      const {method,payload}=JSON.parse(request.body);let value={};
      if(method==='session.prompt'){prompted++;promptContent=payload.content[0].text;}
      if(method==='session.history')value={events:prompted?[{event:{seq:1,type:'turn/start',data:{turn:1}}},{event:{seq:2,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}}]:[]};
      return{json:async()=>({result:{ok:true,value}})};
    },
    QQBot:class{on(name,fn){handlers[name]=fn;}async start(){}stop(){}async sendText(target,text){
      if(text===answer){assert.equal(target.msgId,undefined);if(answer==='文字发送失败')throw Object.assign(new Error('text-rejected'),{bizCode:40034005});}
      replies.push({target,text});return{id:'sent'};
    }async sendFile(target){fileTargets.push(target);if(answer==='文件发送失败')throw Error('file-not-delivered');return{message:{id:'file-sent'}};}},
  });
  await vm.runInContext(`(async()=>{${source}})()`,ctx);
  const msg={kind:'group',groupOpenid:'test-group',rawEventType:'GROUP_MESSAGE_CREATE',mentions:[{is_you:true}],messageId:'one',content:'请处理文件',senderId:'user',replyTarget:{scope:'group',targetId:'test-group',msgId:'one'}};
  await handlers.message(null,{...msg,messageId:'chat',mentions:[],content:'ordinary chat'});
  await handlers.message(null,{...msg,messageId:'other-mention',mentions:[{is_you:false}],content:'@other'});
  assert.equal(replies.length,0);assert.equal(prompted,0);
  if(answer==='附件关联测试') {
    const upload={...msg,mentions:[],content:'',messageId:'upload',rawEventType:'GROUP_MESSAGE_CREATE',attachments:[{filename:'script.docx'}]};
    await handlers.message(null,upload);
    const replyCount=replies.length;
    await handlers.message(null,upload);
    assert.equal(replies.length,replyCount);assert.equal(prompted,0);
    await handlers.message(null,{...upload,messageId:'other-upload',senderId:'other',attachments:[{filename:'private.docx'}]});
    assert.match(replies[0].text,/已收到文件/);assert.equal(prompted,0);
    replies.length=0;
  }
  const running=handlers.message(null,msg);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(prompted,1);assert.equal(replies.length,0);
  await handlers.message(null,{...msg,rawEventType:'GROUP_AT_MESSAGE_CREATE'});
  assert.equal(prompted,1);
  if(answer==='附件关联测试') {
    assert.match(promptContent,/script.docx/);assert.doesNotMatch(promptContent,/private.docx/);
    const pending=JSON.parse(files['/data/plugins/qqbot/pending-inbox.json']);
    assert.equal(pending['qq-full-test'].length,0);assert.equal(pending['qq-full-other'].length,1);
  }
  await handlers.message(null,{...msg,messageId:'two',content:'/status'});
  assert.match(replies.at(-1).text,/任务 .*已运行/);assert.equal(prompted,1);
  release();await running;
  assert.equal(fileTargets.length,1);assert.equal(fileTargets[0].msgId,undefined);
  if(!answer.endsWith('发送失败'))assert.equal(replies.slice(1).map(r=>r.text).join(''),answer);
  else {
    assert.equal(replies.at(-1).target.msgId,undefined);
    const status=JSON.parse(files['/data/plugins/qqbot/channel-status.json']);
    assert.equal(status.state,'request-failed');
    assert.equal(status.phase,answer==='文字发送失败'?'sending-text':'sending-files');
    assert.equal(status.sentFiles,answer==='文字发送失败'?1:0);
    if(answer==='文件发送失败')assert.ok(replies.some(r=>r.text===answer));
  }
  assert.equal(prompted,1);
  const state=JSON.parse(files['/data/plugins/qqbot/progress.json']);
  assert.equal(state['qq-full-test'].active,false);
  assert.equal(state['qq-full-test'].stage,answer.endsWith('发送失败')?'处理已结束，但结果发送未完成；可用 /files 补发文件':'本次处理和发送已完成');
});
