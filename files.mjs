import { request } from 'node:https';
import { lookup, Resolver } from 'node:dns/promises';
import { constants } from 'node:fs';
import { mkdir, realpath, open, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import ipaddr from 'ipaddr.js';

export function fault(code) { return Object.assign(new Error(code), { fileCode: code }); }
export function attachmentsOf(message) {
  const quoted = message.refMsgIdx ? message.msgElements?.[0]?.attachments ?? [] : [];
  return [...new Map([...(message.attachments ?? []), ...quoted].map(a => [a.url, a])).values()];
}
export function safeName(name = 'attachment.bin') {
  const base = String(name).split(/[\\/]/).at(-1).normalize('NFC')
    .replace(/[\x00-\x1f\x7f<>:"|?*\u202a-\u202e\u2066-\u2069]/g, '_').replace(/^\.+/, '').slice(0, 120);
  return base || 'attachment.bin';
}
export function publicAddress(address) {
  try { return ipaddr.process(address).range() === 'unicast'; } catch { return false; }
}
// Explicit DNS avoids host Fake-IP answers; destination still validates every IP.
export async function attachmentLookup(host, config, resolver) {
  if (!config.dnsServers) return lookup(host, { all: true });
  const dns = resolver ?? new Resolver({ timeout: config.dnsTimeoutMs, tries: config.dnsTries });
  dns.setServers(config.dnsServers);
  return (await dns.resolve4(host)).map(address => ({ address, family: 4 }));
}
export async function destination(raw, config, resolver = host => attachmentLookup(host, config)) {
  let url;
  try { url = new URL(raw.startsWith('//') ? `https:${raw}` : raw); } catch { throw fault('invalid-url'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw fault('unsafe-url');
  if (!config.allowedHosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw fault('unapproved-host');
  const addresses = await resolver(url.hostname, { all: true });
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw fault('private-address');
  return { url, address: addresses[0] };
}
export async function boundedBody(stream, maxBytes) {
  const declared = Number(stream.headers?.['content-length']);
  if (declared > maxBytes) { stream.destroy(); throw fault('too-large'); }
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > maxBytes) { stream.destroy(); throw fault('too-large'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function download(raw, config, hops = 0) {
  if (hops > config.maxRedirects) throw fault('too-many-redirects');
  const { url, address } = await destination(raw, config);
  const body = await new Promise((accept, reject) => {
    const req = request(url, {
      method: 'GET', agent: false,
      signal: AbortSignal.timeout(config.downloadTimeoutMs),
      lookup: (_host, options, callback) => options.all
        ? callback(null, [address]) : callback(null, address.address, address.family),
    }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.destroy();
        if (!location) reject(fault('bad-redirect'));
        else accept({ redirect: new URL(location, url).href });
      } else if (response.statusCode !== 200) {
        response.destroy(); reject(fault('download-http-error'));
      } else boundedBody(response, config.maxBytes).then(bytes => accept({ bytes }), reject);
    });
    req.on('error', reject);
    req.end();
  });
  return body.redirect ? download(body.redirect, config, hops + 1) : body.bytes;
}
export async function realDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (await realpath(path) !== resolve(path)) throw fault('symlink-directory');
}
export async function prepareFiles(base, member, message, config) {
  const attachments = attachmentsOf(message);
  const requestId = createHash('sha256').update(message.messageId).digest('hex').slice(0, 24);
  const directory = join(base, 'users', member, 'transfers', requestId);
  const inbox = join(directory, 'inbox');
  const outbox = join(directory, 'outbox');
  await realDirectory(inbox);
  await realDirectory(outbox);
  const files = [];
  for (const [index, attachment] of attachments.entries()) {
    if (attachment.size > config.maxBytes) throw fault('too-large');
    const bytes = await download(attachment.url, config);
    const name = `${index + 1}-${safeName(attachment.filename)}`;
    const path = join(inbox, name);
    const handle = await open(path, 'wx', 0o600);
    try { await handle.writeFile(bytes); } finally { await handle.close(); }
    files.push({ name, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return { files, outbox, directory };
}
export async function* iterateOutgoingFiles(outbox, config) {
  await realDirectory(outbox);
  const entries = await readdir(outbox, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || /credentials|appsecret|\.env|\.pem$|\.key$/i.test(entry.name)) throw fault('unsafe-output');
    const handle = await open(join(outbox, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw fault('unsafe-output');
      if (stat.size > config.maxBytes) throw fault('too-large');
      const buffer = Buffer.alloc(Math.min(stat.size + 1, config.maxBytes + 1));
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > stat.size || size > config.maxBytes) throw fault('file-changed');
      yield { name: safeName(entry.name), buffer: buffer.subarray(0, size) };
    } finally { await handle.close(); }
  }
}

export async function outgoingFiles(outbox, config) {
  const files = [];
  for await (const file of iterateOutgoingFiles(outbox, config)) files.push(file);
  return files;
}
