import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

// Async-local scope suppresses only this endpoint's default write, including awaits.
const guards = new WeakMap();
const sessionCreations = new WeakMap();
export function installGuard(service) {
  let shared = guards.get(service);
  if (!shared) {
  const scope = new AsyncLocalStorage();
  const original = service.saveSelection;
  if (typeof original !== 'function') throw new Error('incompatible-default-model-service');
  const guarded = async function (...args) {
    const state = scope.getStore();
    if (state) { state.intercepted = true; return; }
    return original.apply(this, args);
  };
  service.saveSelection = guarded;
  shared = { scope, original, guarded, users: 0 };
  guards.set(service, shared);
  }
  shared.users++;
  let disposed = false;
  return {
    run: async operation => {
      const state = { intercepted: false };
      const result = await shared.scope.run(state, operation);
      if (result.result?.ok && !state.intercepted) throw new Error('incompatible-model-selection');
      return result;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (--shared.users === 0) {
        if (service.saveSelection === shared.guarded) service.saveSelection = shared.original;
        shared.scope.disable(); guards.delete(service);
      }
    },
  };
}

export const inject = ['sessionController', 'sessionQuery', 'agentDefaultModel', 'workspaceController', 'workspaceRegistry', 'sessionPersistence'];
export async function startControl(ctx, config) {
  const { port, tokenFile, stateFile } = config;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !tokenFile || !stateFile)
    throw new Error('invalid-session-control-config');
  const token = readFileSync(tokenFile, 'utf8').trim();
  if (token.length < 32) throw new Error('invalid-control-token');
  const choices = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
  const channelConfig = JSON.parse(readFileSync(config.configFile, 'utf8'));
  if (!channelConfig.workspaceTitle || !channelConfig.cwd) throw new Error('invalid-qq-workspace-config');
  const workspace = await ensureWorkspace(ctx, channelConfig.cwd, channelConfig.workspaceTitle);
  await attachStoredQQSessions(ctx, workspace);
  const guard = installGuard(ctx.agentDefaultModel);
  const server = createServer(async (req, res) => {
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    const supplied = Buffer.from(req.headers.authorization ?? '');
    const expected = Buffer.from(`Bearer ${token}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return send(401, { error: 'unauthorized' });
    if (req.method !== 'POST' || !['/select', '/restore', '/rpc'].includes(req.url)) return send(404, { error: 'not-found' });
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 262144) return send(413, { error: 'too-large' });
      }
      const body = JSON.parse(raw);
      if (req.url === '/rpc') {
        const value = await dispatch(ctx, body.method, body.payload, choices, channelConfig);
        return send(200, { result: { ok: true, value } });
      }
      if (!/^qq-full-[a-f0-9]{32}$/.test(body.sessionId)) return send(400, { error: 'invalid-session' });
      await verifyOwner(ctx, body.sessionId, channelConfig);
      const selected = req.url === '/restore' ? choices[body.sessionId] : body.selection;
      if (!selected) return send(200, { ok: true });
      if (typeof selected.provider !== 'string' || typeof selected.model !== 'string'
        || (selected.reasoningEffort !== undefined && typeof selected.reasoningEffort !== 'string'))
        return send(400, { error: 'invalid-selection' });
      const payload = { sessionId: body.sessionId, provider: selected.provider, model: selected.model,
        ...(selected.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort }) };
      const result = await guard.run(async () => ({ result: { ok: true, value: await ctx.sessionController.selectModel(payload) } }));
      if (!result.result.ok) return send(400, { error: result.result.error.code });
      if (req.url === '/select') {
        const next = { ...choices, [body.sessionId]: result.result.value.selected };
        writeFileSync(`${stateFile}.tmp`, JSON.stringify(next) + '\n', { mode: 0o600 });
        renameSync(`${stateFile}.tmp`, stateFile);
        Object.assign(choices, next);
      }
      send(200, { ok: true, selected: result.result.value.selected });
    } catch (error) {
      const code = /^[a-zA-Z0-9_/-]{1,80}$/.test(error.code ?? '') ? error.code : 'session-control-failed';
      ctx.logger.warn('QQ local request failed: %s', String(error));
      send(500, { error: code, result: { ok: false, error: { code } } });
    }
  });
  server.requestTimeout = 15000;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  } catch (error) { guard.dispose(); throw error; }
  return async () => {
    await new Promise(resolve => server.close(resolve));
    guard.dispose();
  };
}

/** Only the QQ-owned session operations used by the local channel are exposed. */
export async function dispatch(ctx, method, payload, choices, channelConfig) {
  if (!payload || !/^qq-(?:full-[a-f0-9]{32}|(?:file-)?smoke-[a-f0-9-]{36})$/.test(payload.sessionId))
    throw new Error('invalid-session');
  const service = ctx.sessionController;
  const signal = AbortSignal.timeout(15000);
  if (method !== 'session.create') await verifyOwner(ctx, payload.sessionId, channelConfig);
  switch (method) {
    case 'session.create': {
      const member = payload.sessionId.startsWith('qq-full-');
      const path = member ? channelConfig.cwd : channelConfig.testCwd;
      const title = member ? channelConfig.workspaceTitle : channelConfig.testWorkspaceTitle;
      if (!path || !title || payload.cwd !== path) throw new Error('qq-workspace-path-mismatch');
      const workspace = await ensureWorkspace(ctx, path, title);
      return ensureConversation(ctx, payload, workspace, signal);
    }
    case 'session.prompt':
      return service.prompt({ ...payload, requestId: crypto.randomUUID() }, signal);
    case 'session.history': {
      const observation = await ctx.sessionQuery.observeSession(payload.sessionId, { signal, projectionMode: 'none' });
      let cursor;
      try { cursor = observation.cursor; } finally { observation[Symbol.dispose](); }
      const page = await service.page({ address: { kind: 'session', sessionId: payload.sessionId },
        throughSeq: cursor, maxMessages: payload.maxMessages ?? 4 }, signal);
      return { events: page.records, hasMore: page.hasMore };
    }
    case 'session.models': {
      const catalog = await service.modelCatalog();
      const projections = await service.projections({ sessionId: payload.sessionId }, signal);
      return { ...catalog, current: projections?.values?.modelSelection?.next ?? choices[payload.sessionId] ?? catalog.default };
    }
    default: throw new Error('unsupported-qq-method');
  }
}

/** QQ identities remain stable after their first turn; Web creation only reuses blank conversations. */
async function ensureConversation(ctx, payload, workspace, signal) {
  const service = ctx.sessionController;
  let pending = sessionCreations.get(service);
  if (!pending) { pending = new Map(); sessionCreations.set(service, pending); }
  const operation = (pending.get(payload.sessionId) ?? Promise.resolve()).then(async () => {
    let observation;
    try {
      observation = await ctx.sessionQuery.observeSession(payload.sessionId, { signal, projectionMode: 'none' });
    } catch (error) {
      if (error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error;
      const created = await service.create({ sessionId: payload.sessionId, workspaceId: workspace.id, agentPreset: payload.agentPreset });
      if (created.sessionId !== payload.sessionId) throw new Error('qq-session-identity-changed');
      return created;
    }
    try {
      if (observation.header.cwd !== payload.cwd) throw new Error('qq-workspace-path-mismatch');
      if (observation.header.origin === 'subagent' || observation.header.parentSession) throw new Error('invalid-qq-session-owner');
    } finally { observation[Symbol.dispose](); }
    await workspace.attachSession(payload.sessionId);
    return { sessionId: payload.sessionId };
  });
  const settled = operation.then(() => undefined, () => undefined);
  pending.set(payload.sessionId, settled);
  try { return await operation; }
  finally { if (pending.get(payload.sessionId) === settled) pending.delete(payload.sessionId); }
}

/** Reuse the canonical directory registration without renaming user-owned workspaces. */
export async function ensureWorkspace(ctx, path, title) {
  const result = await ctx.workspaceController.create({ path });
  if (result.created) await ctx.workspaceController.rename({ workspaceId: result.workspace.workspaceId, title });
  const workspace = ctx.workspaceRegistry.get(result.workspace.workspaceId);
  if (!workspace) throw new Error('qq-workspace-not-found');
  return workspace;
}

/** Only attach QQ member roots in this directory; preserve archives, logs and child sessions. */
export async function attachStoredQQSessions(ctx, workspace) {
  const snapshots = await ctx.sessionPersistence.list();
  for (const { header } of snapshots) {
    if (header.cwd === workspace.path && ((/^qq-full-[a-f0-9]{32}$/.test(header.id) && !header.parentSession)
      || /^qq-full-[a-f0-9]{32}$/.test(header.parentSession ?? '')))
      await workspace.attachSession(header.id);
  }
}

async function verifyOwner(ctx, id, config) {
  const observation = await ctx.sessionQuery.observeSession(id, { signal: AbortSignal.timeout(15000), projectionMode: 'none' });
  try {
    const cwd = id.startsWith('qq-full-') ? config.cwd : config.testCwd;
    if (!cwd || observation.header.cwd !== cwd || observation.header.parentSession || observation.header.origin === 'subagent')
      throw new Error('invalid-qq-session-owner');
  } finally { observation[Symbol.dispose](); }
}
