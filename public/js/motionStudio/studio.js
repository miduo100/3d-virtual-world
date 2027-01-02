(() => {
  'use strict';
  const {$,tr,node,icon,setIcon,button,labels,toast,showTask,confirmAction,createTemplate}=MotionUI;
  const {request,activity,brief,start}=MotionTasks;
  // Link the legacy preset names to the seventeen template fields used by the world.
  const aliases={attack_normal:'attack1',attack_chop:'attack_slash',combo_2:'attack2',
    combo_3:'attack3',draw_weapon:'draw_sword',sheath_weapon:'sheath',hurt:'hit'};
  const motions=new Map(MOTION_PRESETS.filter(p=>p.key!=='combo_4').map(p=>[aliases[p.key]||p.key,p]));
  const available=new Set(),unsent=new Map();
  let templates=[],selected,key='walk',state,versionId=null,comparisonId=null;
  let editor,player,loadedModel,clipReady=false,playing=false,loop=true,epoch=0,previewId=0;
  let activeRead,poll,failures=0,refreshing=false,chosenPreset=-1;
  let resumeKey=null;
  const needsIdle=()=>!!state?.modelUrl&&key!=='idle'&&(!state.idleUrl||!!state.idleFailed);
  const idleChanged=(a,b)=>a?.idleUrl!==b.idleUrl||a?.idleVersionId!==b.idleVersionId;
  const current=()=>motions.get(key);
  const version=()=>state?.versions.find(v=>v.id===versionId);
  const slot=()=>selected?.id+'/'+key;
  const en=()=>window.i18n.getCurrentLocale()==='en-US';
  const originalLabel=()=>tr('原始动作','Original');
  const displayedName=()=>version()?.name||(state&&!state.sourceUrl?tr('未配置','Unassigned'):originalLabel());
  const number=v=>'V'+(state.versions.length-state.versions.indexOf(v));
  function message(text,error=false) {
    $('float-message').textContent=text;
    $('float-message').hidden=!text;
    $('float-message').classList.toggle('error',error);
  }
  function onTime(time,duration,running) {
    const progress=duration?time/duration:0;
    $('timeline').value=progress;
    $('timeline').style.setProperty('--played',progress*100+'%');
    $('clock').textContent=time.toFixed(2)+' / '+duration.toFixed(2)+' s';
    if(playing!==running){
      playing=running;
      $('play').dataset.icon=running?'pause':'play';
      setIcon($('play'),$('play').dataset.icon);
      $('play').dataset.tip=running?'暂停|Pause':'播放|Play';
      $('play').title=running?tr('暂停','Pause'):tr('播放','Play');
      $('play').setAttribute('aria-label',$('play').title);
    }
  }
  function renderIdleGuide(){
    const blocked=needsIdle(),idle=key==='idle'&&state?.modelUrl;
    const first=idle&&(!state.idleUrl||state.idleFailed);
    const guide=$('idle-guide'),action=$('idle-action');
    guide.parentElement.classList.toggle('needs-idle',blocked);
    $('idle-instructions').hidden=!first;
    $('motion-instructions').hidden=!!first;
    const ref=$('idle-reference');
    ref.hidden=!state?.idleName||!!idle||blocked;
    if(!ref.hidden)ref.textContent=tr('起始待机 · ','Starting idle · ')+state.idleName;
    guide.hidden=true;action.hidden=true;
    if(!state||!state.modelUrl)return;
    function show(title,detail,cta,fn){
      guide.hidden=false;
      $('idle-heading').textContent=title;
      $('idle-description').textContent=detail;
      if(cta){action.hidden=false;action.textContent=cta;action.onclick=fn;}
    }
    if(blocked){
      const draft=state.idleDraftId;
      show(draft?tr('先确认待机草稿','Review the idle draft first'):tr('先制作待机','Create idle first'),
        (draft?tr('待机草稿还未采用。','The idle draft is still pending. '):
          state.idleFailed?tr('待机文件无法播放，请检查或重新制作。','The idle clip cannot be played. Check or recreate it. '):
          tr('这个角色还没有待机动作。','This character has no idle motion. '))+
        tr('采用待机后，就可以从自然站姿开始制作「'+current().displayName+'」。','Use an idle to start '+current().displayName+' from a natural stance.'),
        draft?tr('查看待机草稿','Review idle draft'):tr('去制作待机','Create idle'),()=>{
          $('search').value='';
          selectMotion('idle');
        });
    }else if(first&&state.idleDraftId){
      const viewing=version()?.modelUrl===state.modelUrl;
      show(tr('待机草稿待确认','Review idle draft'),tr('检查站姿和循环，满意后在版本记录点「采用此版」。','Inspect the stance and loop, then choose Use version in Versions.'),
        viewing?null:tr('预览待机草稿','Preview idle draft'),()=>chooseVersion(state.idleDraftId));
    }else if(first&&state.task?.status==='pending'){
      show(tr('等待待机草稿','Waiting for idle'),tr('把任务发给已连接的 AI。草稿会显示在版本记录里，预览后再采用。','Send the task to your connected AI. Review the returned draft in Versions before using it.'));
    }else if(idle&&!first&&state.idleVersionId){
      show(tr('已采用待机','Idle selected'),state.idleName+tr(' · 新动作会从这版的第 1 帧开始。',' · New motions start from its first frame.'),
        resumeKey?tr('继续制作「'+motions.get(resumeKey).displayName+'」','Continue '+motions.get(resumeKey).displayName):null,
        ()=>selectMotion(resumeKey));
    }
  }
  function idleFailed(){
    state.idleFailed=true;
    renderIdleGuide();promptChanged(false);
  }
  function ready(ok) {
    clipReady=ok;
    for(const id of ['play','restart','timeline','loop','download'])$(id).disabled=!ok;
    $('adopt').disabled=(!ok&&versionId!=null)||!state||selectionConfirmed();
  }
  function selectionConfirmed() {
    return state?.adoptedVersionId===versionId&&!(state.task?.status==='ready'&&!state.task.reviewedAt);
  }
  function bindPlayer() {
    player=MotionPlayer.create($('stage'),{onTime,en:en(),onError:msg=>{message(msg,true);ready(false);}});
    $('play').onclick=()=>playing?player.pause():player.play();
    $('timeline').oninput=e=>player.seek(Number(e.target.value)*Number(e.target.dataset.duration));
    $('restart').onclick=()=>{player.seek(0);player.play();};
    $('loop').onclick=()=>{$('loop').setAttribute('aria-pressed',String(loop=!loop));player.setLoop(loop);};
    $('home').onclick=()=>player.resetCamera();
    $('full').onclick=()=>{
      const large=$('preview').classList.toggle('large');
      $('full').setAttribute('aria-pressed',String(large));
      $('full').title=large?tr('退出放大','Exit expanded view'):tr('放大预览','Expand preview');
    };
    window.addEventListener('keydown',e=>{if(e.key==='Escape')$('preview').classList.remove('large');});
    $('download').onclick=async()=>{
      try{
        const filename=[selected.name,current().displayName,version()?number(version()):'original'].join('-');
        const blob=await player.exportClip();
        const link=node('a');link.href=URL.createObjectURL(blob);
        link.download=filename.replace(/[<>:"/\\|?*]/g,'_')+'.glb';
        document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      }catch(e){toast(e.message,true);}
    };
    window.addEventListener('pagehide',e=>{if(!e.persisted)player.dispose();});
  }
  async function preview() {
    if(editor?.active())return;
    editor?.enabled(false,false);
    const id=++previewId;
    const v=version(),model=state?.modelUrl,source=v?(v.assetUrl||v.sourceUrl):state?.sourceUrl;
    ready(false);$('clip-info').textContent='';player.pause();onTime(0,0,false);
    $('stage').style.visibility='hidden';
    message(tr('正在加载预览…','Loading preview…'));
    try{
      if(!model)throw Error(tr('当前角色没有 GLB 模型。请选择其他模板。','No GLB model. Select a different character.'));
      if(v&&v.modelUrl!==model)throw Error(tr('此版本属于旧模型，请切回原版。','Model changed. Return to the original.'));
      if(loadedModel!==model){
        loadedModel=null;
        const info=await player.loadModel(model);
        if(id!==previewId)return;
        loadedModel=model;
        $('rig').textContent=window.SUPPORTED_PLATFORMS?.find(p=>p.id===info.platform)?.name||info.platform;
        $('bone-count').textContent=info.bones+tr(' 根骨骼',' bones');
      }
      if(!source){
        if(key!=='idle'&&state.idleUrl){
          // A reference never becomes the original clip, export or editing base.
          await player.loadClip(state.idleUrl,'idle',state.idleParams||{});
          if(id!==previewId)return;
          player.pause();player.seek(0);onTime(0,0,false);
          message('');
        }else{
          await player.loadClip(null,key).catch(()=>{});
          if(id!==previewId)return;
          message(key==='idle'&&state.idleVersionId?tr('模板尚未配置待机，工作室已采用的版本仍可使用。','No template idle. Your selected studio idle is still available.'):
            key==='idle'?tr('先把模型的初始姿势调整成自然站姿。','Adjust the model’s rest pose into a natural stance.'):
            tr('这个角色需要先制作待机。','Create an idle motion first.'));
        }
        $('stage').style.visibility='visible';
        return;
      }
      const info=await player.loadClip(source,key,v?.params||{});
      if(id!==previewId)return;
      $('stage').style.visibility='visible';
      $('timeline').dataset.duration=info.duration;
      $('clip-info').textContent=info.tracks+tr(' 条轨道',' tracks');
      message('');ready(true);
    }catch(e){
      if(e.name!=='AbortError'&&id===previewId){
        if(loadedModel===model&&model&&state.idleUrl&&
            (!source&&key!=='idle'||key==='idle'&&versionId===state.idleVersionId)){
          idleFailed();
          $('stage').style.visibility='visible';
          $('clip-badge').textContent=tr('模型初始姿势','Rest pose');
        }
        message(e.message,true);
      }
    }finally{
      if(id===previewId)editor?.enabled(!!model&&loadedModel===model,clipReady);
    }
  }
  function renderActions() {
    $('count').textContent=available.size+' / '+motions.size;
    const q=$('search').value.toLowerCase().trim();
    const nav=$('actions'),prev=nav.scrollTop,x=nav.scrollLeft;
    nav.replaceChildren();
    let group=null;
    for(const [k,p] of motions){
      const cat=MOTION_CATEGORIES[p.category];
      if(q&&!(p.displayName+' '+cat.title+' '+k).toLowerCase().includes(q))continue;
      if(group!==p.category){nav.append(node('div',cat.title,'group'));group=p.category;}
      const b=button(null,()=>{if(k!==key)selectMotion(k);},'action');
      b.dataset.key=k;
      b.setAttribute('aria-pressed',String(k===key));
      const idle=k==='idle'&&state?.idleVersionId;
      b.title=p.displayName+' · '+(idle?state.idleName:available.has(k)?tr('有原动作','Available'):tr('未配置','Missing'));
      const name=p.category==='combo'?'combo':p.category==='weapon_state'?'shield':k;
      b.append(icon(name),node('span',p.displayName),node('span',null,'stretch'));
      if(idle)b.append(node('span',tr('已采用','In use'),'pill'));
      else b.append(node('span',null,available.has(k)?'dot':'dot off'));
      nav.append(b);
    }
    if(!nav.children.length)nav.append(node('p',tr('没有匹配的动作','No matches'),'empty'));
    nav.scrollTop=prev;
    nav.scrollLeft=x;
    const active=nav.querySelector('[aria-pressed=true]');
    if(active&&nav.scrollHeight>nav.clientHeight){
      const box=active.getBoundingClientRect(),frame=nav.getBoundingClientRect();
      if(box.top<frame.top||box.bottom>frame.bottom)nav.scrollTop+=box.top-frame.top-(nav.clientHeight-box.height)/2;
    }
    if(active&&nav.scrollWidth>nav.clientWidth){
      const box=active.getBoundingClientRect(),frame=nav.getBoundingClientRect();
      if(box.right>frame.right||box.left<frame.left)nav.scrollLeft+=box.left-frame.left-12;
    }
  }
  function promptChanged(remember=true) {
    $('length').textContent=$('prompt').value.length+' / 1000';
    if(remember&&selected)unsent.set(slot(),{value:$('prompt').value,index:chosenPreset});
    $('copy').disabled=!state?.modelUrl||needsIdle()||!$('prompt').value.trim();
    for(const [i,b] of Array.from($('presets').children).entries())b.setAttribute('aria-pressed',String(chosenPreset===i));
  }
  function chooseStyle(i) {
    chosenPreset=i;
    const p=current();
    $('prompt').value=p.templates[i]?.prompt||p.defaultPrompt;
    promptChanged();
  }
  function renderPresets() {
    $('presets').replaceChildren(...current().templates.map((item,i)=>button(item.name,()=>chooseStyle(i),'chip')));
    promptChanged(false);
  }
  function changes(v) {
    if(!v)return tr('角色模板中的原动作','Original template clip');
    const p=v.params;
    const items=[];
    if(v.composition)items.push(tr('关键帧合成','Composed from poses'));
    else if(v.uploaded)items.push(tr('本地上传 GLB','Uploaded GLB'));
    if(p.speed!==1)items.push(tr('速度 ','Speed ')+p.speed+'×');
    if(p.armSwing!==1)items.push(tr('摆臂 ','Arm swing ')+Math.round(p.armSwing*100)+'%');
    if(p.lean)items.push(tr('前倾 ','Lean ')+p.lean+'°');
    if(p.headTilt)items.push(tr('低头 ','Head tilt ')+p.headTilt+'°');
    return items.join(' · ')||tr('原始参数','Original settings');
  }
  function versionRow(v) {
    const id=v?.id||null;
    const b=button(null,()=>chooseVersion(id),'version');
    b.setAttribute('aria-pressed',String(versionId===id));
    const name=v?.name||originalLabel();
    b.append(node('i',v?number(v):'V0'),node('strong',name),node('span',null,'stretch'));
    b.title=[name,changes(v),v?.note,v?.prompt].filter(Boolean).join('\n');
    if(v)b.append(node('small',new Date(v.createdAt).toLocaleString(en()?'en-US':'zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})));
    if(id===state.adoptedVersionId)b.append(node('span',tr('当前采用','Selected'),'pill'));
    return b;
  }
  function renderHistory() {
    renderIdleGuide();
    $('clip-badge').textContent=version()?number(version())+' · '+version().name:originalLabel();
    if(state&&!version()&&!state.sourceUrl){
      $('clip-badge').textContent=key!=='idle'&&!needsIdle()?tr('待机参考','Idle reference'):tr('模型初始姿势','Rest pose');
    }
    $('base').textContent=current().displayName+' · '+displayedName();
    $('base').title=$('base').textContent;
    $('version-count').textContent=state?.versions.length?'+'+state.versions.length:'';
    $('original').disabled=!state?.sourceUrl&&!state?.versions.length;
    $('original').textContent=state&&!state.sourceUrl&&state.versions.length?tr('未配置','Unassigned'):tr('原版','Original');
    $('candidate').disabled=!state?.versions.length;
    $('original').setAttribute('aria-pressed',String(!versionId));
    $('candidate').setAttribute('aria-pressed',String(!!versionId));
    const host=$('versions');
    const prev=host.scrollTop;
    host.replaceChildren();
    if(state){
      for(const v of state.versions)host.append(versionRow(v));
      if(state.sourceUrl)host.append(versionRow(null));
      if(!host.children.length)host.append(node('p',tr('提交后，可在这里查看各版动作。','Versions will appear here after submission.'),'empty'));
    }
    host.scrollTop=prev;
    showCurrentRow();
    const note=$('version-note');
    const v=version();
    note.textContent=v?[changes(v),v.note].filter(Boolean).join(' · '):tr('采用或恢复只在工作室内生效','Selections only affect this workspace');
    note.title=note.textContent;
    $('adopt').hidden=!state?.versions.length;
    $('adopt').querySelector('span').textContent=selectionConfirmed()?
      tr('已采用','Selected'):versionId?tr('采用此版','Use version'):state?.sourceUrl?tr('恢复原版','Restore original'):tr('取消采用','Clear selection');
    ready(clipReady);
  }
  function showCurrentRow() {
    const host=$('versions'),chosen=host.querySelector('[aria-pressed=true]');
    if(!chosen)return;
    const row=chosen.getBoundingClientRect(),bounds=host.getBoundingClientRect();
    if(row.top<bounds.top)host.scrollTop+=Math.floor(row.top-bounds.top);
    else if(row.bottom>bounds.bottom)host.scrollTop+=Math.ceil(row.bottom-bounds.bottom);
  }
  new ResizeObserver(showCurrentRow).observe($('versions'));
  function chooseVersion(id) {
    versionId=id;
    if(id)comparisonId=id;
    renderHistory();preview();
  }
  function acceptState(updated,initial=false) {
    const prev=state;state=updated;
    if(initial)editor.checkDraft();
    available.clear();
    for(const k of state.availableKeys)available.add(k);
    const newIdle=idleChanged(prev,state);
    if(initial||newIdle||state.sourceUrl!==prev?.sourceUrl)renderActions();
    const newest=state.versions[0];
    const arrived=!initial&&newest&&newest.id!==prev?.versions[0]?.id;
    const adopted=!initial&&prev?.adoptedVersionId!==state.adoptedVersionId;
    if(initial||arrived||adopted){
      comparisonId=newest?.id||null;
      versionId=arrived?newest.id:adopted?state.adoptedVersionId:
        (state.task?.status==='ready'&&!state.task.reviewedAt&&newest?.taskId===state.task.id?newest.id:state.adoptedVersionId);
      if(version()?.modelUrl!==state.modelUrl)versionId=null;
      if(initial&&key==='idle'&&!state.idleUrl&&resumeKey&&state.idleDraftId)versionId=state.idleDraftId;
      if(arrived)toast(tr('收到新动作，可切换原版对比。','New motion received. Compare with the original.'));
      $('versions').scrollTop=0;
    }
    if(initial&&!unsent.has(slot())&&state.task&&!state.task.poses){
      $('prompt').value=state.task.prompt;
      chosenPreset=current().templates.findIndex(t=>(t.prompt||current().defaultPrompt)===state.task.prompt);
    }
    promptChanged(false);renderHistory();activity(state);
    if(editor.active()){editor.localize();return;}
    if(initial||arrived||adopted||newIdle||prev?.modelUrl!==state.modelUrl||prev?.sourceUrl!==state.sourceUrl)preview();
    else editor.localize();
  }
  function later(ms=4500) {
    clearTimeout(poll);
    if(!document.hidden&&selected)poll=setTimeout(()=>refresh(),ms);
  }
  async function refresh(manual=false) {
    if(refreshing||!selected)return;
    const id=epoch;refreshing=true;
    const controller=activeRead=new AbortController();
    const timer=setTimeout(()=>controller.abort(),15000);
    try{
      const data=await request('/state?'+new URLSearchParams({templateId:selected.id,key}),null,controller.signal);
      if(epoch!==id||state&&data.revision<state.revision)return;
      const initial=!state;
      if(initial||idleChanged(state,data)||state.idleDraftId!==data.idleDraftId||state.idleFailed&&manual||
        data.revision!==state.revision||data.task?.readAt!==state.task?.readAt||
        data.sourceUrl!==state.sourceUrl||data.modelUrl!==state.modelUrl||failures)acceptState(data,initial);
      if(manual){if(!clipReady&&!initial)preview();toast(tr('已刷新任务','Task refreshed'));}
      failures=0;
    }catch(e){
      if(epoch!==id)return;
      failures++;activity(state,e.name==='AbortError'?tr('请求超时，正在重试。','Request timed out. Retrying.'):e.message);
      if(e.code==='AUTH_REQUIRED'){
        $('activity').querySelector('.error').append(' ',MotionUI.adminLink());
        $('copy').disabled=true;
      }
      if(!state)message(tr('无法读取动作，请刷新任务。','Cannot load motion. Refresh the task.'),true);
    }finally{
      clearTimeout(timer);
      if(epoch===id){refreshing=false;later(failures?15000:state?.task?4000:16000);}
    }
  }
  function selectMotion(k) {
    if(k==='idle'&&state?.templateId===selected.id&&needsIdle()){
      resumeKey=key;
      $('pose-mode').click();
    }else resumeKey=null;
    editor.slotChanged();
    ++epoch;++previewId;activeRead?.abort();clearTimeout(poll);refreshing=false;
    state=null;key=k;versionId=comparisonId=null;failures=0;
    player.pause();onTime(0,0,false);ready(false);
    $('stage').style.visibility='hidden';
    $('clip-info').textContent='';
    message(tr('正在读取动作…','Loading motion…'));
    $('motion-name').textContent=current().displayName;
    const draft=unsent.get(slot());
    $('prompt').value=draft?.value??current().defaultPrompt;
    chosenPreset=draft?.index??0;
    renderPresets();renderActions();renderHistory();activity(null);
    try{localStorage.setItem('genesis.motion.selection',JSON.stringify([selected.id,key]));}catch{}
    refresh();
  }
  function chooseRole(id,preferred) {
    selected=templates.find(t=>t.id===id);
    $('roles').value=selected.id;
    $('rig').textContent=selected.glb_url?'GLB':tr('缺少模型','No model');
    $('bone-count').textContent='';
    $('search').value='';
    available.clear();
    for(const k of motions.keys())if(selected['anim_'+k+'_url']||selected.anim_set?.[k])available.add(k);
    if(!available.has('idle'))$('pose-mode').click();
    selectMotion(motions.has(preferred)?preferred:!available.has('idle')?'idle':available.has('walk')?'walk':'idle');
  }
  function renderTemplateOptions() {
    const picker=$('roles'), id=picker.value;
    picker.replaceChildren(...templates.map(t=>new Option(window.i18n.content('character',t.name),t.id)));
    if(id)picker.value=id;
  }
  async function loadTemplates(newId) {
    try{
      const response=await fetch('/api/character-templates',{cache:'no-store'});
      const data=await response.json();
      if(!response.ok||!data.templates)throw Error(data.error||'HTTP '+response.status);
      templates=data.templates;
      renderTemplateOptions();
      if(!templates.length){message(tr('请先用左上角的 + 新建角色模板。','Use + to create your first character.'));return;}
      let saved=[];
      try{saved=JSON.parse(localStorage.getItem('genesis.motion.selection')||'[]')||[];}catch{}
      const params=new URLSearchParams(location.search);
      const id=newId||params.get('templateId')||saved[0];
      const match=templates.find(t=>t.id===id);
      // Start on a rigged walking example when there is no previous selection.
      const first=match||templates.find(t=>t.glb_url&&t.anim_walk_url&&t.anim_attack_stab_url&&t.character_role==='player')
        ||templates.find(t=>t.glb_url&&t.anim_walk_url)||templates.find(t=>t.glb_url)||templates[0];
      chooseRole(first.id,match&&!newId?(params.get('key')||(saved[0]===first.id?saved[1]:null)):null);
    }catch(e){message(e.message,true);}
  }
  function useVersion() {
    const snapshot=state,id=versionId;
    const action=$('adopt').querySelector('span').textContent;
    const clearIdle=!id&&key==='idle'&&!snapshot.sourceUrl;
    confirmAction(action+' · '+(clearIdle?current().displayName:displayedName()),
      clearIdle?tr('取消后，需要重新采用待机才能制作其他动作。已保存的版本和关键帧会保留。','Select an idle again before creating other motions. Your saved versions and poses will be kept.'):
      tr('只更新工作室的选择，保留历史记录。角色模板与主世界不会改变。','This changes the studio selection only. All versions, the template and your live world are preserved.'),
      action,async()=>{
        try{
          const updated=await request('/tasks/'+snapshot.task.id+'/adopt',{versionId:id,expectedRevision:snapshot.revision});
          if(state?.templateId===updated.templateId&&state.key===updated.key&&state.revision<=updated.revision)acceptState(updated);
          toast(tr('工作室选择已保存','Studio selection saved'));
        }catch(e){toast(e.message,true);refresh();}
      });
  }
  $('adopt').onclick=useVersion;
  $('original').onclick=()=>chooseVersion(null);
  $('candidate').onclick=()=>chooseVersion(comparisonId||state.versions[0]?.id);
  $('roles').onchange=e=>chooseRole(e.target.value);
  $('search').oninput=renderActions;
  $('create').onclick=()=>createTemplate(loadTemplates);
  $('prompt').oninput=()=>{chosenPreset=-1;promptChanged();};
  $('reset').onclick=()=>chooseStyle(0);
  $('refresh').onclick=()=>{MotionUI.checkConnection();if(selected)refresh(true);else loadTemplates();};
  $('copy').onclick=()=>{
    if(!state||needsIdle())return;
    const id=epoch;
    start(state,current().displayName,versionId,data=>{
      if(epoch===id&&state&&data.revision>=state.revision){acceptState(data);later(2500);}
    });
  };
  $('task-open').onclick=()=>{if(state?.task)showTask(brief(state,current().displayName));};
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)clearTimeout(poll);else {MotionUI.checkConnection();refresh();}
  });
  $('factory-language').onchange=async e=>{
    const select=e.target;select.disabled=true;
    try{await window.i18n.setLocaleLocal(select.value);}
    finally{select.disabled=false;select.value=window.i18n.getCurrentLocale();}
  };
  function localize() {
    labels();
    if(templates.length)renderTemplateOptions();
    if($('bone-count').textContent)$('bone-count').textContent=parseInt($('bone-count').textContent,10)+tr(' 根骨骼',' bones');
    if($('clip-info').textContent)$('clip-info').textContent=parseInt($('clip-info').textContent,10)+tr(' 条轨道',' tracks');
    $('motion-name').textContent=current().displayName;
    renderActions();renderPresets();renderHistory();activity(state);editor.localize();
  }
  window.addEventListener('genesis:locale',localize);
  labels();bindPlayer();
  function restoreView(){
    labels();
    renderHistory();
    preview();
  }
  editor=PoseEditor.create({player,getState:()=>state,label:()=>current().displayName,restoreView,needsIdle,idleFailed,
    submit(result){
      if(state?.templateId===result.templateId&&state?.key===result.key&&state.revision<=result.revision){
        acceptState(result);later(2500);
      }
      restoreView();
      $('activity').scrollIntoView({block:'nearest'});
    }});
  ready(false);localize();MotionUI.checkConnection();loadTemplates();
})();
