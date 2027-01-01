/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 按用途管理 AI 服务，列表读取经遮蔽的配置值。
(function () {
  'use strict';

  const root = document.getElementById('ai-providers-list');
  const t = (zh, en) => window.adminText(zh, en);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
  const api = '/api/ai-providers/providers';
  const services = {
    chat: ['AI 对话', 'AI chat', '用于角色对话和文本生成', 'Character conversations and text generation', 'M4 4h16v13H9l-5 4V4Z M8 9h8 M8 13h5'],
    model3d: ['3D 生成', '3D modeling', '用图片或文字生成 3D 模型', 'Generate 3D models from images or text', 'm12 2 9 5v10l-9 5-9-5V7Z M3 7l9 5 9-5 M12 12v10'],
    sfx: ['音效生成', 'Sound effects', '用文字描述生成音效和环境声', 'Generate sound effects and ambience from text', 'M3 10v4 M7 6v12 M12 2v20 M17 6v12 M21 10v4'],
    tts: ['语音合成', 'Speech synthesis', '将文字读成语音', 'Read text aloud'],
    stt: ['语音识别', 'Speech recognition', '将语音转成文字', 'Convert speech to text'],
    embedding: ['文本向量', 'Embeddings', '将文本转换成向量', 'Convert text into vectors']
  };
  const feature = key => {
    const [name, nameEn, detail, detailEn, icon] = Object.hasOwn(services, key) ? services[key] : [key,key,key,key];
    return { name:t(name,nameEn), description:t(detail,detailEn), icon:icon || 'M5 5h14v14H5z M9 9h6v6H9z' };
  };
  const svg = path => `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="${path}"/></svg>`;
  const types = p => String(p.provider_type || t('其他','Other')).split(',').map(k=>k.trim()).filter(Boolean);
  const scope = p => types(p).map(k => {
    if (k === 'image_to_3d') return t('图生 3D','Image to 3D');
    if (k === 'text_to_3d') return t('文生 3D','Text to 3D');
    return feature(k).name;
  }).join(' · ');
  const groupKey = key => ['image_to_3d','text_to_3d'].includes(key) ? 'model3d' : key;
  const fields = p => Array.isArray(p.config_schema?.fields) ? p.config_schema.fields : [];
  const config = (p, f) => p.configs?.find(c=>c.key === f.key);
  const missing = p => fields(p).filter(f=>f.required && !config(p,f)?.has_value);
  const sensitive = (p,f) => f.sensitive || f.type === 'password' || config(p,f)?.is_sensitive;
  const isModel = f => ['model','model_id'].includes(f.key) || String(f.label).includes('模型');
  const fieldName = f => {
    const en = {region:'Region', model:'Model', model_id:'Model', endpoint_id:'Endpoint ID', api_key:'API key',
      base_url:'API URL', format:'Format', sample_rate:'Sample rate', api_path:'API path', auth_mode:'Authentication',
      enable_3d:'Enable 3D generation', enable_chat:'Enable chat', output_format:'Output format'};
    return t(f.label || f.key, Object.hasOwn(en,f.key) ? en[f.key] : f.label || f.key);
  };
  const hint = () => {
    if (selected === 'chat') return t('AI 世界大脑和自定义 NPC 单独指定的服务商优先。','Individual settings for World Brain and custom NPCs take priority.');
    if (selected === 'model3d') return t('同名服务按编号区分。图生和文生共用同一条配置时，修改会同时生效。','IDs distinguish providers with the same name. Changes affect all capabilities listed on that row.');
    if (selected === 'sfx') return t('试生成会调用服务商接口，可能产生费用，开始前需确认。','A trial makes a real API call and may incur charges. Confirmation is required.');
    return t('管理接入信息并检查配置是否完整。','Manage credentials and check required settings.');
  };

  let providers = [], selected = 'chat', generation = 0;
  const find = id => providers.find(p=>String(p.id) === String(id));
  const name = p => p.display_name || p.provider_name || `#${p.id}`;
  const fullName = p => providers.some(q=>q.id !== p.id && name(q) === name(p)) ? `${name(p)} #${p.id}` : name(p);
  const btn = (action,label,id='',style='') =>
    `<button type="button" class="cfg-btn ${style}" data-ai="${action}" data-id="${esc(id)}">${esc(label)}</button>`;

  // 一个 ID 只对应一份配置，图生和文生合并展示。后台切换默认仍按完整 provider_type 匹配。
  function groupProviders(){
    const groups = new Map(Object.keys(services).map(key=>[key, []]));
    providers.forEach(p=>{
      for (const key of new Set(types(p).map(groupKey))) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(p);
      }
    });
    return [...groups].filter(([,rows])=>rows.length);
  }

  function category([key,rows]){
    const {name:label, icon} = feature(key);
    const enabled = rows.filter(p=>p.is_enabled);
    const defaults = enabled.filter(p=>p.is_default);
    let summary = t('暂未启用','Not enabled');
    if (defaults.length) summary = `${t('默认','Default')} · ${defaults.map(fullName).join(' / ')}`;
    else if (rows.some(p=>p.is_default)) summary = t('默认服务已停用','Default disabled');
    else if (enabled.length) summary = (enabled.length===1 ? fullName(enabled[0])+' · ' : '') + t('未设默认','No default');
    return `<button type="button" class="ai-category" data-ai="group" data-id="${esc(key)}" aria-pressed="${key===selected}">
      <span><b>${svg(icon)}${esc(label)}</b><small>${enabled.length} / ${rows.length} ${t('已启用','enabled')}</small></span>
      <span><strong>${esc(summary)}</strong>${svg(key===selected?'m6 9 6 6 6-6':'m9 6 6 6-6 6')}</span>
    </button>`;
  }

  function providerRow(p){
    const need = missing(p);
    const enabled = p.is_enabled;
    const status = need.length ? t('待配置','Incomplete') :
      (p.configs?.some(c=>c.has_value) ? t('已配置','Configured') : t('无必填项','No required fields'));
    const detail = need.length ? `${t('缺少','Missing')} ${need.map(fieldName).join(' / ')}` : '';
    const extra = types(p).length>1 || selected==='model3d' ? `<small>${esc(scope(p))}</small>` : '';
    const badge = p.is_default ? `<span class="ai-badge">${enabled?t('默认','Default'):t('默认已停用','Default disabled')}</span>` : '';
    let quick = '';
    if (!need.length && !enabled) quick = btn('enable',t('启用','Enable'),p.id,'cfg-ghost');
    if (!need.length && enabled && !p.is_default) quick = btn('default',t('设为默认','Set default'),p.id,'cfg-ghost');
    return `<div class="ai-row" role="row">
      <div role="cell"><div class="ai-name"><strong>${esc(fullName(p))}</strong>${badge}</div>${extra}</div>
      <div role="cell" class="${need.length?'ai-warn':'ai-muted'}">${status}${detail?`<small>${esc(detail)}</small>`:''}</div>
      <div role="cell" class="ai-state ${enabled?'ai-on':'ai-muted'}">${enabled?t('已启用','Enabled'):t('未启用','Disabled')}</div>
      <div role="cell" class="ai-actions">${quick}${btn('edit',need.length?t('去配置','Configure'):t('管理','Manage'),p.id)}</div>
    </div>`;
  }

  function render(){
    const groups=groupProviders();
    if (!groups.length) {
      root.innerHTML=`<p class="ai-message">${t('尚无 AI 服务商','No AI providers yet')}</p>`;
      return;
    }
    const [key,rows] = groups.find(([id])=>id===selected) || groups[0];
    selected=key;
    rows.sort((a,b)=>b.is_enabled-a.is_enabled || b.is_default-a.is_default || missing(a).length-missing(b).length);
    const heading=esc(feature(key).description);
    root.innerHTML=`<div class="ai-choices" role="group" aria-label="${t('按用途管理','Filter by purpose')}">${groups.map(category).join('')}</div>
      <section class="ai-results">
        <header><h3>${heading}</h3><small>${rows.length} ${t('条配置','configurations')}</small></header>
        <div role="table" aria-label="${heading}">
          <div role="row" class="ai-row ai-columns">${[t('服务商','Provider'),t('配置情况','Configuration'),t('启用状态','Status'),t('操作','Actions')].map(label=>`<div role="columnheader">${label}</div>`).join('')}</div>
          ${rows.map(providerRow).join('')}
        </div>
        <footer>${svg('M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 11v5 M12 7h.01')}${hint()}</footer>
      </section><div class="ai-message" role="status"></div>`;
  }

  async function request(path='',body){
    const options={cache:'no-store'};
    if (path) options.headers={Authorization:`Bearer ${localStorage.getItem('adminToken')}`};
    if (body) {
      options.method='POST';
      options.headers['Content-Type']='application/json';
      options.body=JSON.stringify(body);
    }
    const response=await fetch(api+path,options);
    const data=await response.json();
    if (!response.ok || !data.success) throw new Error(data.message || data.error || t('操作失败','Action failed'));
    return data;
  }

  async function loadAIProviders(message=''){
    const seq=++generation;
    root.setAttribute('aria-busy','true');
    if (!providers.length) root.textContent=t('正在读取 AI 服务…','Loading AI services…');
    try {
      const {providers:list}=await request();
      if (seq!==generation) return;
      providers=[...new Map(list.map(p=>[String(p.id),p])).values()];
      render();
      if (message && typeof message==='string') root.querySelector('.ai-message').textContent=message;
    } catch {
      if (seq===generation) root.innerHTML=`<div class="ai-message ai-warn" role="alert">${t('无法读取 AI 服务。','Could not load AI services.')} ${btn('reload',t('重新加载','Reload'))}</div>`;
    } finally {
      if (seq===generation) root.removeAttribute('aria-busy');
    }
  }

  function dialog(title,content,compact=false){
    const node=document.createElement('dialog');
    node.className=`ai-dialog${compact?' ai-compact':''}`;
    node.setAttribute('aria-label',title);
    node.innerHTML=`<header><h3>${esc(title)}</h3>${btn('close',t('关闭','Close'),'','cfg-ghost')}</header>${content}
      <div class="ai-message" role="status"></div>`;
    node.addEventListener('close',()=>node.remove(),{once:true});
    root.append(node);
    node.showModal();
    return node;
  }

  async function run(node,button,task){
    if (node.getAttribute('aria-busy')==='true') return;
    const message=node.querySelector('.ai-message');
    const label=button.textContent;
    node.setAttribute('aria-busy','true');
    button.disabled=true;
    button.textContent=t('处理中…','Working…');
    message.classList.remove('ai-warn');
    message.textContent='';
    try {
      await task();
    } catch (err) {
      message.textContent=err.message || t('操作失败，请稍后重试。','Action failed. Please try again.');
      message.classList.add('ai-warn');
    } finally {
      node.removeAttribute('aria-busy');
      button.disabled=false;
      button.textContent=label;
    }
  }

  function confirmAction(p,action,editor){
    const label=fullName(p);
    const uses=scope(p);
    let title,detail,confirmLabel,success;
    if (action==='default'){
      const previous=providers.filter(q=>q.provider_type===p.provider_type && q.is_default).map(fullName).join(' / ');
      title=t('切换默认服务商','Change default provider');
      detail=`${uses} · ${previous || t('未指定','None')} → ${label}`;
      detail+=t('。原服务商的启用状态不变，单独指定服务商的业务仍沿用原设置。','. Existing providers keep their status. Overrides are unaffected.');
      confirmLabel=t('确认切换','Change default');
      success=t(`已将 ${label} 设为默认`,`${label} is now the default.`);
    } else if (action==='disable'){
      title=t(`停用 ${label}？`,`Disable ${label}?`);
      detail=t(`影响范围为 ${uses}。已保存的配置会保留。`,`Applies to ${uses}. Saved settings will be kept.`);
      if (p.is_default) detail+=t('这是默认服务商，建议先切换默认服务。',' This is a default provider. Consider choosing a replacement first.');
      const unavailable=types(p).filter(k=>!providers.some(q=>q.id!==p.id && q.is_enabled && types(q).includes(k)));
      if (unavailable.length) {
        const lost=scope({provider_type:unavailable.join(',')});
        detail+=t(`停用后，${lost} 将没有已启用的服务商。`,` No enabled providers will remain for ${lost}.`);
      }
      confirmLabel=t('确认停用','Disable');
      success=t(`已停用 ${label}`,`${label} was disabled.`);
    } else if (action==='enable'){
      title=t(`启用 ${label}？`,`Enable ${label}?`);
      detail=t(`启用后可用于 ${uses}。`,`Applies to ${uses}.`);
      if (p.is_default) detail+=t('该服务商将恢复为默认。',' This provider will become the default again.');
      confirmLabel=t('确认启用','Enable');
      success=t(`已启用 ${label}`,`${label} was enabled.`);
    } else {
      title=t('试生成 1 秒音效？','Generate a one-second sample?');
      detail=t(`这将使用已保存的 ${label} 配置真实调用接口，可能产生费用。`,`This makes a real call to ${label} using the saved settings and may incur charges.`);
      confirmLabel=t('确认试生成','Generate sample');
    }
    const node=dialog(title,`<p>${esc(detail)}</p><div class="ai-actions">${btn('close',t('取消','Cancel'))}${btn('confirm',confirmLabel,p.id,'cfg-primary')}</div>`,true);
    const button=node.querySelector('[data-ai="confirm"]');
    button.onclick=()=>run(node,button,async()=>{
      if (action==='trial') {
        await request(`/${p.id}/test`,{});
        node.close();
        editor.querySelector('.ai-message').textContent=t('已成功生成 1 秒测试音效。','Generated a one-second sample.');
        return;
      }
      if (action==='default') await request(`/${p.id}/set-default`,{});
      else await request(`/${p.id}/toggle`,{enabled:action==='enable'});
      node.close();
      editor?.close();
      await loadAIProviders(success);
    });
  }

  function fieldHtml(p,f,index){
    const c=config(p,f),secret=sensitive(p,f),saved=secret && c?.has_value;
    const value=secret ? '' : String(c?.value ?? f.default ?? '');
    const label=esc(fieldName(f));
    const id=`ai-setting-${index}`;
    const attr=`id="${id}" name="${esc(f.key)}" ${f.required && !saved ? 'required' : ''}`;
    const placeholder=saved ? t('已保存，留空不修改','Saved, leave blank to keep') : f.placeholder || '';
    const options=(f.options || []).map(o=>String(o));
    const list=f.type==='select' && (isModel(f)||options.length>5);
    let control;
    if (f.type==='checkbox' && !secret){
      control=`<input ${attr} type="checkbox" ${['true','1'].includes(value)?'checked':''}>`;
    } else if (f.type==='select' && !list && !secret){
      if (!options.includes(value)) options.unshift(value);
      control=`<select ${attr}>${options.map(o=>`<option value="${esc(o)}" ${o===value?'selected':''}>${esc(o || t('请选择','Choose…'))}</option>`).join('')}</select>`;
    } else {
      control=`<input ${attr} type="${secret?'password':'text'}" ${secret?'autocomplete="new-password"':''}
        value="${esc(value)}" placeholder="${esc(placeholder)}" ${list?`list="${id}-list"`:''}>`;
      if (list) control+=`<datalist id="${id}-list">${options.map(o=>`<option value="${esc(o)}"></option>`).join('')}</datalist>
        <small>${t('可选择或输入模型和自定义值。','Choose from the list or enter a custom value.')}</small>`;
    }
    return `<div class="ai-field">
      <div class="ai-label"><label for="${id}">${label}${f.required?' *':''}</label>
        ${secret?`<div>${saved?btn('reveal',t('查看已存值','View saved'),p.id,'cfg-ghost'):''}${btn('show',t('显示输入','Show input'),p.id,'cfg-ghost')}</div>`:''}
      </div>${control}
      ${saved?'<output hidden></output>':''}
      ${f.description?`<small>${esc(f.description)}</small>`:''}
    </div>`;
  }

  // 已保存的密钥既不自动下载也不回填，查看时按需读取，留空时省略该字段。
  async function reveal(p,node,button,input){
    const output=button.closest('.ai-field').querySelector('output');
    if (!output.hidden) {
      output.textContent='';
      output.hidden=true;
      button.textContent=t('查看已存值','View saved');
      return;
    }
    await run(node,button,async()=>{
      const {provider}=await request(`/${p.id}?include_sensitive=true`);
      if (!node.open) return;
      const saved=provider.configs?.find(c=>c.key===input.name);
      if (saved?.decrypt_error || !saved?.value || saved.value==='********') throw new Error(t('无法读取已存值，请重新填写。','Saved value is unavailable. Please re-enter it.'));
      output.textContent=saved.value;
      output.hidden=false;
    });
    if (!output.hidden) button.textContent=t('隐藏已存值','Hide saved');
  }

  async function saveProviderConfig(event,providerId){
    event.preventDefault();
    const form=event.target,node=form.closest('dialog'),p=find(providerId);
    const configs=Object.create(null);
    for (const input of form.querySelectorAll('[name]')){
      const f=fields(p).find(field=>field.key===input.name);
      if (!f) continue;
      const value=input.type==='checkbox'?String(input.checked):input.value;
      if (sensitive(p,f) && !value) continue;
      if (value===String(config(p,f)?.value ?? '')) continue;
      configs[input.name]=value;
    }
    if (!Object.keys(configs).length) {
      node.querySelector('.ai-message').textContent=t('配置没有变化。','No changes to save.');
      return;
    }
    await run(node,form.querySelector('[type="submit"]'),async()=>{
      await request(`/${p.id}/config`,{configs});
      node.close();
      await loadAIProviders(t(`已保存 ${fullName(p)} 的配置。`,`Saved settings for ${fullName(p)}.`));
    });
  }

  function showProviderConfig(id){
    const p=find(id);
    if (!p) return;
    const basic=[],advanced=[];
    fields(p).forEach((f,i)=>{
      const section=f.required || sensitive(p,f) || isModel(f) ? basic : advanced;
      section.push(fieldHtml(p,f,i));
    });
    const audio=types(p).includes('sfx');
    const testLabel=audio?t('试生成 1 秒音效','Generate 1s sample'):t('检查配置','Check settings');
    const node=dialog(fullName(p),`
      <div class="ai-scope">${esc(scope(p))} · ${p.is_enabled?t('已启用','Enabled'):t('未启用','Disabled')}</div>
      ${p.description?`<p class="ai-muted">${esc(p.description)}</p>`:''}
      ${fields(p).length?`<form id="provider-config-form" autocomplete="off">
        ${basic.join('')}
        ${advanced.length?`<details ${basic.length?'':'open'}><summary>${t('高级设置','Advanced settings')}</summary>${advanced.join('')}</details>`:''}
        <div class="ai-actions"><small>${t('* 必填项','* Required')}</small>
          <button type="submit" class="cfg-btn cfg-primary">${t('保存配置','Save settings')}</button></div>
      </form>`:`<p>${t('该服务没有可编辑的字段。','This provider has no editable fields.')}</p>`}
      ${p.is_enabled?`<div class="ai-check"><small>${audio?t('试生成可能产生费用。','A sample may incur charges.'):t('仅检查已保存的必填项，不调用服务商接口。','Checks saved required fields only. No API call to the provider.')}</small>
        <div class="ai-actions">${btn('test',testLabel,id)}${btn('disable',t('停用','Disable'),id,'cfg-ghost')}</div></div>`:''}`);
    const form=node.querySelector('form');
    if (form) {
      form.onsubmit=e=>saveProviderConfig(e,id);
      form.oninput=()=>{
        form.dataset.dirty='true';
        node.querySelector('.ai-message').textContent='';
      };
    }
  }

  root.addEventListener('cancel',event=>{
    if (event.target.getAttribute('aria-busy')==='true') event.preventDefault();
  },true);
  root.addEventListener('click',event=>{
    const button=event.target.closest('[data-ai]');
    if (!button) return;
    const {ai:action,id}=button.dataset;
    const node=button.closest('dialog');
    if (node?.getAttribute('aria-busy')==='true' || action==='confirm') return;
    if (action==='close') return node.close();
    if (action==='reload') return loadAIProviders();
    if (action==='group') {
      selected=id;
      render();
      root.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
      return;
    }
    const p=find(id);
    if (!p) return;
    if (action==='edit') return showProviderConfig(id);
    if (action==='show' || action==='reveal'){
      const input=button.closest('.ai-field').querySelector('input');
      if (action==='reveal') return reveal(p,node,button,input);
      input.type=input.type==='password'?'text':'password';
      button.textContent=input.type==='text'?t('隐藏输入','Hide input'):t('显示输入','Show input');
      return;
    }
    if (node?.querySelector('form')?.dataset.dirty) {
      node.querySelector('.ai-message').textContent=t('请先保存修改，或关闭后重新打开。','Save your changes or reopen the dialog first.');
      return;
    }
    if (action==='test'){
      if (types(p).includes('sfx')) return confirmAction(p,'trial',node);
      return run(node,button,async()=>{
        await request(`/${id}/test`,{});
        node.querySelector('.ai-message').textContent=t('必填项已填写，尚未验证服务连接。','Required fields are present. Connectivity was not tested.');
      });
    }
    confirmAction(p,action,node);
  });

  window.addEventListener('popstate',()=>root.querySelectorAll('dialog[open]').forEach(node=>node.close()));
  window.loadAIProviders=loadAIProviders;
  window.showProviderConfig=showProviderConfig;
  window.saveProviderConfig=saveProviderConfig;
})();
