import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { dispatch } from './session-control.mjs';

const sessionId = 'qq-full-' + 'a'.repeat(32);
const payload = {sessionId,cwd:'/qq',agentPreset:'standard'};
const config = {cwd:'/qq',workspaceTitle:'QQ'};
function fixture({exists=true,header={id:sessionId,cwd:'/qq'},failure}={}) {
  const state={creates:0,disposes:0,attaches:0};
  const workspace={id:'w',async attachSession(){state.attaches++;}};
  const ctx={
    workspaceController:{create:async()=>({created:false,workspace:{workspaceId:'w'}})},
    workspaceRegistry:{get:()=>workspace},
    sessionQuery:{async observeSession(){
      if(failure)throw failure;
      if(!exists)throw Object.assign(new Error('missing'),{code:'SESSION_QUERY_SESSION_NOT_FOUND'});
      return {header,cursor:100,events:[{type:'turn/start'}],[Symbol.dispose](){state.disposes++;}};
    }},
    sessionController:{async create(request){state.creates++;await delay(5);exists=true;return{sessionId:request.sessionId};}},
  };
  return {ctx,state};
}
test('an existing QQ conversation keeps its identity and history without Web blank-session creation',async()=>{
  const {ctx,state}=fixture();
  assert.deepEqual(await dispatch(ctx,'session.create',payload,{},config),{sessionId});
  assert.deepEqual(state,{creates:0,disposes:1,attaches:1});
});
test('concurrent first requests create one QQ conversation and then reuse it',async()=>{
  const {ctx,state}=fixture({exists:false});
  const results=await Promise.all(Array.from({length:4},()=>dispatch(ctx,'session.create',payload,{},config)));
  assert.ok(results.every(value=>value.sessionId===sessionId));
  assert.deepEqual(state,{creates:1,disposes:3,attaches:3});
});
test('a failed or incompatible existing read never creates a replacement conversation',async()=>{
  const failure=Object.assign(new Error('unreadable'),{code:'SESSION_QUERY_CORRUPT'});
  const {ctx,state}=fixture({failure});
  await assert.rejects(dispatch(ctx,'session.create',payload,{},config),error=>error===failure);
  assert.equal(state.creates,0);
});
test('a stored conversation in another directory or owned by a parent is refused and its lease released',async()=>{
  for(const header of [{id:sessionId,cwd:'/other'},{id:sessionId,cwd:'/qq',origin:'subagent',parentSession:'parent'}]){
    const {ctx,state}=fixture({header});
    await assert.rejects(dispatch(ctx,'session.create',payload,{},config),/qq-workspace-path-mismatch|invalid-qq-session-owner/);
    assert.deepEqual(state,{creates:0,disposes:1,attaches:0});
  }
});
test('creation cannot silently return a different identity',async()=>{
  const {ctx}=fixture({exists:false});
  ctx.sessionController.create=async()=>({sessionId:'different'});
  await assert.rejects(dispatch(ctx,'session.create',payload,{},config),/qq-session-identity-changed/);
});
