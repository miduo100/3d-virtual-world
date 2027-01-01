// Shared controls for the world editor's online assets and kits.
(() => {
  'use strict';
  const api = window.OnlineShelf ||= {};
  const t = (zh,en) => window.adminText(zh,en);
  const el=(tag,cls='',text='')=>{
    const e=document.createElement(tag);
    if(cls)e.className='fal-'+cls;
    if(text!=='')e.textContent=text;
    return e;
  };
  const custom={
    world:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M3 12h18M12 3c-5 4-5 14 0 18 5-4 5-14 0-18',
    settings:'M3 7h4m6 0h8M3 17h9m6 0h3M7 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    city:'M2 21h20M4 21V9l6-3v15M10 11l10-5v15M14 13h2m-2 4h2M7 12v1m0 3v1M15 8V3',
    hills:'M2 19 10 4l5 10 3-6 4 11H2M7 10l3 2 2-2',
    sky:'M7 13C8 7 13 3 21 3c0 8-4 13-10 14l-4-4zM7 13H3l1-4 6-2m1 10v4l4-1 2-6M7 17l-3 3m11-12 1 1',
    car:'M3 17v-6l3-6h12l3 6v6H3zM3 11h18M6 14h2m8 0h2M5 17v3m14-3v3',
    castle:'M4 21V4h3v3h3V4h4v3h3V4h3v17H4M9 21v-5a3 3 0 0 1 6 0v5M4 11h16',
    anchor:'M12 7a2.5 2.5 0 1 0-.1 0M12 7v14M8 10h8M3 13c0 6 6 7 9 8 3-1 9-2 9-8M3 13l3 2m15-2-3 2',
    layers:'M2 8l10-5 10 5-10 5zM3 12l9 5 9-5M3 16l9 5 9-5'
  };
  function icon(key){
    const svg=window.UploadedLibrary.ui.icon(custom[key]?'cube':key);
    if(custom[key])svg.firstChild.setAttribute('d',custom[key]);
    return svg;
  }
  function button(cls,label,pictogram,caption,handler) {
    const b=el('button',cls);
    b.type='button';
    b.title=label;
    b.setAttribute('aria-label',label);
    if(pictogram)b.append(icon(pictogram));
    if(caption)b.append(caption);
    b.onclick=handler;
    return b;
  }
  function choice(cls,label,options,value,change){
    const select=el('select',cls);
    for(const [key,display] of options)select.add(new Option(display,key));
    select.setAttribute('aria-label',label);
    select.value=value;
    select.title=label;
    select.onchange=()=>change(select.value);
    return select;
  }
  function search(parent,id,placeholder,value,update,reload) {
    const wrap=el('div','search'),box=el('label'),input=el('input');
    input.type='search';input.id=id;input.maxLength=80;
    input.placeholder=placeholder;input.value=value;
    input.setAttribute('aria-label',placeholder);
    input.oninput=input.oncompositionend=e=>{if(!e.isComposing)update(input.value,false)};
    input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'){e.preventDefault();update(input.value,true)}};
    box.append(icon('search'),input);
    wrap.append(box,button('reload',t('刷新','Refresh'),'reload','',reload));
    parent.append(wrap);
    return input;
  }
  function message(host,text,retry) {
    const box=el('div','empty');
    box.append(icon('cube'),el('p','',text));
    if(retry)box.append(button('retry',t('重试','Retry'),'reload',t('重试','Retry'),retry));
    host.replaceChildren(box);
  }
  function picture(host,src) {
    if(!/^https:\/\//i.test(src))return;
    const image=el('img');
    image.loading='lazy';image.alt='';image.referrerPolicy='no-referrer';image.draggable=false;
    image.onerror=()=>image.remove();
    image.src=src;host.append(image);
  }
  function modal(cls,label) {
    const d=el('dialog','dialog');
    d.classList.add('fal-'+cls);d.setAttribute('aria-label',label);
    const head=el('header'),title=el('h2','',label);
    const close=button('close',t('关闭','Close'),'close','',()=>d.close());
    head.append(title,close);d.append(head);
    d.onkeydown=e=>e.stopPropagation();
    d.onclose=()=>d.remove();
    document.body.append(d);
    return {d,title,close};
  }
  function authHeaders() {
    try {
      if (typeof window.__editorAuthHeaders === 'function') return window.__editorAuthHeaders();
    } catch (e) { /* ignore */ }
    return {};
  }

  function notify(msg, type) {
    try {
      if (typeof window.showNotification === 'function') { window.showNotification(msg, type || 'info'); return; }
    } catch (e) { /* ignore */ }
    console.log('[freeAssetLibrary]', msg);
  }

  // Only map known service errors. Asset titles, provider names and unknown diagnostics stay intact.
  function errorMessage(error, format) {
    var msg = String((error && error.message) || error || '');
    if (msg === 'Failed to fetch') return format('网络请求失败，请检查连接。', 'Network request failed. Check your connection.');
    var errors = {
      '搜索失败': 'Search failed',
      '未知资产源': 'Unknown asset source',
      '资产 id 不合法': 'Invalid asset ID',
      '套件 id 不合法': 'Invalid kit ID',
      '路径未通过白名单校验': 'This path is not allowed',
      '域名不在白名单内': 'This host is not allowed',
      '该资产源不支持成套场景': 'This source does not support scene kits',
      '该资产源不需要 key': 'This source does not require an API key',
      'key 不能为空': 'Enter an API key',
      'key 长度异常': 'Invalid API key length',
      '下载失败（重试 3 次仍失败）': 'Download failed after three retries',
      '不是合法的 GLB 文件（magic 不匹配）': 'Invalid GLB file header',
      '跨套件零件反查不到资产 id': 'Could not find the asset ID for a part from another kit',
      '这个套件没有提供场景布局（可能仍在上架中），只能按单件使用': 'No layout is available. Use individual parts for now.',
      '布局没有可用摆放点（零件未下载成功或布局字段异常）': 'No usable placements. Check the downloaded parts and layout.'
    };
    var en = Object.prototype.hasOwnProperty.call(errors, msg) ? errors[msg] : msg
      .replace(/^拉取套件列表失败：/, 'Could not load kits. ')
      .replace(/^拉取套件详情失败：/, 'Could not load kit details. ')
      .replace(/上游 HTTP /, 'Upstream HTTP ')
      .replace(/^搜索失败 HTTP /, 'Search failed. HTTP ')
      .replace(/^下载失败 HTTP /, 'Download failed. HTTP ')
      .replace(/^文件体积异常：(\d+) 字节$/, 'Invalid file size ($1 bytes)')
      .replace(/^文件过大（(\d+) 字节），上限 (\d+)$/, 'File too large ($1 bytes, limit $2)')
      .replace(/^该套件摆放点 (\d+) 个，超过上限 (\d+)$/, 'Too many placements ($1, limit $2)')
      .replace(/^该套件共 (\d+) 个零件，超过上限 (\d+)$/, 'Too many parts ($1, limit $2)')
      .replace(/^所有零件都下载失败，未写入任何对象.*$/, 'All part downloads failed. No objects were created.');
    return format(msg, en);
  }

  function fmtSize(s) {
    if (!s || typeof s !== 'object') return '';
    var f = function (v) { return (Math.round((Number(v) || 0) * 10) / 10); };
    return f(s.x) + '×' + f(s.y) + '×' + f(s.z) + 'm';
  }


  async function request(url,method='GET',data,signal) {
    const verb=method!=='GET';
    const res=await fetch('/api/free-assets/'+url,{
      method,signal,cache:'no-store',
      headers:verb?{'Content-Type':'application/json',...authHeaders()}:authHeaders(),
      body:verb?JSON.stringify(data):undefined
    });
    const j=await res.json().catch(()=>({}));
    if (!res.ok||!j.success) {
      const err=new Error(j.error||j.details||'HTTP '+res.status);
      err.info=j;
      throw err;
    }
    return j;
  }
  api.ui={t,el,icon,button,choice,search,picture,message,modal,fmtSize,request,authHeaders,notify,
    explain:error=>errorMessage(error,t)};
})();
