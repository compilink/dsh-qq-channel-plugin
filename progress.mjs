import { createHash } from 'node:crypto';

// Only fixed labels leave the collector; arguments, outputs and reasoning stay private.
export function activity(event) {
  if (event.type === 'approval/asked') return '遇到权限配置异常，任务暂时受阻';
  if (event.type === 'approval/decided') return '正在处理';
  if (event.type === 'compaction/start') return '正在整理对话上下文';
  if (event.type === 'llm/retry' || event.type === 'llm/retry-started') return '模型连接正在重试';
  if (event.type === 'tool/result' || event.type === 'compaction/end') return '正在处理';
  if (event.type !== 'tool/call') return undefined;
  const name = event.data.name;
  if (name === 'documents') {
    let args;
    try { args = JSON.parse(event.data.arguments); } catch { return '正在处理文档'; }
    return ({ read: '正在读取文档', create: '正在生成文档', edit: '正在修改文档', render: '正在生成文档预览' })[args?.operation] ?? '正在处理文档';
  }
  return ({ read_file: '正在读取文件', read_image: '正在查看图片', write_file: '正在写入文件', edit_file: '正在修改文件', apply_patch: '正在修改文件', web_search: '正在检索资料', web_fetch: '正在读取网页', bash: '正在执行处理步骤', shell: '正在执行处理步骤', ask_user_question: '正在等待补充信息' })[name] ?? '正在执行处理步骤';
}

export function describe(task, now = Date.now()) {
  if (!task) return '暂无你的任务进度记录。';
  const minutes = Math.floor(((task.endedAt ?? now) - task.startedAt) / 60000);
  const elapsed = minutes ? `${minutes} 分钟` : '不足 1 分钟';
  const stale = task.active && now - task.lastEventAt >= 300000
    ? ` 最近 ${Math.floor((now - task.lastEventAt) / 60000)} 分钟没有新的运行事件。` : '';
  const recent = task.active && task.stage === '正在处理' && task.lastAction ? ` 最近操作：${task.lastAction}。` : '';
  return `任务 ${task.label}｜${task.stage}。${task.active ? '已运行' : '耗时'} ${elapsed}。${recent}${stale}`;
}

export class Progress {
  constructor({ records = {}, config, persist, send, now = Date.now }) {
    for (const key of ['heartbeatMs', 'stageIntervalMs', 'tickMs']) {
      if (!Number.isSafeInteger(config[key]) || config[key] < 1000) throw new Error('invalid-progress-config');
    }
    this.records = records;
    this.config = config;
    this.persist = persist;
    this.send = send;
    this.now = now;
    this.ticking = false;
  }
  save() {
    try { this.persist(this.records); this.storageFailed = false; }
    catch { this.storageFailed = true; }
  }
  start(id, messageId) {
    const now = this.now();
    const task = { label: createHash('sha256').update(messageId).digest('hex').slice(0, 8), active: true,
      startedAt: now, lastEventAt: now, stage: '正在准备任务', nextBeat: now + this.config.heartbeatMs,
      lastNotice: now, announced: '正在准备任务', seq: -1, baseline: null };
    this.records[id] = task;
    this.save();
    return task;
  }
  baseline(id, seq) { const t = this.records[id]; if (t) { t.baseline = seq; t.seq = seq; this.save(); } }
  phase(id, stage) { const t = this.records[id]; if (t?.active && t.stage !== stage) { t.stage = stage; this.save(); } }
  observe(id, events) {
    const t = this.records[id];
    if (!t?.active || t.baseline === null) return;
    let changed = false;
    for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
      if (event.seq <= t.seq) continue;
      t.seq = event.seq; t.lastEventAt = this.now(); changed = true;
      if (event.type === 'turn/start' && t.turn === undefined) t.turn = event.data.turn;
      if (t.turn !== undefined && event.data?.turn !== undefined && event.data.turn !== t.turn) continue;
      if (event.type === 'turn/end') {
        t.modelEnd = event.data.reason.kind;
        t.stage = t.modelEnd === 'completed' ? '处理完成，正在准备回复' : '处理已停止';
        break;
      }
      if (!t.modelEnd) {
        t.stage = activity(event) ?? t.stage;
        if (event.type === 'tool/call') t.lastAction = t.stage.replace(/^正在/, '');
      }
    }
    if (changed) this.save();
  }
  finish(id, stage) {
    const t = this.records[id];
    if (t?.active) { t.active = false; t.endedAt = this.now(); t.stage = stage; this.save(); }
  }
  text(id) { return describe(this.records[id], this.now()); }
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const [id, t] of Object.entries(this.records)) {
        if (!t.active) continue;
        const now = this.now();
        const heartbeat = now >= t.nextBeat;
        if (!heartbeat && (t.stage === t.announced || now - t.lastNotice < this.config.stageIntervalMs)) continue;
        // Heartbeats remain anchored to receipt, independent of stage notifications.
        if (heartbeat) t.nextBeat += (Math.floor((now - t.nextBeat) / this.config.heartbeatMs) + 1) * this.config.heartbeatMs;
        t.lastNotice = now; t.announced = t.stage;
        try {
          await this.send(`${heartbeat ? '任务仍未结束。' : ''}${describe(t, now)}`, id);
          t.notificationError = null;
        } catch (error) {
          t.notificationError = Number.isInteger(error.bizCode) ? error.bizCode : 'notification-failed';
        }
        this.save();
      }
    } finally { this.ticking = false; }
  }
}
