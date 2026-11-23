import { createHash } from 'node:crypto';
import { admitted, receivesFiles, sessionId } from './policy.mjs';

const key = parts => 'qq-full-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

/** Routing is namespaced by bot, destination type and destination identifier. */
export function routeMessage(message, config, appId, pairedGroup) {
  if (!message.senderId || !message.messageId || message.senderIsBot) return undefined;
  const text = (message.content ?? '').replace(/<@!?[^>]+>/g, '').trim();
  if (message.kind === 'c2c') {
    if (!config.privateChat || message.rawEventType !== 'C2C_MESSAGE_CREATE') return undefined;
    const id = key([appId, 'c2c', message.senderId]);
    return { id, owner: id, target: { scope: 'c2c', targetId: message.senderId },
      uploadOnly: !text && !!message.attachments?.length, sender: id.slice(-12) };
  }
  if (message.kind !== 'group' || !message.groupOpenid) return undefined;
  const group = message.groupOpenid;
  const allowed = config.allowedGroups === '*' || (Array.isArray(config.allowedGroups)
    ? config.allowedGroups.includes(group) : group === pairedGroup);
  if (!allowed) return undefined;
  const mentioned = admitted(message, group, appId);
  const uploadOnly = !mentioned && receivesFiles(message, group);
  if (!mentioned && !uploadOnly) return undefined;
  const shared = config.groupSessionMode === 'group';
  const owner = shared ? key([appId, 'group-member', group, message.senderId]) : sessionId(appId, group, message.senderId);
  return { id: shared ? key([appId, 'group', group]) : owner, owner,
    target: { scope: 'group', targetId: group }, uploadOnly, sender: owner.slice(-12) };
}

export function validateRouting(config) {
  if (config.groupSessionMode !== undefined && !['member', 'group'].includes(config.groupSessionMode))
    throw new Error('invalid-group-session-mode');
  if (config.privateChat !== undefined && typeof config.privateChat !== 'boolean') throw new Error('invalid-private-chat');
  if (config.allowedGroups !== undefined && config.allowedGroups !== '*'
    && (!Array.isArray(config.allowedGroups) || !config.allowedGroups.every(x => typeof x === 'string' && x.length)))
    throw new Error('invalid-allowed-groups');
}
