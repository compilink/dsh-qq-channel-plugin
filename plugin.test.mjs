import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, writeFile, mkdir, readFile, rm, cp, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { apply, instanceConfig } from './index.mjs';
import { supervise } from './supervisor.mjs';
import { dispatch } from './session-control.mjs';
const exec = promisify(execFile);
const log = { warn(){} };
async function eventually(check) {
  for (let i=0;i<150;i++) { if (await check()) return; await sleep(25); }
  assert.fail('timed out');
}
async function freePort() {
  const srv = createServer(); srv.listen(0,'127.0.0.1'); await once(srv,'listening');
  const port=srv.address().port; await new Promise(resolve => srv.close(resolve));return port;
}
function harness() {
  const effects=[], events=new Map(), workspaces = new Map();
  return { logger:log, on:(name,fn)=>events.set(name,fn), events,
    effect: async fn => { effects.push(await fn()); },
    close: async () => { for(const end of effects.splice(0).reverse()) await end(); },
    agentDefaultModel:{async saveSelection(){}},
    workspaceController:{create:async ({path})=>{
      workspaces.set(path,{id:path,path,attachSession:async()=>{}});
      return {created:false,workspace:{workspaceId:path}};
    }},workspaceRegistry:{get:id=>workspaces.get(id)},sessionPersistence:{list:async()=>[]}
  };
}
test('empty installation has no filesystem side effects or active gateway', async t => {
  const tmp=await mkdtemp(join(tmpdir(),'qq-empty-'));t.after(()=>rm(tmp,{recursive:true,force:true}));
  const root=join(tmp,'missing');const ctx=harness();
  await apply(ctx,{dataRoot:root}); const errors=[];
  ctx.events.get('apply-updates/check-idle')({block:s=>errors.push(s)});
  assert.deepEqual(errors,[]);assert(!existsSync(root));
  await mkdir(root);await writeFile(join(root,'queue.json'),'[{"state":"running"}]');
  ctx.events.get('apply-updates/check-idle')({block:s=>errors.push(s)});assert.equal(errors.length,1);
  await writeFile(join(root,'queue.json'),'broken');
  ctx.events.get('apply-updates/check-idle')({block:s=>errors.push(s)});assert.equal(errors.length,2);
  await ctx.close();
});
test('isolated gateway crash restarts it once; disposal cancels future restarts', async t => {
  const tmp=await mkdtemp(join(tmpdir(),'qq-child-'));t.after(()=>rm(tmp,{recursive:true,force:true}));
  const runner=join(tmp,'worker.mjs');
  await writeFile(runner,"process.send({type:'workload',active:0});setInterval(()=>{},10000);");
  const child=supervise(tmp,100,log,runner);
  try {
    await eventually(()=>child.state.active===0);
    const pid=child.state.pid;process.kill(pid,'SIGKILL');
    await eventually(()=>child.state.pid && child.state.pid!==pid && child.state.active===0);
    const newer=child.state.pid;await child.stop();assert.throws(()=>process.kill(newer,0),{code:'ESRCH'});
    await sleep(120);assert.equal(child.state.pid,null);
  } finally {await child.stop();}
});
test('install discovers new instances, reuses data, keeps tokens local and stops the second gateway on unload',async t=>{
  const tmp=await mkdtemp(join(tmpdir(),'qq-bundle-'));t.after(()=>rm(tmp,{recursive:true,force:true}));
  const pkg=join(tmp,'pkg'), root=join(tmp,'state'); await mkdir(pkg);
  for (const f of ['index','settings','instance-setup','status','supervisor','channel','routing','session-control','files','connection','text','delivery','policy','queue','inbox','progress','commands']) {
    await cp(new URL('./'+f+'.mjs',import.meta.url),join(pkg,f+'.mjs'));
  }
  const sdk=join(pkg,'node_modules','@tencent-connect','qqbot-nodejs');await mkdir(sdk,{recursive:true});
  await writeFile(join(sdk,'package.json'),JSON.stringify({type:'module',main:'index.js'}));
  await writeFile(join(sdk,'index.js'),"import {EventEmitter} from 'node:events';export class QQBot extends EventEmitter {start(){this.emit('ready')}stop(){}}");
  await cp(new URL('./node_modules/ipaddr.js',import.meta.url),join(pkg,'node_modules/ipaddr.js'),{recursive:true});
  const preset=join(tmp,'preset');await writeFile(preset,'fixture');
  const ctx=harness(), writes=ctx.agentDefaultModel.saveSelection;
  const plugin=await import(pathToFileURL(join(pkg,'index.mjs')));
  await plugin.apply(ctx,{dataRoot:root,scanIntervalMs:100});t.after(()=>ctx.close());
  const info=[];
  for(const [i,dir] of [root,join(root,'instances','two')].entries()){
    const port=await freePort();
    const args=['setup.mjs','--root',root,'--workspace',join(tmp,'workspace'+i),'--preset-file',preset,'--port',String(port),'--group','synthetic-group'];
    if (i) args.push('--instance','two');
    await exec(process.execPath,args,{cwd:new URL('.',import.meta.url)});
    assert.equal(instanceConfig(dir),undefined);
    const file=join(dir,'channel-config.json');const previous=await readFile(file);
    await exec(process.execPath,args,{cwd:new URL('.',import.meta.url)});assert.deepEqual(await readFile(file),previous);
    await writeFile(join(dir,'credentials.json'),JSON.stringify({appId:'test-id-'+i,appSecret:'synthetic'}),{mode:0o600});
    await eventually(async()=>{try{return JSON.parse(await readFile(join(dir,'channel-status.json'),'utf8')).state==='ready'}catch{return false}});
    info.push({dir,port});
    const res=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST'});assert.equal(res.status,401);
  }
  const pending=join(info[1].dir,'queue.json');await writeFile(pending,'[{"state":"queued"}]');
  const blocked=[];ctx.events.get('apply-updates/check-idle')({block:s=>blocked.push(s)});
  assert.equal(blocked.length,1);
  await writeFile(pending,'[]');await eventually(()=>{
    const blocks=[];ctx.events.get('apply-updates/check-idle')({block:s=>blocks.push(s)});return !blocks.length;
  });
  await ctx.close();assert.equal(ctx.agentDefaultModel.saveSelection,writes);
  for(const {port} of info) await assert.rejects(fetch('http://127.0.0.1:'+port));
});
test('one instance cannot use its control credential to prompt another workspace',async()=>{
  let released=0,prompts=0;
  const ctx={sessionQuery:{observeSession:async()=>({header:{cwd:'/other'},[Symbol.dispose]:()=>released++})},sessionController:{prompt:async()=>prompts++}};
  await assert.rejects(dispatch(ctx,'session.prompt',{sessionId:'qq-full-'+'f'.repeat(32)}, {},{cwd:'/own'}),/invalid-qq-session-owner/);
  assert.equal(released,1);assert.equal(prompts,0);
});

test('status CLI follows the package symlink installed by an isolated package manager', async t=>{
  const tmp=await mkdtemp(join(tmpdir(),'qq-cli-'));t.after(()=>rm(tmp,{recursive:true,force:true}));
  const entry=join(tmp,'status.mjs'),root=join(tmp,'root');
  await symlink(new URL('./status.mjs',import.meta.url),entry);
  const {stdout}=await exec(process.execPath,[entry,root]);
  assert.deepEqual(JSON.parse(stdout),{ directory:root, configured:false, lastState:null, updatedAt:null, active:0, queued:0 });
  assert.equal(existsSync(root),false);
});
