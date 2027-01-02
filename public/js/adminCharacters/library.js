// Shared by the character library and its editor. Keep API values out of HTML and event attributes.
const RoleUI = (() => {
  const $ = id => document.getElementById(id);
  const tr = (zh, en) => window.i18n?.currentLocale === 'en-US' ? en : zh;
  const api = '/api/character-templates';
  const headers = () => ({ Authorization: 'Bearer ' + localStorage.getItem('adminToken') });
  const obj = value => {
    if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return {}; } }
    return value && typeof value === 'object' ? value : {};
  };
  async function request(path = '', method = 'GET', body, signal) {
    const options = { method, headers: headers(), signal };
    if (body instanceof FormData) options.body = body;
    else if (body) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const res = await fetch(api + path, options);
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.success === false || data.error) throw new Error(data?.error || 'HTTP ' + res.status);
    return data;
  }
  function select(el, options, selected = el.value) {
    el.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
    if ([...el.options].some(o => o.value === selected)) el.value = selected;
  }
  const access = () => [['public',tr('公开','Public')],['admin',tr('管理员','Admin')],['creator_only',tr('创世者专属','Creator only')]];
  const roles = () => [['player',tr('普通玩家','Player')],['admin',tr('管理员','Admin')],['creator',tr('创世者','Creator')]];
  function summary(t) {
    const actions = new Set(Object.entries(obj(t.anim_set)).filter(([,v])=>v).map(([k])=>k));
    for (const [key,url] of Object.entries(t)) {
      const match = /^anim_(.+)_url$/.exec(key);
      if(match && url) actions.add(match[1]);
    }
    const bones = obj(t.bone_map);
    const audio = [t.anim_sounds,t.weapon_sounds].reduce((n,v) => n+Object.values(obj(v)).filter(Boolean).length,0);
    return { actions:actions.size, bones: ['root','rightHand','camera'].filter(k => bones[k]).length,
      calibrated: !!(t.is_calibrated || obj(t.calibration_config).isCalibrated), audio };
  }
  function missingModel(url){
    const title=tr('模型文件缺失','Model file missing')+' · HTTP 404';
    if(!url?.startsWith('/uploads/'))return title;
    return title+'\n'+tr('请恢复以下路径的文件，再点击重新加载。','Restore the file at this path and retry.')+'\n'+url;
  }
  return {$,tr,api,headers,request,select,access,roles,summary,obj,missingModel};
})();

