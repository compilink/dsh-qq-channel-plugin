import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { startControl, inject } from './session-control.mjs';
import { supervise } from './supervisor.mjs';
import { mountSettings } from './settings.mjs';
import { defaultDataRoot, instanceDirectories, usage } from './status.mjs';
import { validateRouting } from './routing.mjs';
export { inject };

/** Resolve the existing private configuration; only loopback control routes are accepted. */
export function instanceConfig(root) {
  const configFile = join(root, 'channel-config.json');
  if (!existsSync(configFile) || !existsSync(join(root, 'credentials.json'))) return;
  const config = JSON.parse(readFileSync(configFile, 'utf8'));
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(config.controlUrl);
  if (!match || +match[1] < 1024 || +match[1] > 65535 || config.rpcTransport !== 'local-control')
    throw new Error('invalid-local-control');
  if (!isAbsolute(config.cwd ?? '') || !isAbsolute(config.presetPath ?? '') || !/^[0-9a-f]{64}$/.test(config.presetSha256 ?? ''))
    throw new Error('invalid-workspace-or-preset');
  validateRouting(config);
  if (!existsSync(join(root, 'control-token')) ||
      (config.allowedGroups === undefined && !existsSync(join(root, 'paired-group.json')))) return;
  const { appId, appSecret } = JSON.parse(readFileSync(join(root, 'credentials.json'), 'utf8'));
  if (!appId || !appSecret) throw new Error('missing-qq-credentials');
  return { appId: String(appId), port: Number(match[1]), configFile, tokenFile: join(root, 'control-token'),
    stateFile: join(root, 'member-models.json') };
}
export async function apply(ctx, options = {}) {
  const root = options.dataRoot ?? defaultDataRoot();
  const scanMs = options.scanIntervalMs ?? 10000, retryMs = options.restartDelayMs ?? 2000;
  if (!isAbsolute(root) || ![scanMs,retryMs].every(n => Number.isSafeInteger(n) && n >= 100 && n <= 60000))
    throw new Error('invalid-qq-plugin-config');
  const workers = new Map();
  const problems = new Map();
  let scan, closed = false;
  async function discover() {
    for (const dir of instanceDirectories(resolve(root))) {
      if (closed || workers.has(dir)) continue;
      try {
        problems.delete(dir);
        const spec = instanceConfig(dir);
        if (!spec) continue;
        if ([...workers.values()].some(w => w.appId === spec.appId || w.port === spec.port))
          throw new Error('duplicate-qq-account-or-port');
        const release = await startControl(ctx, spec);
        if (closed) { await release(); return; }
        try {
          const gateway = supervise(dir, retryMs, ctx.logger);
          workers.set(dir, { gateway, release, appId: spec.appId, port: spec.port });
        } catch (e) { await release(); throw e; }
      } catch (e) {
        // JSON syntax messages can contain input, including credentials.
        const reason = ['invalid-local-control','invalid-workspace-or-preset','missing-qq-credentials',
          'duplicate-qq-account-or-port','invalid-control-token'].includes(e.message) ? e.message : 'invalid configuration or unavailable control port';
        problems.set(dir, reason);
        ctx.logger.warn('QQ instance %s not started: %s', dir, reason);
      }
    }
  }
  function schedule() {
    if (!scan && !closed) scan = discover().catch(() => ctx.logger.warn('QQ instance directory unavailable')).finally(() => { scan = undefined; });
    return scan;
  }
  if (ctx.inject) ctx.inject(['webServer', 'connection'], scope => {
    if (scope.get('connection.authentication') !== undefined) {
      scope.inject(['connection.authentication'], target => mountSettings(target, root, workers, problems, schedule));
    } else mountSettings(scope, root, workers, problems, schedule);
  });
  ctx.on('apply-updates/check-idle', check => {
    if (closed || scan) return check.block('QQ 正在检查或关闭实例');
    try {
      const dirs = new Set([...instanceDirectories(root), ...workers.keys()]);
      for (const dir of dirs) {
        const pending = usage(dir);
        const worker = workers.get(dir);
        const configured = existsSync(join(dir, 'credentials.json')) && existsSync(join(dir, 'channel-config.json'));
        if ((worker ? worker.gateway.state.active !== 0 : configured) || pending.active || pending.queued)
          return check.block('QQ 有活动、排队任务或网关正在启动');
      }
    } catch { check.block('QQ 状态暂不可用'); }
  });
  await ctx.effect(async () => {
    await schedule();
    const ticker = setInterval(schedule, scanMs);
    ticker.unref();
    return async () => {
      closed = true;
      clearInterval(ticker);
      await scan;
      await Promise.all([...workers.values()].map(async ({ gateway, release }) => {
        try { await gateway.stop(); } finally { await release(); }
      }));
      workers.clear();
    };
  });
}
