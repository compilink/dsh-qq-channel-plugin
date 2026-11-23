import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, writeFile, symlink, link, mkdir, rm, open } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { realpathSync } from 'node:fs';
import { attachmentsOf, safeName, publicAddress, destination, boundedBody, outgoingFiles, prepareFiles, attachmentLookup } from './files.mjs';
const config = { allowedHosts: ['qq.com'], maxBytes: 10 };
test('explicit DNS pins public IPv4 and does not allow Fake-IP or private replies', async () => {
  const settings = { ...config, dnsServers: ['119.29.29.29'], dnsTimeoutMs: 3000, dnsTries: 2 };
  let answers = ['1.1.1.1'];
  const dns = {
    setServers(servers) { assert.deepEqual(servers, settings.dnsServers); },
    async resolve4(host) { assert.equal(host, 'a.qq.com'); return answers; },
  };
  const resolver = host => attachmentLookup(host, settings, dns);
  assert.deepEqual((await destination('https://a.qq.com/a', settings, resolver)).address, { address: '1.1.1.1', family: 4 });
  for (const reply of [[], ['198.18.1.55'], ['127.0.0.1'], ['1.1.1.1', '10.0.0.1']]) {
    answers = reply;
    await assert.rejects(destination('https://a.qq.com/a', settings, resolver), /private-address/);
  }
});
test('explicit DNS failures do not fall back to host DNS', async () => {
  const settings = { ...config, dnsServers: ['119.29.29.29'] };
  const resolver = { setServers() {}, async resolve4() { throw new Error('DNS timeout'); } };
  await assert.rejects(attachmentLookup('a.qq.com', settings, resolver), /DNS timeout/);
});
test('attachments include explicit quoted files and deduplicate URLs', () => {
  const a = { url: 'https://a.qq.com/a', filename: 'a' };
  const b = { url: 'https://a.qq.com/b', filename: 'b' };
  assert.deepEqual(attachmentsOf({ attachments: [a], refMsgIdx: 'x', msgElements: [{ attachments: [a, b] }] }), [a, b]);
  assert.deepEqual(attachmentsOf({ msgElements: [{ attachments: [b] }] }), []);
});
test('filenames cannot escape directories or hide extensions with bidi controls', () => {
  assert.equal(safeName('../../report.txt'), 'report.txt');
  assert.equal(safeName('C:\\x\\report.txt'), 'report.txt');
  assert.equal(safeName('..'), 'attachment.bin');
  assert.equal(safeName('x\u202etxt.exe'), 'x_txt.exe');
});
test('reject private, mapped, link local, multicast and reserved addresses', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.0.1', '169.254.169.254', '0.0.0.0', '224.0.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2001:db8::1'])
    assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress('1.1.1.1'), true);
});
test('URL validation refuses foreign domains, userinfo, ports, HTTP and DNS rebinding destinations', async () => {
  const resolver = async () => [{ address: '1.1.1.1', family: 4 }];
  for (const url of ['https://evilqq.com/a', 'https://qq.com.evil.test/a', 'http://a.qq.com/a', 'https://x@y.qq.com/a', 'https://a.qq.com:8443/a'])
    await assert.rejects(destination(url, config, resolver));
  assert.equal((await destination('https://a.qq.com/a', config, resolver)).address.address, '1.1.1.1');
  await assert.rejects(destination('https://a.qq.com/a', config, async () => [{ address: '127.0.0.1', family: 4 }]), /private-address/);
});
test('download size limit covers declared and streamed sizes', async () => {
  const declared = Readable.from([Buffer.from('ok')]); declared.headers = { 'content-length': '11' };
  await assert.rejects(boundedBody(declared, 10), /too-large/);
  await assert.rejects(boundedBody(Readable.from([Buffer.alloc(6), Buffer.alloc(5)]), 10), /too-large/);
  assert.equal((await boundedBody(Readable.from([Buffer.from('ok')]), 10)).toString(), 'ok');
});
test('outbound only reads current real directory regular files within size limits', async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), 'qq-outbound-test-'));
  try {
    const out = join(root, 'out'); await mkdir(out);
    await writeFile(join(out, 'report.txt'), 'hello');
    assert.equal((await outgoingFiles(out, config))[0].buffer.toString(), 'hello');
    await writeFile(join(out, 'large.txt'), '01234567890');
    await assert.rejects(outgoingFiles(out, config), /too-large/);
  } finally { await rm(root, { recursive: true }); }
});
test('symlinks, hard links and credential filenames cannot be sent', async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), 'qq-link-test-'));
  try {
    await writeFile(join(root, 'secret'), 'secret');
    for (const kind of ['symlink', 'hardlink', 'credentials']) {
      const out = join(root, kind); await mkdir(out);
      if (kind === 'symlink') await symlink(join(root, 'secret'), join(out, 'x'));
      else if (kind === 'hardlink') await link(join(root, 'secret'), join(out, 'x'));
      else await writeFile(join(out, '.credentials.yaml'), 'secret');
      await assert.rejects(outgoingFiles(out, config), /unsafe-output/);
    }
    const alias = join(root, 'alias'); await symlink(join(root, 'symlink'), alias);
    await assert.rejects(outgoingFiles(alias, config), /symlink-directory/);
  } finally { await rm(root, { recursive: true }); }
});
test('more than three files have no application count limit', async () => {
  const attachments = Array.from({ length: 12 }, (_, n) => ({ url: `https://a.qq.com/${n}` }));
  assert.equal(attachmentsOf({ attachments }).length, 12);
  const root = await mkdtemp(join(realpathSync(tmpdir()), 'qq-count-test-'));
  try {
    for (let n = 0; n < 12; n++) await writeFile(join(root, `${n}.txt`), 'ok');
    assert.equal((await outgoingFiles(root, config)).length, 12);
  } finally { await rm(root, { recursive: true }); }
});
test('same message and filename stay separate for different members', async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), 'qq-member-test-'));
  try {
    const a = await prepareFiles(root, 'member-a', { messageId: 'same' }, config);
    const b = await prepareFiles(root, 'member-b', { messageId: 'same' }, config);
    assert.notEqual(a.outbox, b.outbox);
    assert.ok(a.outbox.startsWith(join(root, 'users', 'member-a')));
    assert.ok(b.outbox.startsWith(join(root, 'users', 'member-b')));
    await writeFile(join(a.outbox, 'same.txt'), 'A');
    await writeFile(join(b.outbox, 'same.txt'), 'B');
    assert.equal((await outgoingFiles(a.outbox, config))[0].buffer.toString(), 'A');
    assert.equal((await outgoingFiles(b.outbox, config))[0].buffer.toString(), 'B');
  } finally { await rm(root, { recursive: true }); }
});
test('50 MiB exact boundary passes and one byte above rejects', async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), 'qq-size-test-'));
  const limit = 50 * 1024 * 1024;
  try {
    const handle = await open(join(root, 'boundary.bin'), 'w');
    await handle.truncate(limit); await handle.close();
    assert.equal((await outgoingFiles(root, { maxBytes: limit }))[0].buffer.length, limit);
    const large = await open(join(root, 'boundary.bin'), 'r+');
    await large.truncate(limit + 1); await large.close();
    await assert.rejects(outgoingFiles(root, { maxBytes: limit }), /too-large/);
  } finally { await rm(root, { recursive: true }); }
});
