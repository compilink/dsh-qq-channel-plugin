import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { prepareInstance } from './instance-setup.mjs';
import { defaultDataRoot, instanceDirectories, usage } from './status.mjs';

const endpoint = '/local/qq-channel/settings';
const choices = ['standard', 'minimal', 'ptc', 'cordis'];

function presets(ctx) {
  const bases = [process.argv[1], ctx.get('profileContext')?.dir && join(ctx.get('profileContext').dir, 'package.json')].filter(path => path && isAbsolute(path));
  const found = new Map();
  for (const id of choices) {
    for (const base of [import.meta.url, ...bases]) {
      try {
        const path = createRequire(base).resolve('@deepseek-ai/dsh-web-app/presets/' + id + '.patch.yml');
        found.set(id, path);
        break;
      } catch (error) {
        if (!['MODULE_NOT_FOUND','ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error;
      }
    }
  }
  return found;
}

function readConfig(dir, name) {
  try { return JSON.parse(readFileSync(join(dir, name), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
}

export function statusRows(root, workers, problems) {
  return instanceDirectories(root).filter(dir => workers.has(dir) || problems.has(dir) || existsSync(join(dir, 'channel-config.json')))
    .map(dir => {
      const name = dir === root ? '主实例' : basename(dir);
      try {
        const cfg = readConfig(dir, 'channel-config.json');
        const connection = readConfig(dir, 'connection-status.json');
        const worker = workers.get(dir);
        const state = problems.has(dir) ? 'error' : !worker ? 'offline' : !worker.gateway.state.pid || worker.gateway.state.active === null || !(Date.parse(connection.time) >= worker.gateway.state.startedAt)
          ? 'starting' : ['online','disconnected','blocked'].includes(connection.state) ? connection.state : 'starting';
        return {name, state, updatedAt:typeof connection.time === 'string' ? connection.time : null, workspace:cfg.cwd, preset:cfg.preset,
          ...usage(dir), reason:problems.get(dir)};
      } catch { return {name, state:'error', reason:'实例状态文件暂时无法读取'}; }
    });
}

async function availablePort(used) {
  for (let tries=0; tries<12; tries++) {
    const server = createServer();
    const port = await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', () => {
        const selected = server.address().port;
        server.close(err => err ? fail(err) : done(selected));
      });
    });
    if (!used.has(port)) return port;
  }
  throw new FormError('无法分配本地控制端口，请重试');
}

class FormError extends Error {}

export async function createInstance(root, body, catalog) {
  const name = body?.instance, id = body?.appId, secret = body?.appSecret;
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) throw new FormError('实例名称只允许字母、数字、下划线和连字符');
  if (typeof id !== 'string' || !id.trim() || id.length > 128 || typeof secret !== 'string' || !secret.trim() || secret.length > 4096) throw new FormError('请填写 AppID 和 AppSecret');
  if (!Array.isArray(body.groups) || body.groups.length > 64 || body.groups.some(g => typeof g !== 'string' || !g.trim() || g.trim() !== g || g === '*' || g.length > 200)
    || typeof body.privateChat !== 'boolean' || (!body.groups.length && !body.privateChat)) throw new FormError('请指定允许的 QQ 群或启用私聊');
  const presetPath = catalog.get(body.preset);
  if (!presetPath) throw new FormError('这个 DSH 宿主没有对应的内置预设');
  const target = join(root, 'instances', name);
  if (existsSync(target)) throw new FormError('实例名称已使用，已有配置已保留');
  const used = new Set();
  for (const dir of instanceDirectories(root)) {
    if (String(readConfig(dir, 'credentials.json').appId) === id.trim()) throw new FormError('这个 QQ 账号已经配置');
    const url = readConfig(dir, 'channel-config.json').controlUrl;
    if (typeof url === 'string') used.add(Number(new URL(url).port));
  }
  const port = await availablePort(used);
  const parent = dirname(target);
  mkdirSync(parent, {recursive:true, mode:0o700});
  const staged = mkdtempSync(join(parent,'.qq-setup-'));
  try {
    // Derive private paths on the Host. Input from the settings form cannot select a host file path.
    const workspace = resolve(defaultDataRoot(), '../..', 'workspace', 'qq-' + name);
    prepareInstance({dir:staged, workspace, presetPath, preset:body.preset, port, instance:name, groups:body.groups,
      privateChat:body.privateChat, credentials:{appId:id.trim(), appSecret:secret}});
    renameSync(staged, target);
  } finally { rmSync(staged, {recursive:true, force:true}); }
}

function isBrowserOwner(ctx, peer, req) {
  if (!peer) return false;
  const browser = ctx.get?.('dshLocalBrowserOwner');
  if (browser?.matches(peer)) return true;
  const authentication = ctx.get?.('connection.authentication');
  if (!authentication) return peer === ctx.connection.browserPeer;
  // Modern DSH gives its browser, desktop shell, and API operators separate owner peers.
  // Reauthenticate just the supported UI cookie so an unrelated API credential cannot admit it.
  if (peer.principal?.kind !== 'owner' || typeof authentication.authenticate !== 'function') return false;
  const cookies = (req.headers.cookie ?? '').split(';').map(cookie => cookie.trim());
  for (const cookie of cookies) {
    if (!/^dsh-desktop-session=[A-Za-z0-9_-]{43}$/.test(cookie) &&
        !/^dsh-auth-[A-Za-z0-9_-]{43}=v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cookie)) continue;
    const result = authentication.authenticate({ headers: { host: req.headers.host, cookie } });
    if (result.peer === peer) return true;
  }
  return false;
}

export function mountSettings(ctx, root, workers, problems, schedule) {
  let creating = false;
  const send = (res, status, body) => {
    res.writeHead(status, {'content-type':'application/json; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff'});
    res.end(JSON.stringify(body));
  };
  return ctx.effect(() => ctx.webServer.register({ kind:'exact', path:endpoint, auth:'required', async handler(req, res) {
    if (req.url !== endpoint) return send(res,404,{error:'地址无效'});
    if (!['GET','POST'].includes(req.method)) return send(res,405,{error:'请求方法无效'});
    const admission = ctx.connection.admit(req);
    const peer = admission.peer;
    if (admission.rejection || !isBrowserOwner(ctx, peer, req)
      || !req.headers.cookie || req.headers['x-dsh-qq-settings'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') {
      return send(res, admission.rejection || 403, {error:'请从已登录的 DSH 设置打开 QQ 通道'});
    }
    const origin = req.headers.origin;
    if (origin && origin !== ctx.webServer.protocol + '//' + req.headers.host) return send(res,403,{error:'请求来源无效'});
    try {
      const catalog = presets(ctx);
      if (req.method === 'GET') return send(res,200,{instances:statusRows(root, workers, problems), presets:[...catalog.keys()]});
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res,415,{error:'请求格式无效'});
      if (creating) return send(res,409,{error:'正在创建实例，请稍后重试'});
      creating = true;
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16384) return send(res,413,{error:'表单过大'});
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new FormError('表单格式无效'); }
        await createInstance(root, body, catalog);
        await schedule();
        return send(res,201,{ok:true});
      } finally { creating = false; }
    } catch (e) { return send(res, e instanceof FormError ? 400 : 503, {error:e instanceof FormError ? e.message : '此宿主暂时无法读取或创建 QQ 实例'}); }
  }}));
}
