import { parseArgs } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { defaultDataRoot } from './status.mjs';

const help = `Prepare a QQ instance in its private DSH data directory. The default routing accepts only groups explicitly listed.
node setup.mjs --workspace /absolute/path --preset-file /absolute/preset.patch.yml --port 3091 [--instance NAME] [--group ID ...] [--private] [--credentials-stdin]
--credentials-stdin reads JSON with appId and appSecret from standard input. You may also supply the private credentials.json separately.
--root DIR sets the instance parent directory (default: DSH_HOME/plugins/qqbot). --preset NAME selects the DSH preset (default: standard).
Existing files are retained. A running plugin discovers the completed instance automatically.`;
const { values } = parseArgs({ options: {
  help:{type:'boolean'}, workspace:{type:'string'}, 'preset-file':{type:'string'}, port:{type:'string'}, instance:{type:'string'},
  group:{type:'string',multiple:true}, private:{type:'boolean'}, 'credentials-stdin':{type:'boolean'}, root:{type:'string'}, preset:{type:'string'},
} });
if (values.help) { console.log(help); process.exit(0); }
if (!isAbsolute(values.workspace || '') || !isAbsolute(values['preset-file'] || '') || !/^\d{4,5}$/.test(values.port ?? '')
  || +values.port < 1024 || +values.port > 65535 || (values.instance && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(values.instance)))
  throw new Error(help);
if (!values.private && !values.group?.length) throw new Error('Choose at least one --group or enable --private.');
if (values.group?.some(id => !id.trim() || id==='*')) throw new Error('Supply literal group IDs.');
const root = resolve(values.root || defaultDataRoot());
const dir = values.instance ? join(root,'instances',values.instance) : root;
const credentials = values['credentials-stdin'] ? (() => {
  if (process.stdin.isTTY) throw new Error('Redirect a protected JSON file into --credentials-stdin.');
  let parsed;
  try { parsed = JSON.parse(readFileSync(0,'utf8')); } catch { throw new Error('Invalid credential JSON'); }
  if (typeof parsed.appId!=='string' || !parsed.appId || typeof parsed.appSecret!=='string' || !parsed.appSecret)
    throw new Error('Expected nonempty appId and appSecret strings');
  return {appId:parsed.appId,appSecret:parsed.appSecret};
})() : null;
const presetPath = values['preset-file'];
const presetSha256 = createHash('sha256').update(readFileSync(presetPath)).digest('hex');
const config = {rpcTransport:'local-control', controlUrl:'http://127.0.0.1:'+values.port, preset:values.preset || 'standard', presetPath, presetSha256,
  cwd:values.workspace, workspaceTitle:values.instance ? 'QQ '+values.instance : 'QQ', allowedGroups:values.group || [],
  privateChat:values.private===true, groupSessionMode:'member', pollMs:1500, dedupLimit:1000, maxInputChars:8000,
  maxReplyChars:3500, maxReplyBytes:3500, textIntervalMs:4000, maxConcurrent:2,
  connection:{tickMs:10000,staleMs:120000,recoverMs:180000},
  progress:{heartbeatMs:300000,stageIntervalMs:60000,tickMs:1000},
  files:{maxBytes:52428800,downloadTimeoutMs:30000,maxRedirects:3,allowedHosts:['qq.com','qpic.cn','gtimg.cn','idqqimg.com']}};
process.umask(0o077);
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
console.log('QQ instance directory: '+dir);
