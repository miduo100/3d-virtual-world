/* 定制 NPC 管理。密钥只在新输入时提交，预览和列表不读取已保存的值。 */
(function () {
  'use strict';
  const {t,esc,icon}=window.MonsterAdmin;
  const list=document.getElementById('custom-npc-list'),modal=document.getElementById('customNPCModal');
  const $=s=>modal.querySelector(s);
  const lang=()=>t('zh','en');
  const zh='zh-CN',en='en-US',locale=()=>t(zh,en),other=code=>code===zh?en:zh;
  const languages=[zh,en],identityFields=['name','tag','greeting','farewell','description','fallback_reply'];
  const faqFields=['question','answer'];
  const languageLabel=code=>code===zh?t('中文','Chinese'):t('英文','English');
  const localized=(row,key,code=locale())=>row.translations?.[code]?.[key]?.trim()||
    row.translations?.[other(code)]?.[key]?.trim()||row[key]||'';
  // 旧数据没有语言标记。只将原文放入一栏，留空的译文不要用回退值填充。
  function editableText(row,keys){
    const pair={[zh]:{},[en]:{}};
    for(const key of keys){
      for(const code of languages)pair[code][key]=row.translations?.[code]?.[key]||'';
      if(!pair[zh][key]&&!pair[en][key]&&row[key]){
        const english=/[a-z]/i.test(row[key])&&!/[\u3400-\u9fff]/.test(row[key]);
        pair[english?en:zh][key]=row[key];
      }
    }
    return pair;
  }
  function withOriginals(row,keys){
    const result={...row};
    for(const key of keys)result[key]=localized(row,key,zh);
    return result;
  }
  const names={guide:['Linghe','Travel guide'],sage:['Qinglan','Elder'],bot:['Fuguang','Service bot'],
    smith:['Chitao','Blacksmith'],keeper:['Juanjuan','Librarian'],guard:['Xingling','Gate guard']};
  const templates=()=>NpcStudio.list.map(p=>({...p,name:t(p.name,names[p.id][0]),role:t(p.role,names[p.id][1])}));
  const modes=()=>({fixed:t('固定问答','Fixed answers'),hybrid:t('固定优先 + AI','FAQ then AI'),ai:t('仅 AI','AI only')});
  const interactions=()=>({chat:t('对话','Chat'),chat_pet:t('对话中新增宠物','Chat with Add pet'),pet_upload:t('直接新增宠物','Open Add pet')});
  const interactionNote=n=>n.click_action==='chat_pet'
    ?t('玩家可以和角色对话，也能点「新增宠物」打开个人中心的上传窗口。','Players can chat or select Add pet to open the profile upload form.')
    :t('玩家与角色互动时，直接打开个人中心的新增宠物窗口，上传宠物照片。','Interacting opens the same Add pet form used in the player profile.');
  const pictureIcon='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="1.6"/><path d="m3 17 5-4 3 2 5-5 5 5"/></svg>';
  const states=()=>({draft:t('草稿','Draft'),published:t('已发布','Live'),disabled:t('已停用','Offline')});
  const labels=()=>({look:t('形象与身份','Character'),dialogue:t('对话内容','Dialogue'),ai:t('独立 API','API key'),map:t('位置与行为','Placement'),test:t('试聊','Try chat')});
  const sources=()=>({fixed:t('固定回答','FAQ'),ai:t('模型回答','AI'),fallback:t('兜底回答','Fallback')});
  const preset={
    openai:'https://api.openai.com/v1/chat/completions',
    qwen:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    doubao:'https://ark.cn-beijing.volces.com/api/v3/chat/completions',custom:''
  };
  const uid=()=>crypto.randomUUID?.()||'npc-'+Date.now()+'-'+Math.random().toString(36).slice(2);
  const pill=status=>`<span class="cn-state cn-${esc(status)}">${states()[status]||states().draft}</span>`;
  const pt=n=>n.position_set?`X ${Number(n.position?.x).toFixed(1)} · Z ${Number(n.position?.z).toFixed(1)}`:t('待放置','Unplaced');
  const btn=(act,title,symbol,style='',text=true)=>`<button type="button" class="cn-btn ${style}" data-act="${act}" title="${esc(title)}" aria-label="${esc(title)}">${symbol?icon(symbol):''}${text?esc(title):''}</button>`;
  const opt=(choices,value)=>Object.entries(choices).map(([v,label])=>`<option value="${esc(v)}" ${value===v?'selected':''}>${esc(label)}</option>`).join('');
  const check=(key,label,v)=>`<label class="cn-check"><input type="checkbox" data-key="${key}" ${v?'checked':''}>${label}</label>`;
  const field=(key,label,value,attrs='',lines=0)=>`<label class="cn-field"><span>${label}</span>${lines?`<textarea data-key="${key}" rows="${lines}" ${attrs}>${esc(value)}</textarea>`:`<input data-key="${key}" value="${esc(value)}" ${attrs}>`}</label>`;
  function bilingual(row,key,label,max,lines=0){
    return `<div class="cn-grid cn-pair">${[locale(),other(locale())].map(code=>
      field(key,`${label} <b>${languageLabel(code)}</b>`,row.translations[code][key],
        `lang="${code}" maxlength="${max}"`,lines)).join('')}</div>`;
  }
  const select=(k,label,choices,v)=>`<label class="cn-field"><span>${label}</span><select data-key="${k}">${opt(choices,v)}</select></label>`;
  const modeSelect=n=>select('chat_mode',t('回答方式','Answer mode'),modes(),n.chat_mode);
  let rows=[],seq=0,editor,busy=false;
  async function request(path='',method='GET',data,signal){
    const file=data instanceof FormData;
    const res=await fetch('/api/custom-npc'+path,{method,signal,cache:'no-store',headers:{
      'Authorization':'Bearer '+(localStorage.getItem('adminToken')||''),...(data&&!file?{'Content-Type':'application/json'}:{})
    },body:file?data:data?JSON.stringify(data):undefined});
    const json=await res.json().catch(()=>null);
    if(!res.ok||!json||json.success===false) throw Error(json?.error||t('请求失败，请刷新重试','Request failed. Please refresh.'));
    return json;
  }
  function renderList(){
    const live=rows.filter(n=>n.status==='published').length;
    list.innerHTML=`<div class="cn-line cn-heading">
      <div><h2>${t('定制 NPC','Custom NPCs')}</h2><p>${t('选择模型或上传图片，设置互动方式，再放入主世界。','Choose a model or upload an image, set the interaction and place your NPC.')}</p></div>
      <div class="cn-line">${btn('reload',t('刷新','Refresh'),'refresh','',false)}${btn('new',t('新建 NPC','New NPC'),'plus','cn-primary')}</div>
    </div>
    <section class="cn-box cn-gallery">
      <div class="cn-line"><h3>${t('从形象创建','Start with a character')}</h3>
        <div class="cn-line cn-gallery-actions"><a href="/npc-studio.html" target="_blank" rel="noopener">${t('3D 图鉴','3D gallery')} ↗</a>
          <button type="button" class="cn-btn" data-act="image-new">${pictureIcon}${t('用图片创建','Use an image')}</button></div></div>
      <div class="cn-presets">${templates().map(p=>`<button type="button" style="--glow:${p.tint}" data-shape="${p.id}">
        <canvas width="240" height="196" aria-hidden="true"></canvas><b>${p.name}</b><small>${p.role}</small></button>`).join('')}</div>
    </section>
    <section class="cn-box"><div class="cn-line"><h3>${t('我的 NPC','My NPCs')} <small>${rows.length}</small></h3>
      <span class="cn-stats">${live} ${t('已发布','live')}　${rows.filter(n=>n.status==='draft').length} ${t('草稿','drafts')}</span></div>
      ${rows.map((n,i)=>{
        const pet=n.click_action==='pet_upload',image=n.appearance_type==='image',model=templates().find(p=>p.id===n.shape_id);
        const action=n.status==='published'?'pause':'resume';
        return `<div class="cn-row" data-row="${i}">
          <div class="cn-who">${image
            ?n.image_url?`<img alt="" loading="lazy" src="${esc(n.image_url)}">`:`<span>${pictureIcon}</span>`
            :`<canvas data-thumb="${model?.id||'guide'}" width="120" height="120"></canvas>`}
            <div><b>${esc(localized(n,'name'))}</b><small>${esc(localized(n,'tag')||(image?t('图片形象','Image'):model?.role))}</small></div></div>
          <div>${pill(n.status)}<small>${pt(n)}</small></div>
          <div class="cn-method"><span>${n.click_action==='chat'?modes()[n.chat_mode]||modes().fixed:interactions()[n.click_action]}</span>
            <small>${pet?t('个人中心 · 我的宠物','Profile · My pets'):n.chat_mode==='fixed'?t('无需密钥','No key needed'):esc(n.ai_model||'—')+' · '+(n.has_key?t('已绑定','Key saved'):t('待绑定','No key'))}</small></div>
          <div class="cn-line cn-actions">
            ${!pet?btn('test',t('试聊','Try chat'),null,'cn-link'):''}
            ${btn('edit',t('编辑','Edit'),'edit')}
            ${btn('map',t('调整位置','Placement'),'pin','',false)}
            ${n.status==='draft'?'':btn(action,action==='pause'?t('停用','Disable'):t('重新发布','Publish'),action==='pause'?'pause':'play','',false)}
            ${btn('copy',t('复制为草稿','Copy to draft'),'copy','',false)}
            ${btn('delete',t('删除','Delete'),'trash','cn-danger',false)}
          </div></div>`;
      }).join('')||`<p class="cn-empty">${t('从上方选择一款形象，创建第一位 NPC。','Choose a character above to get started.')}</p>`}
    </section>`;
    _waitForTHREE().then(()=>{
      list.querySelectorAll('canvas').forEach(el=>AdminNpcVisuals.paintThumb(el,el.dataset.thumb||el.parentNode.dataset.shape));
    }).catch(()=>showToast(t('预览加载失败，请刷新','Refresh to load the 3D previews'),'error'));
  }
  async function load(){
    const ticket=++seq;
    if(!list.childElementCount) list.textContent=t('正在加载角色…','Loading…');
    try{
      const data=await request();
      if(ticket!==seq)return;
      rows=data;
      renderList();
    }catch(e){
      if(ticket===seq)list.innerHTML=`<p class="cn-error">${esc(e.message)}</p>${btn('reload',t('重试','Retry'),'refresh')}`;
    }
  }
  list.addEventListener('click',async event=>{
    const button=event.target.closest('button');
    if(!button||busy||modal.open)return;
    const n=rows[button.closest('[data-row]')?.dataset.row],action=button.dataset.act;
    busy=button.disabled=true;
    try{
      if(button.dataset.shape||action==='new'||action==='image-new')return await open(null,'look',button.dataset.shape,false,action==='image-new');
      if(action==='reload')return await load();
      if(!n)return;
      if(['edit','map','test','copy'].includes(action))return await open(n.id,action==='edit'||action==='copy'?'look':action,undefined,action==='copy');
      const remove=action==='delete',disable=action==='pause';
      const msg=remove?t('永久删除','Permanently delete'):disable?t('停用','Disable'):t('重新发布','Publish');
      if(!confirm(`${msg}「${localized(n,'name')}」？`))return;
      const path='/'+encodeURIComponent(n.id);
      if(remove)await request(path,'DELETE');
      else await request(path+'/status','POST',{status:disable?'disabled':'published'});
      await load();
    }catch(e){showToast(e.message,'error')}
    finally{busy=button.disabled=false}
  });

  function welcome(action,name,code){
    if(!name)return '';
    if(action==='pet_upload')return code===zh?`你好，我是${name}。来上传照片，带宠物进入主世界吧！`:`Hi, I'm ${name}. Add a pet using your photos!`;
    if(action==='chat_pet')return code===zh?`你好，我是${name}。想带宠物来主世界吗？点「新增宠物」就能上传照片。`:`Hi, I'm ${name}. Select Add pet to bring a pet here with photos.`;
    return code===zh?`你好，我是${name}。有什么想问的？`:`Hello, I'm ${name}. What would you like to know?`;
  }
  function introduction({name,tag},code){
    if(!name)return '';
    // 自定义标签也可能是一句话，不直接拼入自我介绍。
    const role=NpcStudio.list.some(p=>(code===zh?p.role:names[p.id][1])===tag)?tag:'';
    return code===zh?`我是${role}${name}。欢迎来到主世界！`:`I’m ${name}${role?', the '+role:''}. Welcome!`;
  }
  function starter(id,image=false){
    const p=NpcStudio.list.find(n=>n.id===id)||NpcStudio.list[0];
    const translations={},questions={};
    for(const code of languages){
      const [name,tag]=image?(code===zh?['新角色','世界居民']:['New NPC','World resident']):
        code===zh?[p.name,p.role]:names[p.id];
      translations[code]={name,tag,greeting:welcome('chat',name,code),farewell:'',description:'',
        fallback_reply:code===zh?'这件事我还不太清楚，换个问题试试吧。':'I’m not sure yet. Try another question.'};
      questions[code]={question:code===zh?'你是谁？':'Who are you?',answer:introduction({name,tag},code)};
    }
    return {
      translations,avatar_emoji:image?'💬':({guide:'🧭',sage:'🌿',bot:'🤖',smith:'🔨',keeper:'📚',guard:'🛡️'})[p.id],
      world_name:'',status:'draft',shape_id:p.id,appearance_type:image?'image':'model',image_url:'',
      position:{x:0,y:0,z:0},position_set:false,auto_ground:true,voice_enabled:true,
      detect_range:9,approach_range:4,face_player:true,greet_trigger:'both',click_action:'chat',
      chat_mode:'fixed',system_prompt:'',ai_endpoint:preset.openai,ai_provider:'openai',ai_model:'',
      faq:[{id:uid(),translations:questions,aliases:['介绍一下自己','Introduce yourself'],quick:true}]
    };
  }
  async function open(id,tab='look',shape='guide',copy=false,image=false){
    const record=id?await request('/'+encodeURIComponent(id)):null;
    const n=starter(record?.shape_id||shape,image);
    if(record){
      for(const k of Object.keys(n))if(record[k]!=null)n[k]=record[k];
      n.translations=editableText(record,identityFields);
      n.faq=(record.faq||[]).map(q=>({id:q.id,quick:q.quick,aliases:q.aliases||[],translations:editableText(q,faqFields)}));
      n.shape_id=record.shape_id||'guide';
      n.has_key=!!record.has_key&&!copy;
      if(copy){n.status='draft'; n.position_set=false; n.position={x:0,y:0,z:0}}
      else n.id=id;
    }
    // 模板随本语言的名称联动。已留空的译文与手写内容均不自动覆盖。
    const generated={};
    for(const code of languages){
      const entry=n.translations[code],first=n.faq[0]?.translations[code];
      generated[code]={
        name:!record&&!image,tag:!record&&!image,
        greeting:!!entry.name&&entry.greeting===welcome(n.click_action,entry.name,code),
        intro:entry.name&&first?.answer===introduction(entry,code)?first:null
      };
      if(copy&&entry.name){
        entry.name=entry.name.slice(0,code===zh?97:95)+(code===zh?' 副本':' copy');
        syncIntroduction(n,code,generated[code]);
      }
    }
    editor={n,copy,tab,generated,locale:locale(),usage:copy?null:record?.usage,dirty:copy,session:uid(),lines:[],initialKeyUrl:record?.ai_endpoint||'',
      aiKey:'',clear:false,testing:false,saving:false,legacy:record&&!record.shape_id&&n.appearance_type==='model',
      file:null,localUrl:'',controller:new AbortController()};
    renderEditor();
    modal.showModal();
    mountAppearance();
    switchTab(tab);
  }
  function renderEditor(){
    const {n}=editor;
    modal.innerHTML=`<header class="cn-line cn-header"><h2 id="cn-title">${n.id?t('编辑 NPC','Edit NPC'):t('新建 NPC','New NPC')}</h2>${pill(n.status)}
      <div class="cn-line cn-end cn-locale" role="group" aria-label="${t('预览语言','Preview language')}">
        <small>${t('预览语言','Preview in')}</small>
        ${languages.map(code=>`<button type="button" data-locale="${code}" aria-pressed="${code===editor.locale}">${code===zh?'中文':'English'}</button>`).join('')}
      </div>${btn('close',t('关闭','Close'),'close','',false)}</header>
      <div class="cn-body">
        <aside class="cn-aside"><div id="cn-preview"></div><div id="cn-info"></div></aside>
        <div class="cn-edit"><nav class="cn-line cn-tabs"></nav><div class="cn-pane"></div></div>
      </div>
      <div class="cn-feedback" role="status" hidden></div>
      <footer class="cn-line cn-footer">${btn('cancel',t('取消','Cancel'))}
        <div class="cn-line cn-end">
        ${n.status!=='published'?btn('save',n.status==='disabled'?t('保存修改','Save'):t('保存草稿','Save draft')):''}
        ${btn('publish',n.status==='published'?t('保存并更新','Update live NPC'):t('发布到主世界','Publish'),'check','cn-primary')}</div>
      </footer>`;
  }
  function report(msg='',bad=false){
    const bar=$('.cn-feedback');
    if(!bar)return;
    bar.hidden=!msg;
    bar.classList.toggle('cn-error',bad);bar.textContent=msg;
  }
  function summary(){
    const {n,clear,aiKey,initialKeyUrl}=editor;
    const pet=n.click_action==='pet_upload';
    const has=aiKey||(!clear&&n.has_key&&initialKeyUrl===n.ai_endpoint);
    const view=key=>localized(n,key,editor.locale);
    $('#cn-info').innerHTML=`<strong>${esc(view('name')||'—')}</strong><small>${esc(view('tag'))}</small>
      ${n.greet_trigger!=='none'&&view('greeting')?`<div class="cn-intro">${esc(view('greeting'))}</div>`:''}
      <p>${n.click_action==='chat'?modes()[n.chat_mode]:interactions()[n.click_action]}${pet?'':n.chat_mode!=='fixed'?' · '+(has?t('密钥已设','Key set'):t('待绑定','No key')):` · ${n.faq.length} ${t('条',n.faq.length===1?'entry':'entries')}`}</p>
      <p>${icon('pin')} ${pt(n)}</p>`;
  }
  function switchTab(tab,scroll=0){
    const e=editor,n=e.n,pet=n.click_action==='pet_upload';
    if(pet&&!['map','look'].includes(tab))tab='look';
    e.subview?.dispose();e.subview=null;e.tab=tab;
    if(e.speaking)stopVoice();
    report();
    summary();
    $('.cn-tabs').innerHTML=Object.entries(labels()).filter(([k])=>!pet||['map','look'].includes(k)).map(([k,v])=>
      `<button type="button" data-tab="${k}" aria-pressed="${k===tab}">${v}</button>`).join('');
    const pane=$('.cn-pane');
    pane.innerHTML=({look:lookPane,dialogue:dialoguePane,ai:aiPane,map:mapPane,test:testPane})[tab](n);
    pane.scrollTop=scroll;
    if(tab==='look'&&n.appearance_type==='model')mountPicker(e,scroll);
    if(tab==='map')e.subview=AdminNpcVisuals.mountMap($('#cn-map'),{
      position:n.position_set?n.position:null,autoGround:n.auto_ground,npcs:rows.filter(r=>r.id!==n.id).map(r=>({...r,name:localized(r,'name')})),lang:lang(),
      onChange:({position,autoGround})=>{
        n.position=position;n.auto_ground=autoGround;n.position_set=true;
        e.dirty=true;report();summary();$('#cn-loc').textContent=pt(n);
      }
    });
    if(tab==='test')drawChat();
    if(tab==='ai')keyState();
  }
  function mountAppearance(){
    const e=editor,n=e.n,host=$('#cn-preview');
    e.preview?.dispose();
    e.preview=null;
    host.replaceChildren();
    host.classList.toggle('cn-photo',n.appearance_type==='image');
    if(n.appearance_type==='image'){
      const src=e.localUrl||n.image_url;
      if(!src){
        host.innerHTML=`${pictureIcon}<span>${t('请选择角色图片','Choose a character image')}</span>`;
        return;
      }
      const img=new Image();
      img.alt=t('图片形象预览','Image preview');
      img.onerror=()=>{if(img.isConnected)host.textContent=t('无法显示图片，请重新选择','Select a different image')};
      img.src=src;
      host.append(img);
      return;
    }
    _waitForTHREE().then(()=>{
      if(e===editor&&host.isConnected&&!e.preview&&n.appearance_type==='model'){
        e.preview=AdminNpcVisuals.mountPreview(host,{shapeId:n.shape_id,lang:lang()});
      }
    }).catch(()=>{if(e===editor&&n.appearance_type==='model')host.textContent=t('无法加载 3D 预览','3D preview unavailable')});
  }
  function mountPicker(e,scroll){
    const host=$('#cn-picker');
    _waitForTHREE().then(()=>{
      if(e===editor&&host.isConnected){
        e.subview=AdminNpcVisuals.mountPicker(host,{shapeId:e.n.shape_id,lang:lang(),onChange:changeShape});
        if(scroll) $('.cn-pane').scrollTop=scroll;
      }
    }).catch(()=>{if(host.isConnected)host.textContent=t('模型加载失败，请刷新重试。','Reload to try loading the models again.')});
  }
  function resetFile(e){
    if(e.localUrl)URL.revokeObjectURL(e.localUrl);
    e.file=null;e.localUrl='';
  }
  async function chooseFile(file){
    const e=editor;
    if(!file||!e||e.saving||e.reading)return;
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>5*1024*1024){
      return report(t('请选择 5 MB 以内的 PNG、JPG 或 WebP 图片。','Choose a PNG, JPG or WebP up to 5 MB.'),true);
    }
    const url=URL.createObjectURL(file);
    e.reading=true;
    try{
      const img=new Image();
      img.src=url;
      await img.decode();
      if(e!==editor||e.n.appearance_type!=='image')return;
      if(img.naturalWidth*img.naturalHeight>25000000)return report(t('图片超过 2500 万像素，请减小尺寸。','Image exceeds 25 megapixels.'),true);
      resetFile(e);
      e.file=file;e.localUrl=url;
      markChanged();mountAppearance();
      if(e.tab==='look')switchTab('look');
    }catch{
      if(e===editor)report(t('图片无法读取，请更换文件。','Unable to read this image.'),true);
    }finally{
      e.reading=false;
      if(e.localUrl!==url)URL.revokeObjectURL(url);
    }
  }
  function imagePicker(n){
    const label=editor.file?.name||(n.image_url?t('当前形象已保存','Image saved'):t('选择或拖入一张图片','Choose or drop an image'));
    return `<div class="cn-image-picker" id="cn-image-picker">
      <input type="file" hidden accept="image/png,image/jpeg,image/webp" id="cn-file">
      ${pictureIcon}
      <strong>${esc(label)}</strong>
      <small>${t('PNG、JPG、WebP，最大 5 MB。推荐使用透明背景的全身图。','PNG, JPG or WebP up to 5 MB. A transparent cutout works best.')}</small>
      <div class="cn-line">${btn('file',editor.file||n.image_url?t('更换图片','Change image'):t('选择图片','Select image'),null,'cn-primary')}
      ${editor.file?btn('undo-image',t('撤销选择','Undo')):''}</div>
    </div><p class="cn-note">${t('图片用作主世界里的 NPC 外观，始终朝向镜头，保存时上传。','The image faces the camera in the world and uploads when you save.')}</p>`;
  }
  function changeShape(id){
    const {n,preview}=editor,old=starter(n.shape_id),fresh=starter(id);
    for(const code of languages){
      const entry=n.translations[code];
      for(const key of ['name','tag'])if(editor.generated[code][key]){
        entry[key]=fresh.translations[code][key];
        $(`[data-key="${key}"][lang="${code}"]`).value=entry[key];
      }
      syncIntroduction(n,code,editor.generated[code]);
    }
    if(n.avatar_emoji===old.avatar_emoji){
      n.avatar_emoji=fresh.avatar_emoji;
      const el=$('[data-key="avatar_emoji"]');if(el)el.value=n.avatar_emoji;
    }
    n.shape_id=id;editor.legacy=false;markChanged();preview?.setShape(id);summary();
  }
  function syncIntroduction(n,code,generated){
    const entry=n.translations[code];
    if(generated.greeting){
      entry.greeting=welcome(n.click_action,entry.name,code);
      const el=$(`[data-key="greeting"][lang="${code}"]`);if(el)el.value=entry.greeting;
    }
    if(generated.intro)generated.intro.answer=introduction(entry,code);
  }
  const languageNote=()=>`<p class="cn-note cn-language-note">${t('中英文可只填一种。留空的字段会显示另一种语言的内容。','You can fill in just one language. Blank fields use the other language.')}</p>`;
  function lookPane(n){
    const image=n.appearance_type==='image',pet=n.click_action==='pet_upload';
    return `${editor.copy?`<p class="cn-note">${t('已复制角色和问答，请重新选点并绑定密钥。','Copy created. Set a location and a new key.')}</p>`:''}
      ${editor.legacy&&!image?`<p class="cn-note">${t('旧角色尚未选择形象，暂用旅行向导预览。','This older record uses the travel guide for preview.')}</p>`:''}
      <div class="cn-line cn-appearance" role="group" aria-label="${t('形象来源','Appearance')}">
        <button type="button" data-act="model" aria-pressed="${!image}">${t('3D 模型','3D model')}</button>
        <button type="button" data-act="image" aria-pressed="${image}">${pictureIcon}${t('上传图片','Upload image')}</button>
      </div>
      ${image?imagePicker(n):'<div id="cn-picker"></div>'}
      ${languageNote()}
      ${bilingual(n,'name',t('角色名称','Name'),100)}
      ${bilingual(n,'tag',t('身份标签','Role'),100)}
      <div class="cn-grid">${select('click_action',t('互动方式','Interaction'),interactions(),n.click_action)}
      ${pet||image?'':field('avatar_emoji',t('对话头像符号','Chat avatar emoji'),n.avatar_emoji,'maxlength="10"')}</div>
      ${pet?bilingual(n,'greeting',t('靠近时问候语','Greeting'),1000,2):''}
      ${pet?bilingual(n,'farewell',t('告别语','Farewell'),1000):''}
      ${n.click_action==='chat'?'':`<p class="cn-note cn-pet-note">${interactionNote(n)}</p>`}
      ${bilingual(n,'description',t('管理备注','Admin notes'),2000,2)}
      ${n.world_name?field('world_name',t('原世界备注','Original world label'),n.world_name,'maxlength="100"'):''}`;
  }
  function faqCard(q,i){
    return `<div class="cn-faq" data-index="${i}">
      <div class="cn-line"><b>${t('问答','FAQ')} ${i+1}</b>${check('quick',t('公开为快捷问题','Public shortcut'),q.quick)}
        ${btn('remove',t('移除问答','Remove'),'trash','cn-end cn-danger',false)}</div>
      ${bilingual(q,'question',t('问题','Question'),500)}
      ${field('aliases',t('其他问法（中英文共用，逗号分隔）','Alternate phrasings in either language, separated by commas'),q.aliases.join(t('，',', ')))}
      ${bilingual(q,'answer',t('固定回答','Exact reply'),2000,2)}
    </div>`;
  }
  function dialoguePane(n){
    return `<div class="cn-line">${modeSelect(n)}${check('voice_enabled',t('允许玩家朗读回复','Allow read aloud'),n.voice_enabled)}</div>
      ${languageNote()}
      ${bilingual(n,'greeting',t('问候语','Greeting'),1000,2)}
      ${n.chat_mode==='ai'?`<p class="cn-note">${t('每次提问都调用本角色的模型。已填写的固定问答会保留。','Every question uses the configured model. Saved FAQs are retained.')}</p>`:
      `<div class="cn-line"><h3>${t('固定问答','Fixed answers')} <small>${n.faq.length} / 100</small></h3>
        ${btn('add',t('添加问答','Add question'),'plus','cn-end')}</div>
      <p class="cn-note">${t('问题或其他问法匹配时原文回答。勾选公开后，访客也能看到问题和答案。','Exact matches return the saved answer. Public shortcuts include the reply for guests.')}</p>
      ${n.faq.map(faqCard).join('')}`}
      ${bilingual(n,'fallback_reply',t('未匹配或模型不可用时回复','Fallback reply'),2000,2)}
      ${bilingual(n,'farewell',t('告别语','Farewell'),1000,2)}`;
  }
  function aiPane(n){
    const u=editor.usage;
    const usage=n.id?`<div class="cn-usage">
      <b>${t('主世界模型用量','Live model usage')}</b>
      <span>${t('请求','Calls')} ${Number(u?.calls||0)}</span><span>${t('失败','Failed')} ${Number(u?.failures||0)}</span>
      <span>${t('已上报','Reported')} Token ${Number(u?.metered)?Number(u.tokens).toLocaleString():'—'}</span>
      ${u?.failed_at?`<small>${t('最近失败','Last failure')} · ${esc(new Date(u.failed_at).toLocaleString())} · ${esc(u.last_failure)}</small>`:''}
    </div>`:'';
    return `<div class="cn-grid">${modeSelect(n)}${select('ai_provider',t('服务商','Provider'),
        {openai:'OpenAI',qwen:t('通义千问','Qwen'),doubao:t('豆包','Doubao'),custom:t('自定义兼容接口','Custom')},n.ai_provider)}</div>
      <p class="cn-note">${n.chat_mode==='fixed'?t('当前只用固定问答。选择“固定优先 + AI”或“仅 AI”启用模型。','Select FAQ then AI or AI only to enable the model.'):
        n.chat_mode==='hybrid'?t('固定问答没有匹配时，调用下方的模型。','Use the model below for unmatched questions.'):t('所有玩家提问都将发给下方模型。','All player questions go to this model.')}</p>
      ${field('ai_endpoint',t('接口地址 · 兼容 OpenAI Chat Completions','OpenAI-compatible HTTPS endpoint'),n.ai_endpoint,'maxlength="2048" type="url" placeholder="https://…/v1/chat/completions"')}
      ${field('ai_model',t('模型名称或接入点 ID','Model or deployment ID'),n.ai_model,'maxlength="200"')}
      <div class="cn-key-row">${field('aiKey',t('本角色的 API Key','API key for this NPC'),'','type="password" maxlength="4096" autocomplete="new-password" spellcheck="false"')}
        ${btn('probe',t('测试连接','Test API'),'play')}</div>
      <div class="cn-line cn-key-hint"><span id="cn-key-state"></span>${n.has_key?btn('clear',editor.clear?t('撤销清除','Undo'):t('清除密钥','Clear key'),null,'cn-end cn-danger'):''}</div>
      ${field('system_prompt',t('角色设定、知识与回答边界','Persona, knowledge and constraints'),n.system_prompt,'maxlength="8000"',4)}
      <p class="cn-note">${t('密钥由服务端加密保存。测试连接和 AI 试聊会向当前接口发送请求，可能产生费用。','Keys are encrypted on the server. API tests and AI previews can incur charges.')}</p>${usage}`;
  }
  function keyState(){
    const e=editor,k=$('[data-key="aiKey"]'),hint=$('#cn-key-state');
    if(!k)return;
    if(k.value!==e.aiKey)k.value=e.aiKey;
    k.disabled=e.clear;
    k.placeholder=e.n.has_key&&!e.clear?t('已配置，留空保留原密钥','Leave blank to keep the saved key'):t('输入当前 NPC 专用密钥','Enter a key for this NPC');
    const changed=e.n.has_key&&!e.clear&&!e.aiKey&&e.n.ai_endpoint!==e.initialKeyUrl;
    hint.textContent=e.clear?t('保存后清除密钥','Key will be cleared on save'):changed?t('地址已更换，请重新填写或清除密钥。','Endpoint changed. Replace or clear the key.'):
      e.aiKey?t('保存后绑定新密钥','New key pending'):e.n.has_key?t('已绑定，仅供本角色使用','Key saved for this NPC'):t('尚未绑定密钥','No key saved');
    hint.classList.toggle('cn-error',changed);
  }
  function mapPane(n){
    return `<div class="cn-line"><h3>${t('主世界坐标','World coordinates')}</h3><b id="cn-loc" class="cn-end">${pt(n)}</b></div>
      <div id="cn-map"></div>
      <div class="cn-grid">
        ${field('detect_range',t('感知范围（米）','Detect range (m)'),n.detect_range,'type="number" min="1" max="1000" required')}
        ${field('approach_range',t('迎接范围（米，0 关闭）','Approach range (m, 0 = off)'),n.approach_range,'type="number" min="0" max="1000" required')}
        ${select('greet_trigger',t('问候时机','Greet on'),{approach:t('靠近','Approach'),interact:t('互动','Interact'),both:t('靠近和互动','Both'),none:t('不问候','Never')},n.greet_trigger)}
        ${n.appearance_type==='image'?'':check('face_player',t('面向玩家','Face the player'),n.face_player)}</div>`;
  }
  function testPane(n){
    const quick=n.chat_mode==='ai'?[]:n.faq.filter(q=>q.quick&&localized(q,'question')&&localized(q,'answer'));
    return `<div class="cn-line"><h3>${modes()[n.chat_mode]}</h3>${btn('reset',t('重新对话','Reset chat'),'refresh','cn-end')}</div>
      ${n.click_action==='chat_pet'?`<p class="cn-note cn-pet-note">${t('玩家对话框会显示「新增宠物」按钮。','Players will also see an Add pet button.')}</p>`:''}
      <p class="cn-note">${t('使用当前表单试聊，无需发布。','Preview the current form before publishing.')} ${n.chat_mode==='fixed'?'':t('AI 回答会调用所填接口，可能产生费用。','AI requests may incur charges.')}</p>
      <div class="cn-chat" aria-live="polite"></div>
      <div class="cn-line cn-quick">${quick.map(q=>btn('ask-'+n.faq.indexOf(q),localized(q,'question',editor.locale))).join('')}</div>
      <form class="cn-line cn-compose"><input autocomplete="off" maxlength="500" aria-label="${t('试聊消息','Test message')}" placeholder="${t('输入问题，回车发送','Type a question')}">
        <button class="cn-btn cn-primary" type="submit">${t('发送','Send')}</button></form>`;
  }
  function drawChat(){
    const host=$('.cn-chat');
    if(!host)return;
    const {n,lines,testing}=editor;
    const greeting=n.greet_trigger!=='none'?localized(n,'greeting',editor.locale):'';
    host.innerHTML=(greeting?`<div class="cn-bubble">${esc(greeting)}</div>`:'')+lines.map((m,i)=>`<div class="cn-bubble ${m.self?'cn-user':''}">${esc(m.text)}${m.source?`<small>${sources()[m.source]} · ${Number(m.ms)||0} ms ${esc(m.reason)} ${n.voice_enabled&&window.speechSynthesis?btn('say-'+i,t('朗读','Read aloud'),'play','cn-link'):''}</small>`:''}</div>`).join('')+
      (testing?`<p>${t('等待回复…','Waiting for a reply…')}</p>`:'');
    host.scrollTop=host.scrollHeight;
    modal.querySelectorAll('.cn-compose button,.cn-quick button').forEach(b=>b.disabled=testing);
  }
  function stopVoice(){
    if(editor.speaking){window.speechSynthesis?.cancel();editor.speaking=null;}
  }
  function say(i){
    stopVoice();
    const e=editor,utterance=new SpeechSynthesisUtterance(e.lines[i].text);
    utterance.lang=/[\u3400-\u9fff]/.test(utterance.text)?zh:en;
    utterance.onstart=()=>{if(editor===e)e.preview?.talk()};
    utterance.onerror=()=>{if(editor===e&&e.speaking===utterance)report(t('此设备暂时无法朗读','Speech is unavailable'),true)};
    utterance.onend=()=>{if(e.speaking===utterance)e.speaking=null};
    e.speaking=utterance;window.speechSynthesis.speak(utterance);
  }
  function markChanged(){
    const e=editor;
    e.dirty=true;e.lines=[];e.session=uid();report();
  }
  function payload(status){
    const {n,aiKey,clear}=editor;
    const data={...withOriginals(n,identityFields),status,faq:n.faq.map(q=>withOriginals(q,faqFields))};
    delete data.has_key;
    if(clear)data.clear_key=true;
    else if(aiKey.trim())data.ai_key=aiKey.trim();
    return data;
  }
  async function send(message,questionId,probe=false){
    const e=editor;
    if(e.testing||e.saving||(!probe&&!message))return;
    e.testing=true;
    const session=e.session;
    if(probe)report(t('正在测试连接…','Testing API…'));
    else{
      report();e.lines.push({self:true,text:message});$('.cn-compose input').value='';drawChat();
    }
    try{
      const a=await request('/preview','POST',{npc:payload(e.n.status),locale:e.locale,message,question_id:questionId,session_id:session,test_connection:probe},e.controller.signal);
      if(e!==editor||e.session!==session)return;
      if(probe)report(`${t('连接成功','Connected')} · ${a.elapsed_ms} ms`);
      else{
        e.lines.push({text:a.reply,source:a.source,ms:a.elapsed_ms,reason:a.reason});
        e.preview?.talk();
      }
    }catch(err){
      if(e===editor&&e.session===session)report(err.message,true);
    }finally{
      e.testing=false;
      if(e===editor)drawChat();
    }
  }
  function validate(status){
    const {n,aiKey,clear}=editor,live=status==='published',chat=n.click_action!=='pet_upload';
    function warn(tab,msg,key){
      if(editor.tab!==tab)switchTab(tab);
      if(key)$(`[data-key="${key}"]`)?.focus();
      report(msg,true);
      return false;
    }
    if(!localized(n,'name'))return warn('look',t('请至少填写一个中文或英文名称','Enter a name in English or Chinese.'),'name');
    if(editor.reading)return warn('look',t('正在读取图片，请稍候。','Please wait for the image to load.'));
    if(live&&n.appearance_type==='image'&&!n.image_url&&!editor.file){
      return warn('look',t('请上传角色图片，或切换为 3D 模型。','Choose an image or switch to a 3D model.'));
    }
    if(chat&&live&&n.chat_mode!=='ai'){
      if(n.chat_mode==='fixed'&&!n.faq.length)return warn('dialogue',t('请添加至少一条固定问答。','Add at least one FAQ.'));
      const bad=n.faq.findIndex(q=>!localized(q,'question')||!localized(q,'answer'));
      if(bad!==-1)return warn('dialogue',t(`请补全第 ${bad+1} 条问答。`,`Complete FAQ ${bad+1}.`));
    }
    if(chat&&live&&n.chat_mode!=='fixed'){
      if(!n.ai_model.trim()||!n.ai_endpoint.trim()||(!aiKey.trim()&&(!n.has_key||clear))){
        return warn('ai',t('请补全本角色的接口地址、模型名称和 API Key。','Enter the endpoint, model and API key.'));
      }
    }
    if(live&&!n.position_set)return warn('map',t('请在地图上为这位 NPC 选择位置。','Choose a position on the map.'));
    if(n.detect_range<1||n.approach_range===''||n.approach_range>n.detect_range)return warn('map',t('请检查范围，迎接范围不能超过感知范围。','Check both ranges. Approach must be within detection range.'));
    return true;
  }
  function close(force=false){
    if(!editor||editor.saving)return;
    if(!force&&editor.dirty&&!confirm(t('放弃未保存的改动？','Discard unsaved changes?')))return;
    stopVoice();
    editor.controller.abort();
    resetFile(editor);
    editor.subview?.dispose();editor.preview?.dispose();
    editor.aiKey='';editor=null;
    modal.close();modal.replaceChildren();
  }
  async function save(status){
    const e=editor;
    if(e.saving||!validate(status))return;
    const {id}=e.n;
    e.saving=true;modal.setAttribute('aria-busy','true');$('.cn-body').inert=true;
    report(t('正在保存…','Saving…'));
    try{
      if(e.n.appearance_type==='image'&&e.file){
        const body=new FormData();
        body.append('image',e.file);
        report(t('正在上传角色图片…','Uploading NPC image…'));
        const data=await request('/image','POST',body,e.controller.signal);
        if(!data.image_url)throw Error(t('角色图片上传失败，请重试。','Image upload failed. Please retry.'));
        e.n.image_url=data.image_url;
        resetFile(e);
        mountAppearance();
        if(e.tab==='look')switchTab('look');
        report(t('正在保存…','Saving…'));
      }
      await request(id?'/'+encodeURIComponent(id):'',id?'PUT':'POST',payload(status));
      e.saving=false;close(true);
      showToast(status==='published'?t('已更新主世界中的 NPC','NPC published'):t('已保存','Saved'));
      await load();
    }catch(err){report(err.message,true)}
    finally{
      e.saving=false;modal.removeAttribute('aria-busy');
      if(e===editor)$('.cn-body').inert=false;
    }
  }
  modal.addEventListener('cancel',event=>{event.preventDefault();close()});
  modal.addEventListener('change',event=>{
    if(event.target.id!=='cn-file')return;
    const file=event.target.files[0];
    event.target.value='';
    chooseFile(file);
  });
  for(const type of ['dragover','drop'])modal.addEventListener(type,event=>{
    if(!event.target.closest('#cn-image-picker'))return;
    event.preventDefault();
    if(type==='drop')chooseFile(event.dataTransfer?.files?.[0]);
  });
  modal.addEventListener('input',event=>{
    const el=event.target,k=el.dataset.key,e=editor;
    if(!k||!e)return;
    const {n}=e,index=el.closest('[data-index]')?.dataset.index;
    const v=el.type==='checkbox'?el.checked:el.type==='number'&&el.value!==''?Number(el.value):el.value;
    markChanged();
    if(languages.includes(el.lang)){
      const entry=(index==null?n:n.faq[index]).translations[el.lang];
      const generated=e.generated[el.lang];
      entry[k]=v;
      if(k==='name'||k==='tag'||k==='greeting')generated[k]=false;
      if(k==='answer'&&entry===generated.intro)generated.intro=null;
      if(k==='name'||k==='tag')syncIntroduction(n,el.lang,generated);
    }
    else if(index!=null)n.faq[index][k]=k==='aliases'?v.split(/[,，、\n]/).map(s=>s.trim()).filter(Boolean):v;
    else if(k==='aiKey')e.aiKey=v;
    else if(k==='click_action'){
      n.click_action=v;
      for(const code of languages)syncIntroduction(n,code,e.generated[code]);
    }
    else n[k]=v;
    if(k==='ai_provider'){
      n.ai_endpoint=preset[v];e.aiKey='';
      $('[data-key="ai_endpoint"]').value=n.ai_endpoint;
    }
    if(k==='ai_endpoint'&&e.aiKey)e.aiKey='';
    if(['ai_provider','aiKey','ai_endpoint'].includes(k))keyState();
    if(k==='click_action'||k==='chat_mode'){
      switchTab(e.tab,$('.cn-pane').scrollTop);
    }
    else summary();
  });
  modal.addEventListener('submit',event=>{
    event.preventDefault();
    if(event.target.matches('.cn-compose'))send($('.cn-compose input').value.trim());
  });
  modal.addEventListener('click',event=>{
    const b=event.target.closest('button'),e=editor;
    if(!b||!e||e.saving)return;
    const a=b.dataset.act;
    if(b.dataset.tab)return switchTab(b.dataset.tab);
    if(b.dataset.locale){
      if(e.locale===b.dataset.locale)return;
      e.locale=b.dataset.locale;
      for(const button of modal.querySelectorAll('[data-locale]'))button.setAttribute('aria-pressed',button===b);
      summary();
      if(e.tab==='test'){
        const input=$('.cn-compose input');
        const draft=input.value;
        switchTab('test');
        $('.cn-compose input').value=draft;
      }
      return;
    }
    if(!a)return;
    if(a==='close'||a==='cancel')return close();
    if(a==='save'||a==='publish')return save(a==='publish'?'published':e.n.status);
    if(a==='image'||a==='model'){
      if(a===e.n.appearance_type)return;
      e.n.appearance_type=a;
      markChanged();mountAppearance();switchTab('look');return;
    }
    if(a==='file')return $('#cn-file').click();
    if(a==='undo-image'){resetFile(e);markChanged();mountAppearance();switchTab('look');return}
    if(a==='clear'){markChanged();e.clear=!e.clear;e.aiKey='';switchTab('ai');return}
    if(a==='probe')return send('',null,true);
    if(a==='reset'){
      if(e.testing)return;
      e.session=uid();e.lines=[];report();stopVoice();drawChat();e.preview?.greet();return;
    }
    if(a.startsWith('ask-')){
      const q=e.n.faq[Number(a.slice(4))];
      return send(localized(q,'question',e.locale),q.id);
    }
    if(a.startsWith('say-'))return say(Number(a.slice(4)));
    if(a==='add'||a==='remove'){
      const faq=e.n.faq;
      if(a==='add'&&faq.length>=100)return report(t('最多添加 100 条问答','Limit of 100 FAQs'),true);
      const scroll=$('.cn-pane').scrollTop;
      if(a==='add')faq.push({id:uid(),translations:editableText({},faqFields),aliases:[],quick:false});
      else faq.splice(Number(b.closest('[data-index]').dataset.index),1);
      markChanged();switchTab('dialogue');
      if(a==='add'){
        const el=$(`[data-index="${faq.length-1}"]`);
        el.scrollIntoView({block:'nearest'});el.querySelector('[data-key="question"]').focus();
      }else $('.cn-pane').scrollTop=scroll;
    }
  });
  window.loadCustomNPCList=load;
  window.addEventListener('genesis:locale',()=>{
    if(list.querySelector('.cn-heading'))renderList();
    const e=editor;
    if(!e||e.saving)return;
    const scroll=$('.cn-pane').scrollTop,draft=$('.cn-compose input')?.value;
    e.locale=locale();
    renderEditor();
    mountAppearance();
    switchTab(e.tab,scroll);
    if(draft)$('.cn-compose input').value=draft;
  });
  async function deepLink(){
    const link=/^#custom-npc(?:\/([\w-]+)\/map)?$/.exec(location.hash);
    if(!link||!localStorage.getItem('adminToken')||modal.open)return;
    showPage('world');
    const button=document.querySelector('[data-i18n="adminWorld.subtabCustomNPC"]');
    button?.click();
    if(button)button.parentNode.scrollLeft=button.offsetLeft-button.parentNode.offsetLeft-button.parentNode.clientWidth/2+button.offsetWidth/2;
    if(link[1])try{await open(link[1],'map')}catch(err){showToast(err.message,'error')}
  }
  window.addEventListener('load',deepLink);
  window.addEventListener('hashchange',deepLink);
})();

