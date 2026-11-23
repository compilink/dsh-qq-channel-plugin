import { setTimeout as delay } from 'node:timers/promises';

// Preserve every character, including whitespace, without splitting surrogate pairs.
export function splitText(text, maxChars, maxBytes) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 2 || !Number.isSafeInteger(maxBytes) || maxBytes < 4)
    throw new Error('invalid-text-limits');
  const chunks = [];
  let offset = 0;
  while (offset < text.length) {
    let end = offset, bytes = 0, paragraph = 0, line = 0;
    while (end < text.length) {
      const point = String.fromCodePoint(text.codePointAt(end));
      const size = Buffer.byteLength(point);
      if (end - offset + point.length > maxChars || bytes + size > maxBytes) break;
      end += point.length; bytes += size;
      if (point === '\n') {
        line = end;
        if (text[end - 2] === '\n') paragraph = end;
      }
    }
    if (end < text.length) {
      const halfway = offset + (end - offset) / 2;
      if (paragraph >= halfway) end = paragraph;
      else if (line >= halfway) end = line;
    }
    chunks.push(text.slice(offset, end)); offset = end;
  }
  return chunks;
}

// Per-destination pacing keeps each reply ordered without blocking status messages.
// No automatic retry:
// a failed request may have reached QQ even when its response was lost.
export function createTextSender({ send, maxChars, maxBytes, intervalMs, now = Date.now, sleep = delay }) {
  splitText('', maxChars, maxBytes);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0) throw new Error('invalid-text-interval');
  const queues = new Map();
  const next = new Map();
  function enqueue(target, chunk) {
    const key = JSON.stringify([target.scope, target.targetId]);
    const task = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const wait = (next.get(key) ?? 0) - now();
      if (wait > 0) await sleep(wait);
      next.set(key, now() + intervalMs);
      const result = await send(target, chunk);
      if (!result?.id && !result?.message?.id) throw new Error('text-delivery-unconfirmed');
      return result;
    });
    queues.set(key, task);
    const clear = () => { if (queues.get(key) === task) queues.delete(key); };
    void task.then(clear, clear);
    return task;
  }
  return async function sendText(target, text) {
    const chunks = splitText(text, maxChars, maxBytes);
      const destination = chunks.length > 1 && target.scope === 'group'
        ? { scope: target.scope, targetId: target.targetId } : target;
      let result, sentParts = 0;
      for (const chunk of chunks) {
        try {
          result = await enqueue(destination, chunk);
          sentParts++;
        } catch (error) {
          error.sentTextParts = sentParts;
          error.totalTextParts = chunks.length;
          throw error;
        }
      }
      return result;
  };
}
