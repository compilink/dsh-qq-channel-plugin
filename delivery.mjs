import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { iterateOutgoingFiles } from './files.mjs';

export function transferFor(base, member, directory) {
  if (!/^qq-full-[a-f0-9]{32}$/.test(member)) throw new Error('invalid-member');
  const parent = join(resolve(base), 'users', member, 'transfers');
  const resolved = resolve(directory);
  if (!resolved.startsWith(parent + '/') || !/^[a-f0-9]{24}$/.test(resolved.slice(parent.length + 1)))
    throw new Error('invalid-transfer');
  return { directory: resolved, outbox: join(resolved, 'outbox') };
}
function save(path, value) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value) + '\n', { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
export async function deliver(transfer, config, send, retryUnknown = false) {
  const path = join(transfer.directory, '.qq-delivery.json');
  const journal = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  let sent = 0, skipped = 0;
  for await (const file of iterateOutgoingFiles(transfer.outbox, config)) {
    const key = createHash('sha256').update(file.name).update('\0').update(file.buffer).digest('hex');
    if (journal[key]?.state === 'sent') { skipped++; continue; }
    if (journal[key]?.state === 'pending' && !retryUnknown) throw new Error('delivery-uncertain');
    journal[key] = { state: 'pending', name: file.name, bytes: file.buffer.length };
    save(path, journal);
    const response = await send(file);
    if (!response?.message) throw new Error('file-not-delivered');
    journal[key].state = 'sent';
    save(path, journal);
    sent++;
  }
  return { sent, skipped };
}
