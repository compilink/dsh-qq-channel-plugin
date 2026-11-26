import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Publish each private file once; credentials last make the account discoverable. */
export function prepareInstance({ dir, workspace, presetPath, preset, port, instance, groups, privateChat, credentials }) {
  const presetSha256 = createHash('sha256').update(readFileSync(presetPath)).digest('hex');
  const config = {rpcTransport:'local-control', controlUrl:'http://127.0.0.1:'+port, preset, presetPath, presetSha256,
    cwd:workspace, workspaceTitle:instance ? 'QQ '+instance : 'QQ', allowedGroups:groups,
    privateChat, groupSessionMode:'member', pollMs:1500, dedupLimit:1000, maxInputChars:8000,
    maxReplyChars:3500, maxReplyBytes:3500, textIntervalMs:4000, maxConcurrent:2,
    connection:{tickMs:10000,staleMs:120000,recoverMs:180000},
    progress:{heartbeatMs:300000,stageIntervalMs:60000,tickMs:1000},
    files:{maxBytes:52428800,downloadTimeoutMs:30000,maxRedirects:3,allowedHosts:['qq.com','qpic.cn','gtimg.cn','idqqimg.com']}};
  mkdirSync(dir,{recursive:true, mode:0o700});
  mkdirSync(config.cwd,{recursive:true, mode:0o700});
  function createMissing(name, data) {
    const target = join(dir,name);
    if (existsSync(target)) return;
    const temp = join(dir,'.setup-'+randomBytes(16).toString('hex'));
    writeFileSync(temp,data,{flag:'wx',mode:0o600});
    try { try { linkSync(temp,target); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
    finally { unlinkSync(temp); }
  }
  createMissing('control-token', randomBytes(32).toString('hex')+'\n');
  createMissing('channel-config.json', JSON.stringify(config,null,2)+'\n');
  if (credentials) createMissing('credentials.json',JSON.stringify(credentials)+'\n');
}
