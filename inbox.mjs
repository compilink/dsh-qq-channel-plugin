// Downloads for one member complete in arrival order. A prompt snapshots only
// uploads already queued when it arrived; later uploads remain for the next task.
export class Inbox {
  constructor({ records = {}, persist }) {
    this.records = records;
    this.persist = persist;
    this.queues = new Map();
  }
  serial(id, operation) {
    const task = (this.queues.get(id) ?? Promise.resolve()).catch(() => {}).then(operation);
    this.queues.set(id, task);
    const clear = () => { if (this.queues.get(id) === task) this.queues.delete(id); };
    void task.then(clear, clear);
    return task;
  }
  add(id, files) {
    const before = this.records[id] ?? [];
    const combined = [...new Map([...before, ...files].map(file => [file.path, file])).values()];
    const next = { ...this.records, [id]: combined };
    this.persist(next);
    this.records = next;
  }
  snapshot(id) { return [...(this.records[id] ?? [])]; }
  consume(id, files) {
    const paths = new Set(files.map(file => file.path));
    const next = { ...this.records, [id]: (this.records[id] ?? []).filter(file => !paths.has(file.path)) };
    this.persist(next);
    this.records = next;
  }
}
