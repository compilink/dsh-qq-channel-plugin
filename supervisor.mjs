import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const gateway = fileURLToPath(new URL('./channel.mjs', import.meta.url));

/** Keep one isolated gateway per instance; close waits for its process before releasing its port. */
export function supervise(root, restartDelayMs, logger, entry = gateway) {
  let child, closing, timer, stopped = false, failures = 0;
  const state = { active: null, pid: null, startedAt: null };
  function start() {
    // Preserve only host settings the Node runtime and gateway need.
    const env = { DSH_QQ_ROOT: root };
    for (const key of ['PATH','HOME','TMPDIR','LANG','TZ','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','SYSTEMROOT']) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    // Electron's Host forks its own executable. The QQ gateway needs its Node mode.
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    const startTime = Date.now();
    child = fork(entry, [], { env, execArgv: [], stdio: ['ignore','inherit','inherit','ipc'] });
    state.active = null;
    state.pid = child.pid ?? null;
    state.startedAt = startTime;
    child.on('message', msg => {
      if (msg?.type === 'workload' && Number.isSafeInteger(msg.active) && msg.active >= 0) state.active = msg.active;
    });
    child.on('error', () => logger.warn('QQ gateway process could not start'));
    closing = new Promise(resolve => child.once('close', () => {
      child = undefined; state.pid = null; state.active = null;
      if (!stopped) {
        failures = Date.now() - startTime > 60000 ? 0 : Math.min(5, failures + 1);
        const wait = Math.min(60000, restartDelayMs * (2 ** Math.max(0, failures - 1)));
        logger.warn('QQ gateway exited; restarting in %s ms', wait);
        timer = setTimeout(start, wait);
        timer.unref();
      }
      resolve();
    }));
  }
  start();
  return { state, async stop() {
    stopped = true; clearTimeout(timer);
    if (!child) return;
    const owned = child;
    const closed = closing;
    owned.kill('SIGTERM');
    const timeout = setTimeout(() => owned.kill('SIGKILL'), 5000);
    try { await closed; } finally { clearTimeout(timeout); }
  } };
}
