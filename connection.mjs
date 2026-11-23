// Adapter for the pinned qqbot-nodejs 1.0.4 gateway transport.
export function monitorConnection({ bot, config, persist, log, restart, now = Date.now }) {
  for (const key of ['tickMs', 'staleMs', 'recoverMs']) {
    if (!Number.isFinite(config[key]) || config[key] <= 0) throw Error(`invalid-connection-${key}`);
  }
  let socket, lastPacket = now(), offlineSince = now(), ready = false, blocked = false, restarting = false;
  function emit(event, extra = {}) { log(JSON.stringify({ time: new Date(now()).toISOString(), event, ...extra })); }
  const logger = Object.fromEntries(['info', 'warn', 'error', 'debug'].map(level => [level, value => {
    const text = String(value);
    const close = text.match(/WebSocket closed: (\d+)/);
    if (close) {
      ready = false;
      const code = Number(close[1]);
      if (code === 4914 || code === 4915) blocked = true;
      emit('gateway-closed', { code });
    } else if (/Max reconnect attempts/.test(text)) emit('reconnect-exhausted');
    else if (/Connection failed|WebSocket error|token.*failed/i.test(text)) emit('connection-error');
    // Deliberately omit raw SDK strings: they can contain tokens, URLs and messages.
  }]));
  const onReady = () => { ready = true; blocked = false; lastPacket = now(); offlineSince = null; emit('gateway-ready'); };
  bot.on('ready', onReady);
  bot.on('resumed', onReady);
  function packet() { lastPacket = now(); }
  function tick() {
    const current = bot.gateway?.currentWs;
    if (socket !== current) {
      socket?.off('message', packet);
      socket = current;
      socket?.on('message', packet);
    }
    const online = ready && socket?.readyState === 1 && now() - lastPacket < config.staleMs;
    if (online) offlineSince = null;
    else offlineSince ??= now();
    const state = blocked ? 'blocked' : online ? 'online' : 'disconnected';
    persist({ state, time: new Date(now()).toISOString(), lastPacketAt: new Date(lastPacket).toISOString(), offlineSince, blocked });
    if (!blocked && !restarting && offlineSince !== null && now() - offlineSince >= config.recoverMs) {
      restarting = true;
      emit('connection-watchdog-restart');
      restart();
    }
  }
  return { logger, tick, stop() { socket?.off('message', packet); } };
}