const RoleLibrary = (() => {
  const {$,tr,request,select,access,roles,summary}=RoleUI;
  const host = $('page-characters');
  let items=[], controller, status=new Map(), ready=false;
  function node(tag, cls, label) {
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(label!=null)el.textContent=label;
    return el;
  }
  function mount() {
    host.innerHTML=`<section class="rc-library">
      <header><div class="rc-line"><h2></h2><span id="rc-total"></span></div>
        <button type="button" class="rc-primary" id="rc-new"></button></header>
      <div class="rc-filters">
        <input type="search" id="rc-search" autocomplete="off">
        <select id="tpl-filter-access"></select><select id="tpl-filter-role"></select><select id="rc-filter"></select>
      </div>
      <div id="templates-content" aria-live="polite"></div>
    </section>`;
    $('rc-new').onclick=()=>openTemplateModal();
    $('rc-search').oninput=render;
    for(const id of ['tpl-filter-access','tpl-filter-role','rc-filter'])$(id).onchange=render;
    $('templates-content').onclick=async e=>{
      const b=e.target.closest('button[data-id]');
      if(!b)return;
      const t=items.find(x=>String(x.id)===b.dataset.id);
      if(!t)return;
      if(b.dataset.remove!=='1'){openTemplateModal(t.id);return}
      if(!confirm(_tchTp('adminCharacters.deleteConfirm',{name:PlayerText.content('character',t.name)})))return;
      b.disabled=true;
      try{
        await request('/'+encodeURIComponent(t.id),'DELETE');
        showToast(_tchT('adminCharacters.deleted'));load();
      }catch(err){showToast(err.message,'error');b.disabled=false}
    };
    ready=true;
  }
  function translate(){
    if(host.classList.contains('active'))$('pageSubtitle').textContent=tr('管理角色模型、骨骼、校准、武器、动作和声音','Manage models, bones, calibration, weapons, motions and sounds');
    host.querySelector('h2').textContent=tr('角色模板库','Character templates');
    $('rc-new').textContent=tr('＋ 新建角色模板','＋ New character template');
    $('rc-search').placeholder=tr('搜索模板名称或描述','Search by name or description');
    $('rc-search').setAttribute('aria-label',$('rc-search').placeholder);
    select($('tpl-filter-access'),[['',tr('全部权限','All access')],...access()]);
    select($('tpl-filter-role'),[['',tr('全部身份','All roles')],...roles()]);
    select($('rc-filter'),[['',tr('全部状态','All statuses')],['missing',tr('文件缺失','Missing model')],['unavailable',tr('加载异常','Unavailable')],['bones',tr('待绑定','Not bound')],['calibration',tr('待校准','Not calibrated')],['inactive',tr('已停用','Disabled')]]);
    for(const id of ['tpl-filter-access','tpl-filter-role','rc-filter'])$(id).setAttribute('aria-label',$(id).options[0].text);
  }
  function render(){
    const accessKey=$('tpl-filter-access').value,roleKey=$('tpl-filter-role').value,filter=$('rc-filter').value;
    const q=$('rc-search').value.trim().toLowerCase();
    const labels=[tr('模板名称','Template'),tr('模型','Model'),tr('骨骼','Bones'),tr('校准','Calibration'),tr('动作','Motions'),tr('音效','Sounds'),tr('状态','Status'),tr('操作','Actions')];
    const table=node('table','rc-list');
    const head=table.createTHead().insertRow();
    labels.forEach(l=>head.append(node('th','',l)));
    const body=table.createTBody();
    const acl=Object.fromEntries(access()),who=Object.fromEntries(roles());
    const states={ok:tr('可用','Available'),missing:tr('文件缺失','Missing'),unavailable:tr('加载异常','Unavailable'),pending:tr('检查中','Checking'),unknown:tr('未检查','Unchecked')};
    for(const t of items){
      if(accessKey&&t.access_level!==accessKey||roleKey&&t.character_role!==roleKey)continue;
      const displayName=PlayerText.content('character',t.name);
      const description=PlayerText.content('character',t.description);
      if(q&&![t.name, displayName, t.description, description].some(v=>String(v||'').toLowerCase().includes(q)))continue;
      const info=summary(t), model=t.glb_url, state=status.get(model)||'unknown';
      if(filter&&!(filter==='inactive'?!t.is_active:filter==='bones'?model&&!info.bones:filter==='calibration'?model&&!info.calibrated:model&&state===filter))continue;
      const row=body.insertRow();
      function cell(txt,cls) {
        const td=row.insertCell();td.dataset.label=labels[td.cellIndex];
        if(txt!=null)td.append(node('span',cls,txt));
        return td;
      }
      const name=cell(),title=node('div','rc-line');
      const pic=node('span','rc-thumb',Array.from(displayName||'?')[0]);
      if(t.thumbnail_url){
        const img=node('img'); img.loading='lazy';img.alt='';
        img.onerror=()=>img.remove();img.src=t.thumbnail_url;pic.append(img);
      }
      const bio=node('div','rc-bio');
      const btn=node('button','rc-name',displayName);btn.dataset.id=t.id;
      btn.title=description||displayName;
      bio.append(btn);
      if(t.is_default)bio.append(node('small','rc-mark',tr('默认','Default')));
      bio.append(node('div','rc-muted', [acl[t.access_level]||t.access_level,who[t.character_role]||t.character_role].join(' · ')));
      if(description)bio.title=description;
      title.append(pic,bio);name.append(title);
      const modelCell=cell(!model?tr('内置角色','Built-in'):states[state],!model?'rc-muted':state==='ok'?'rc-ok':['missing','unavailable'].includes(state)?'rc-warning':'');
      if(model)modelCell.title=model.split('/').pop();
      cell(!model?'—':info.bones?info.bones+'/3':tr('待绑定','Not bound'),info.bones?'rc-ok':'rc-muted');
      cell(!model?'—':info.calibrated?tr('已校准','Calibrated'):tr('待校准','Pending'),info.calibrated?'rc-ok':'rc-muted');
      const motions=cell(info.actions);if(t.selected_anim_platform)motions.append(node('small','rc-source',t.selected_anim_platform));
      cell(info.audio||tr('系统默认','Default'),info.audio?'':'rc-muted');
      cell(t.is_active?tr('启用','Enabled'):tr('停用','Disabled'),t.is_active?'rc-dot':'rc-muted');
      const ops=cell(),edit=node('button','rc-edit',tr('编辑 →','Edit →')),del=node('button','rc-delete',tr('删除','Delete'));
      edit.dataset.id=del.dataset.id=t.id;del.dataset.remove='1';del.setAttribute('aria-label',del.textContent+' '+displayName);
      ops.append(edit,del);
    }
    $('rc-total').textContent=body.rows.length+' / '+items.length;
    $('templates-content').replaceChildren(body.rows.length?table:node('div','rc-empty',tr('没有符合条件的模板','No matching templates')));
  }
  // Only check local model URLs. Avoid downloading every model or probing external worlds.
  async function checkFiles(signal){
    const queue=[...new Set(items.map(t=>t.glb_url).filter(url=>/^\/uploads\//.test(url)))];
    queue.forEach(url=>status.set(url,'pending'));
    render();
    const worker=async()=>{
      while(queue.length&&!signal.aborted){
        const url=queue.shift();
        let state='unavailable';
        try{
          const res=await fetch(url,{method:'HEAD',signal});
          if(res.status===404||res.status===410)state='missing';
          else if(res.ok&&!res.headers.get('Content-Type')?.includes('text/html'))state='ok';
        }catch{}
        if(!signal.aborted)status.set(url,state);
      }
    };
    await Promise.all(Array.from({length:4},worker));
    if(!signal.aborted)render();
  }
  async function load(){
    controller?.abort();controller=new AbortController();
    const {signal}=controller;
    if(!ready)mount();
    translate();
    if(!items.length)$('templates-content').replaceChildren(node('div','rc-empty',tr('加载中…','Loading…')));
    try{
      const data=await request('/','GET',undefined,signal);
      if(signal.aborted)return;
      items=data.templates||[];status=new Map();await checkFiles(signal);
    }catch(err){
      if(signal.aborted)return;
      $('templates-content').replaceChildren(node('div','rc-empty',err.message));
    }
  }
  return {load,state:url=>status.get(url)};
})();
function loadTemplates(){return RoleLibrary.load()}
