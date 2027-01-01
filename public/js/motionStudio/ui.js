// Shared controls for the motion workspace. Template names and prompts are plain text.
window.MotionUI = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const tr = (zh, en) => window.adminText(zh,en);
  const paths = {
    plug:'M8 3v5m8-5v5M5 8h14m-12 0v4a5 5 0 0 0 10 0V8m-5 9v4',
    globe:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3c5 4 5 14 0 18-5-4-5-14 0-18Z',
    plus:'M12 4v16M4 12h16', close:'M6 6l12 12M18 6 6 18',
    cube:'m12 2 9 5v10l-9 5-9-5V7Zm9 5-9 5-9-5m9 5v10',
    down:'m6 9 6 6 6-6',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
    focus:'M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
    expand:'M14 4h6v6m0-6-7 7m-3 9H4v-6m0 6 7-7',rotate:'M6 17c-6-2-4-10 6-10s12 8 3 10H9m3-3-3 3 3 3',
    play:'M7 4v16l13-8Z',pause:'M7 5h3v14H7Zm7 0h3v14h-3Z',back:'M5 5v14m14 0L9 12l10-7Z',
    repeat:'m15 2 4 4-4 4m4-4H7a4 4 0 0 0-4 4v2m6 10-4-4 4-4m-4 4h12a4 4 0 0 0 4-4v-2',
    download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
    frames:'M12 2 22 12 12 22 2 12Z M12 8v8m-4-4h8',left:'m15 5-7 7 7 7',right:'m9 5 7 7-7 7',
    trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',redo:'M20 10H8a5 5 0 0 0 0 10h5M15 5l5 5-5 5',
    history:'M3 4v6h6m-6 0a9 9 0 1 1 1 7m8-10v5l3 2',check:'m4 12 5 5L20 6',
    stars:'m10 4 2.5 6 6 2.5-6 2.5-2.5 6-2.5-6-6-2.5 6-2.5Zm9-2v6m-3-3h6m-2 12v4m-2-2h4',
    undo:'M4 10h12a5 5 0 0 1 0 10h-5M9 5l-5 5 5 5',
    copy:'M8 8h12v13H8zM4 16V3h12',refresh:'M21 4v6h-6m-12 10v-6h6m12-4a9 9 0 0 0-17-2m-1 6a9 9 0 0 0 17 2',
    file:'M5 3h10l4 4v14H5ZM14 3v5h5m-10 4h6m-6 4h4',
    walk:'M15 4a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0ZM5 12l2-3 5-2 3 4 4 1m-7-5-2 7 5 3 1 5m-6-8-1 4-4 3',
    idle:'M14 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM5 10l5-1h4l5 1m-7-1v6m-3 6 3-6 3 6',
    run:'M18 4a1.6 1.6 0 1 1-3 0 1.6 1.6 0 1 1 3 0ZM5 9l4-3 5 2 2 4 5-1m-7-3-4 6 6 2-2 6m-4-8-3 4H2',
    jump:'M14 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM5 3l3 6 4 1 4-1 3-6m-7 7v5l6 4m-6-4-6 4M8 22h8',
    turn_left:'M6 10a8 8 0 1 1 0 8M6 4v6h6',turn_right:'M18 10a8 8 0 1 0 0 8m0-6V4m0 6h-6',
    sword:'m7 13 10-10 4-.5-.5 4L10 17m-5-6 8 8M3 21l5-5',
    shield:'M12 3 4 6v5q0 7 8 10 8-3 8-10V6Z',
    combo:'m12 3-8 10h7l-1 8 10-12h-8Z'
  };
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    const path = document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',paths[name] || paths.sword);
    for (const [k,v] of Object.entries({width:18,height:18,viewBox:'0 0 24 24',stroke:'currentColor',
      'stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true,
      fill:['play','pause'].includes(name)?'currentColor':'none'})) svg.setAttribute(k,v);
    svg.append(path);
    return svg;
  }
  function node(tag,label,cls) {
    const el=document.createElement(tag);
    if(label!=null)el.textContent=label;
    if(cls)el.className=cls;
    return el;
  }
  function button(label,fn,cls) {
    const b=node('button',label,cls); b.type='button'; b.onclick=fn; return b;
  }
  function setIcon(el,key) {
    el.querySelector('svg')?.remove();
    el.prepend(icon(key));
  }
  function labels() {
    for (const el of document.querySelectorAll('[data-t]')) el.textContent=tr(...el.dataset.t.split('|'));
    for (const el of document.querySelectorAll('[data-icon]')) setIcon(el,el.dataset.icon);
    for (const el of document.querySelectorAll('[data-tip]')) {
      el.title=tr(...el.dataset.tip.split('|'));el.setAttribute('aria-label',el.title);
    }
    $('factory-language').value=window.i18n.getCurrentLocale();
    $('site').textContent=location.host;
    $('search').placeholder=$('search').title;
    document.title=tr('AI 动作工厂 · 创世','AI Motion Factory · Genesis');
    connectionLabel();
  }
  let timer;
  function toast(msg,error=false) {
    const el=$('toast');
    el.textContent=msg;el.classList.toggle('error',error);el.hidden=false;
    clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,error?6000:3300);
  }
  const dialog=$('dialog');
  $('close').onclick=()=>dialog.close();
  function show(title,body,footer=[]) {
    $('dialog-title').textContent=title;
    $('dialog-body').replaceChildren(...body);$('dialog-footer').replaceChildren(...footer);
    if(!dialog.open)dialog.showModal();
  }
  function confirmAction(title,detail,label,fn) {
    show(title,[node('p',detail)],[
      button(tr('取消','Cancel'),()=>dialog.close(),'outline'),
      button(label,()=>{dialog.close(); fn();},'primary')
    ]);
  }
  async function copyText(text) {
    try {await navigator.clipboard.writeText(text);return true;}catch{}
    const el=node('textarea');el.value=text;
    el.style.cssText='position:fixed;left:-1000px;top:0';
    (dialog.open?dialog:document.body).append(el);el.select();
    try {return document.execCommand('copy');}catch{return false;}finally{el.remove();}
  }
  function showTask(text) {
    const area=node('textarea',null,'field');area.value=text;area.readOnly=true;
    const note=node('p',tr('粘贴到已连接本站的同一 AI 对话中。','Paste into the same AI chat connected to this site.'));
    show(tr('任务提示词','Task prompt'),[note,area],[button(tr('复制提示词','Copy prompt'),async()=>{
      if(await copyText(text)){dialog.close();toast(tr('提示词已复制','Prompt copied'));}
      else {area.select();note.textContent=tr('已选中内容，请手动复制。','Text selected. Copy it manually.');}
    },'primary')]);
    area.select();
  }
  function adminLink() {
    const link=node('a',tr('MCP 管理中心','MCP Center'));
    link.target='_blank';link.rel='noopener noreferrer';link.href='/admin.html#mcp';return link;
  }
  // Pairing belongs to the AI client. The legacy builder switch cannot report its status.
  function connectionLabel() {
    const el=$('connection');
    el.textContent=tr('连接说明','MCP help');
    el.title=tr('如何让 AI 接收动作任务','How to send motion tasks to your AI');
  }
  const openCenter=()=>adminLink().click();
  $('help').onclick=openCenter;
  $('connection').onclick=()=>{
    show(tr('让 AI 接收动作任务','Send motion tasks to your AI'),[
      node('strong',tr('已连接本站','Already connected to this site')),
      node('p',tr('本站 /mcp/admin 会话已有「世界搭建与动作」写入权限时，可直接发送任务，无需第二把密钥。原有本地搭建连接也可继续使用。','If your /mcp/admin session allows writes to World building and motion, send the task directly. No second key is needed. Existing local builder connections still work.')),
      node('strong',tr('首次配对','First connection')),
      node('p',tr('MCP 管理中心默认已包含「世界搭建与动作」（build）。只做动作时，可在「调整权限和有效期」里取消其他模块。','MCP Center includes World building and motion (build) by default. For motion work alone, you can deselect the other modules under Customize access and duration.')),
      node('p',tr('点「一键复制给 AI」，把整段配对说明发给你信任的 AI。配对码只用一次，请勿粘贴到动作要求中。','Click Copy for AI and send the entire message to a trusted AI. Keep the one-time pairing code out of the motion brief.')),
      node('strong',tr('发送任务并验收','Send and review')),
      node('p',tr('选择角色和动作，点「开始摆姿势」。确认起始姿势，逐帧摆好后点「完成摆放」，再复制任务到同一对话。AI 用 motion_get_frame 查看各帧，用 motion_compose 合成或回传本地 GLB。也可以切换到「提示词调整」直接调整已有动作。','Start posing, add key poses, preview and paste the task into the same chat. Your AI can read each pose with motion_get_frame, use motion_compose or upload a custom GLB. For simple edits, choose Prompt only.'))
    ],[button(tr('打开 MCP 管理中心','Open MCP Center'),openCenter,'primary')]);
  };
  function createTemplate(onCreated) {
    const input=node('input',null,'field');input.placeholder=tr('模板名称','Character name');input.maxLength=100;
    const glb=node('input',null,'field');glb.type='file';glb.accept='.glb,.gltf';
    const platform=node('select',null,'field');
    for(const p of window.SUPPORTED_PLATFORMS||[])platform.add(new Option(p.name,p.id));
    const manual=new Option(tr('手动设置','Manual'),'manual');
    if(![...platform.options].some(o=>o.value==='manual'))platform.add(manual);
    const note=node('p',tr('请上传包含骨骼和贴图的独立 GLB 文件。新模板将出现在公开角色库。','Use a self-contained rigged GLB with textures. The new template is public.'));
    const submit=button(tr('新建公开模板','Create public template'),async()=>{
      if(!input.value.trim()||!glb.files.length){note.textContent=tr('请填写名称并选择模型。','Name and model are required.');return;}
      const data=new FormData();
      data.append('name',input.value.trim());data.append('access_level','public');data.append('character_role','player');
      data.append('glb_file',glb.files[0]);data.append('model_source_platform',platform.value);
      const map=window.generateSystemBoneMap?.(platform.value);
      if(map)data.append('auto_bone_map',JSON.stringify(map));
      submit.disabled=true;
      try{
        const response=await fetch('/api/character-templates',{method:'POST',body:data});
        const result=await response.json();
        if(!response.ok||!result.template)throw Error(result.error||tr('创建失败','Creation failed'));
        dialog.close();onCreated(result.template.id);
      }catch(error){note.textContent=error.message;note.className='error';}
      finally{submit.disabled=false;}
    },'primary');
    show(tr('新建角色模板','New character template'),[input,node('p',tr('骨骼平台','Rig platform')),platform,node('p',tr('角色模型','Character model')),glb,note],[submit]);
  }
  return {$,tr,node,icon,setIcon,button,labels,toast,show,showTask,copyText,confirmAction,createTemplate,checkConnection:connectionLabel,adminLink};
})();
