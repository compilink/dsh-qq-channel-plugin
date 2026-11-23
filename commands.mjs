export async function command(text, directory, select) {
  const [name, ...args] = text.trim().split(/\s+/);
  const usage = '命令：/model 查看模型；/model <模型ID> 切换；/model <提供方> <模型ID> 精确选择；/effort 查看强度；/effort <等级> 切换；/files 补发已生成文件。只影响你自己的 QQ 会话。';
  if (!['/model', '/effort'].includes(name)) return usage;
  const { current, groups } = directory;
  const entries = groups.flatMap(g => g.models.map(m => ({ ...m, provider: g.id })));
  const entry = entries.find(m => m.provider === current.provider && m.id === current.model);
  const describe = s => `${s.provider} / ${s.model}；推理强度：${s.reasoningEffort ?? '提供方默认'}`;
  if (name === '/model' && !args.length) return `当前：${describe(current)}\n可选模型：\n${groups.map(g => `${g.id}:\n${g.models.map(m => `  ${m.id}`).join('\n')}`).join('\n')}\n${usage}`;
  if (name === '/effort' && !args.length) return `当前：${describe(current)}\n可选强度：${entry?.reasoning?.efforts.map(e => e.id).join(' / ') || '该模型未声明可调强度'}`;
  let next;
  if (name === '/effort') {
    if (args.length !== 1 || !entry?.reasoning?.efforts.some(e => e.id === args[0])) return '不支持该强度。请发送 /effort 查看可选等级。';
    next = { ...current, reasoningEffort: args[0] };
  } else {
    if (args.length > 2) return usage;
    const matches = entries.filter(m => m.id === args.at(-1) && (args.length === 1 || m.provider === args[0]));
    if (matches.length !== 1) return matches.length ? '模型 ID 存在于多个提供方，请使用 /model <提供方> <模型ID>。' : '未找到该模型，请发送 /model 查看可选模型。';
    const model = matches[0];
    const effort = model.reasoning?.efforts.some(e => e.id === current.reasoningEffort)
      ? current.reasoningEffort : model.reasoning?.defaultEffort;
    next = { provider: model.provider, model: model.id, ...(effort === undefined ? {} : { reasoningEffort: effort }) };
  }
  const selected = await select(next);
  return `已切换：${describe(selected)}\n仅影响你自己的 QQ 会话，从下一次提问生效。`;
}
