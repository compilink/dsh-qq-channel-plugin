/** FIFO per conversation, with a global concurrency limit and durable unsubmitted jobs.
 * Running/preparing jobs are retained as interrupted, never automatically resubmitted.
 */
export class ConversationQueue {
  constructor({ records = [], persist, run, blocked = () => false, maxConcurrent, onError = () => {} }) {
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) throw new Error('invalid-concurrency');
    this.records = records.map(job => ['running', 'preparing'].includes(job.state) ? { ...job, state: 'interrupted' } : job);
    this.persist = persist; this.run = run; this.blocked = blocked;
    this.maxConcurrent = maxConcurrent; this.onError = onError;
    this.active = new Set(); this.waiters = new Map(); this.started = false;
    this.save();
  }
  save() { this.persist(this.records); }
  start() { this.started = true; this.pump(); }
  count(id) { return this.records.filter(job => job.id === id && ['queued', 'preparing'].includes(job.state)).length; }
  enqueue(id, messageId, prepare) {
    const job = { id, messageId, state: 'preparing' };
    this.records.push(job);
    try { this.save(); } catch (error) { this.records.pop(); throw error; }
    const done = new Promise((resolve, reject) => this.waiters.set(job, { resolve, reject }));
    void Promise.resolve().then(prepare).then(payload => {
      job.payload = payload; job.state = 'queued'; this.save(); this.pump();
    }).catch(error => this.finish(job, error));
    return done;
  }
  pump() {
    if (!this.started) return;
    const visited = new Set();
    for (const job of this.records) {
      if (!['preparing', 'queued'].includes(job.state)) continue;
      if (visited.has(job.id)) continue;
      visited.add(job.id);
      if (job.state !== 'queued' || this.active.has(job.id) || this.blocked(job.id)) continue;
      if (this.active.size >= this.maxConcurrent) break;
      job.state = 'running';
      try { this.save(); } catch (error) { job.state = 'queued'; this.onError(error); return; }
      this.active.add(job.id);
      void Promise.resolve().then(() => this.run(job.payload)).then(
        () => this.finish(job), error => this.finish(job, error));
    }
  }
  finish(job, error) {
    if (job.state === 'running') this.active.delete(job.id);
    this.records = this.records.filter(item => item !== job);
    const waiter = this.waiters.get(job); this.waiters.delete(job);
    try { this.save(); } catch (storageError) { error ??= storageError; }
    if (error) { this.onError(error); waiter?.reject(error); } else waiter?.resolve();
    this.pump();
  }
}
