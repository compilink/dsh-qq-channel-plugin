window.__ModuleLoader__.load({
  id: 'dsh-bundle-qq-channel',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const fieldStyle = {display:'grid', gap:4, marginBottom:10};
    const states = {online:'在线', disconnected:'连接断开', starting:'启动中', offline:'未启动', blocked:'连接受阻', error:'需要检查'};
    const endpoint = () => new URL('local/qq-channel/settings', document.baseURI);

    async function request(input, signal) {
      const headers = {'x-dsh-qq-settings':'1'};
      if (input) headers['content-type'] = 'application/json';
      const response = await fetch(endpoint(),{method:input ? 'POST' : 'GET', headers, credentials:'same-origin', cache:'no-store',
        signal, ...(input ? {body:JSON.stringify(input)} : {})});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'QQ 设置服务暂不可用');
      return result;
    }

    function Settings() {
      const [snapshot, setSnapshot] = React.useState(null);
      const [error,setError] = React.useState('');
      const [adding,setAdding] = React.useState(false);
      const [saving,setSaving] = React.useState(false);
      const [revision, setRevision] = React.useState(0);
      const [notice,setNotice] = React.useState('');
      const submitting = React.useRef(false);
      React.useEffect(() => {
        const controller = new AbortController();
        let timer;
        async function refresh() {
          try {
            const result = await request(undefined, controller.signal);
            if (!controller.signal.aborted) { setSnapshot(result); setError(''); }
          } catch { if (!controller.signal.aborted) setError('无法读取 QQ 实例，请确认 DSH 已登录并重试。'); }
          if (!controller.signal.aborted) timer = setTimeout(refresh,10000);
        }
        refresh();
        return () => { controller.abort(); clearTimeout(timer); };
      },[revision]);

      async function submit(event) {
        event.preventDefault();
        if (submitting.current) return;
        const form = event.currentTarget;
        const data = new FormData(form);
        submitting.current = true;
        setSaving(true); setNotice('');
        try {
          await request({instance:data.get('instance'), appId:data.get('appId'), appSecret:data.get('secret'),
            groups:String(data.get('groups') || '').split(/[\n,，]/).map(g => g.trim()).filter(Boolean),
            privateChat:data.get('private') === 'on', preset:data.get('preset')});
          form.reset(); setAdding(false); setNotice('实例已保存，连接状态见下方。'); setRevision(n=>n+1);
        } catch (e) { setNotice(e.message || '创建失败，请重试。'); }
        finally { submitting.current = false; setSaving(false); }
      }

      return h('section',{style:{display:'grid',gap:12}},
        h('h3',null,'QQ 机器人通道'),
        snapshot?.instances.length === 0 ? h('p',null,'尚未配置机器人。') : null,
        error ? h('p',{role:'alert'},error) : null,
        !snapshot && !error ? h('p',{role:'status'},'正在读取实例…') : null,
        ...(snapshot?.instances || []).map(row=>h('section',{key:row.name,style:{border:'1px solid #8885',padding:12,borderRadius:8}},
          h('strong',null,row.name+' · '+(states[row.state] || '状态未知')),
          row.workspace ? h('div',null,'工作区　'+row.workspace) : null,
          row.preset ? h('div',null,'预设　'+row.preset) : null,
          row.active !== undefined ? h('div',null,'进行中 '+row.active+'　排队 '+row.queued) : null,
          row.updatedAt ? h('small',null,'最近连接报告　'+new Date(row.updatedAt).toLocaleString()) : null,
          row.reason ? h('p',{role:'status'},row.reason) : null)),
        h('div',null,h('button',{type:'button',onClick:()=>setRevision(n=>n+1)},'刷新状态'),' ',
          snapshot && !adding ? h('button',{type:'button',onClick:()=>{setAdding(true);setNotice('');}},'添加机器人') : null),
        notice ? h('p',{role:'status'},notice) : null,
        adding && snapshot?.presets.length === 0 ? h('p',{role:'status'},'当前宿主未找到内置预设文件，请使用插件 README 中的初始化命令指定预设。') : null,
        adding ? h('form',{onSubmit:submit},
          h('label',{style:fieldStyle},'实例名称',h('input',{name:'instance',required:true,maxLength:64,pattern:'[a-zA-Z0-9][a-zA-Z0-9_\\-]{0,63}',placeholder:'例如 team'})),
          h('label',{style:fieldStyle},'AppID',h('input',{name:'appId',required:true,autoComplete:'off',maxLength:128})),
          h('label',{style:fieldStyle},'AppSecret',h('input',{name:'secret',type:'password',autoComplete:'new-password',required:true,maxLength:4096})),
          h('label',{style:fieldStyle},'会话预设',h('select',{name:'preset',required:true},...snapshot.presets.map(id=>h('option',{key:id,value:id},id)))),
          h('label',{style:fieldStyle},'允许的群 ID（每行一个）',h('textarea',{name:'groups',rows:2})),
          h('label',null,h('input',{type:'checkbox',name:'private'}),' 允许私聊'),
          h('p',null,'保存后会为这个实例创建独立工作区，并连接腾讯 QQ。一个账号应只在一处运行。'),
          h('button',{type:'submit',disabled:saving || !snapshot.presets.length},saving?'正在保存…':'保存并连接'),' ',
          h('button',{type:'button',disabled:saving,onClick:()=>{setAdding(false);setNotice('');}},'取消')) : null);
    }
    return {name:'dsh-bundle-qq-channel', inject:['slots'], apply(ctx) {
      ctx.effect(() => ctx.slots.inject('settings.section',() => ctx.slots.register({
        name:'settings.section',id:'qq-channel',order:43,label:()=>'QQ 机器人通道'
      },Settings)));
    }};
  },
});
