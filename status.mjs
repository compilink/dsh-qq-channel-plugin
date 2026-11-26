import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function defaultDataRoot() {
  return resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins', 'qqbot');
}
export function instanceDirectories(root) {
  const path = join(root, 'instances');
  const children = existsSync(path) ? readdirSync(path, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.qq-setup-')).map(d => join(path, d.name)).sort() : [];
  return [root, ...children];
}
function read(root, name, missing) {
  try { return JSON.parse(readFileSync(join(root, name), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return missing; throw e; }
}
export function usage(root) {
  const tasks = Object.values(read(root, 'progress.json', {}));
  const queue = read(root, 'queue.json', []);
  return {
    active: tasks.filter(row => row.active === true).length,
    queued: queue.filter(row => ['queued','preparing','running'].includes(row.state)).length,
  };
}
if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = resolve(process.argv[2] || defaultDataRoot());
  for (const dir of instanceDirectories(root)) {
    const ready = existsSync(join(dir, 'credentials.json')) && existsSync(join(dir, 'channel-config.json'));
    const last = read(dir, 'connection-status.json', {});
    console.log(JSON.stringify({ directory: dir, configured: ready, lastState: last.state ?? null,
      updatedAt: last.time ?? null, ...usage(dir) }));
  }
}
