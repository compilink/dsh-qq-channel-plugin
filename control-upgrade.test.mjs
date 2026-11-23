import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatch, installGuard, ensureWorkspace, attachStoredQQSessions } from './session-control.mjs';
const id = 'qq-full-' + 'a'.repeat(32);
test('new session API maps create, prompt, history and model selection without leaking leases', async () => {
  let disposed = 0, prompt, createdSession = false;
  const owned = { cwd: "/qq", workspaceTitle: "QQ" };
  const ctx = {
    workspaceController: { create: async () => ({created:false, workspace:{workspaceId:'qq-w'}}) },
    workspaceRegistry: { get: () => ({id:'qq-w'}) },
    sessionQuery: { observeSession: async () => {
      if (!createdSession) throw Object.assign(new Error('missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' });
      return { header: { cwd: "/qq" }, cursor: 8, [Symbol.dispose]() { disposed++; } };
    } },
    sessionController: {
      create: async p => { createdSession = true; return p; },
      prompt: async p => { prompt = p; return { accepted: true }; },
      page: async p => { assert.equal(p.throughSeq, 8); return { records: [{ event: { seq: 8 } }], hasMore: true }; },
      modelCatalog: async () => ({ default: { model: 'default' }, groups: [] }),
      projections: async () => ({ values: { modelSelection: { next: { model: 'member' } } } }),
    },
  };
  const created = await dispatch(ctx, 'session.create', { sessionId: id, cwd:'/qq' }, {}, {cwd:'/qq',workspaceTitle:'QQ 对话'});
  assert.equal(created.sessionId, id); assert.equal(created.workspaceId,'qq-w'); assert.equal(created.cwd,undefined);
  await assert.rejects(dispatch(ctx,'session.create',{sessionId:id,cwd:'/other'},{},{cwd:'/qq'}), /path-mismatch/);
  await dispatch(ctx, 'session.prompt', { sessionId: id, content: [] }, {}, owned);
  assert.match(prompt.requestId, /^[a-f0-9-]{36}$/);
  assert.equal((await dispatch(ctx, 'session.history', { sessionId: id }, {}, owned)).events[0].event.seq, 8);
  assert.equal(disposed, 3);
  assert.equal((await dispatch(ctx, 'session.models', { sessionId: id }, {}, owned)).current.model, 'member');
  await assert.rejects(dispatch(ctx, 'session.create', { sessionId: 'web-session' }, {}), /invalid-session/);
  await assert.rejects(dispatch(ctx, 'session.delete', { sessionId: id }, {}, owned), /unsupported/);
});
test('workspace setup preserves existing title and migrates member roots and QQ children only', async () => {
  const attached = []; let renamed = 0;
  const workspace = {id:'qq-w',path:'/qq',attachSession:async id=>attached.push(id)};
  const ctx = { workspaceController:{create:async()=>({created:false,workspace:{workspaceId:'qq-w'}}),rename:async()=>renamed++},
    workspaceRegistry:{get:()=>workspace}, sessionPersistence:{list:async()=>[
      {header:{id,cwd:'/qq'}},{header:{id:'qq-smoke-test',cwd:'/qq'}},
      {header:{id:'qq-full-'+'b'.repeat(32),cwd:'/else'}},
      {header:{id:'qq-full-'+'c'.repeat(32),cwd:'/qq',parentSession:'parent'}},
      {header:{id:'child',cwd:'/qq',parentSession:id}}
    ]} };
  assert.equal(await ensureWorkspace(ctx,'/qq','QQ 对话'),workspace); assert.equal(renamed,0);
  await attachStoredQQSessions(ctx,workspace); assert.deepEqual(attached,[id,'child']);
  ctx.workspaceController.create=async()=>({created:true,workspace:{workspaceId:'qq-w'}});
  await ensureWorkspace(ctx,'/qq','QQ 对话'); assert.equal(renamed,1);
});
test('smoke sessions use the independent test workspace and reject the production directory', async () => {
  let path;
  const ctx={workspaceController:{create:async p=>{path=p.path;return{created:false,workspace:{workspaceId:'test'}};}},workspaceRegistry:{get:()=>({id:'test'})},sessionController:{create:async p=>p},sessionQuery:{observeSession:async()=>{throw Object.assign(new Error('missing'),{code:'SESSION_QUERY_SESSION_NOT_FOUND'});}}};
  const payload={sessionId:'qq-smoke-'+'a'.repeat(36),cwd:'/tests'};
  const config={testCwd:'/tests',testWorkspaceTitle:'测试'};
  const value=await dispatch(ctx,'session.create',payload,{},config);
  assert.equal(path,'/tests');assert.equal(value.workspaceId,'test');assert.equal(value.cwd,undefined);
  await assert.rejects(dispatch(ctx,'session.create',{...payload,cwd:'/qq'},{},config),/path-mismatch/);
});
test('QQ selection suppresses only its own global default writes', async () => {
  let writes = 0;
  const service = { async saveSelection() { writes++; } };
  const guard = installGuard(service);
  await guard.run(async () => { await service.saveSelection(); return { result: { ok: true } }; });
  assert.equal(writes, 0);
  await service.saveSelection();
  assert.equal(writes, 1);
  guard.dispose();
});
test('multiple bot bridges share the guard and independent disposal preserves default writes', async () => {
  let writes = 0;
  const service = { async saveSelection() { writes++; } }, original = service.saveSelection;
  const first = installGuard(service), second = installGuard(service);
  first.dispose(); first.dispose();
  await second.run(async () => { await service.saveSelection(); return { result: { ok: true } }; });
  assert.equal(writes, 0);
  await service.saveSelection(); assert.equal(writes, 1);
  second.dispose(); assert.equal(service.saveSelection, original);
  await service.saveSelection(); assert.equal(writes, 2);
});
