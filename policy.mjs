import { createHash } from 'node:crypto';
export function admitted(message, group, appId) {
  if (message.kind !== 'group' || message.groupOpenid !== group || !message.senderId || !message.messageId || message.senderIsBot) return false;
  if (message.rawEventType === 'GROUP_AT_MESSAGE_CREATE') return true;
  if (message.rawEventType !== 'GROUP_MESSAGE_CREATE') return false;
  return (Array.isArray(message.mentions) && message.mentions.some(m => m?.is_you === true))
    || (!!appId && typeof message.content === 'string'
      && (message.content.includes(`<@${appId}>`) || message.content.includes(`<@!${appId}>`)));
}
export function receivesFiles(message, group) {
  return message.kind === 'group' && message.rawEventType === 'GROUP_MESSAGE_CREATE'
    && message.groupOpenid === group && !!message.senderId && !!message.messageId
    && !message.senderIsBot && Array.isArray(message.attachments) && message.attachments.length > 0;
}
export function sessionId(app, group, sender) {
  return 'qq-full-' + createHash('sha256').update(JSON.stringify([app, group, sender])).digest('hex').slice(0, 32);
}
export function replyText(events, after) {
  return events.filter(e => e.seq > after && e.type === 'assistant/message')
    .flatMap(e => e.data.message.content).filter(p => p.type === 'text').map(p => p.text).join('\n');
}
