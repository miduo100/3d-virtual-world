// These names are also used by the animation repair and bone mapping tools.
let _currentTmplId=null, _tmplAnimData={}, _currentBoneMapping={};

window.RoleEditor=(()=>{
  const {$,tr,api,headers,request,select,obj}=RoleUI;
  const modal=$('templateModal'),dirty=new Set();
  const standard=['info','anims','sounds'];
  let tab='info',creating=false,busy=false,session,loadSeq=0,photoURL=null,modelFile=null;
  let modelStatus='empty';
  let loadingWeapons=false,weaponReady=false,weaponSeq=0,initialFocus,manualPlatform=false;
  const active=()=>modal.classList.contains('active');
  const fieldIds={name:'tmpl-name',description:'tmpl-desc',access_level:'tmpl-access-level',
    character_role:'tmpl-character-role',sort_order:'tmpl-sort-order',is_default:'tmpl-is-default',is_active:'rc-active'};
  function mark(key,changed=true){
    if(!active())return;
    if(changed)dirty.add(key);else dirty.delete(key);
    refresh();
  }
  function refresh(){
    if(!active())return;
    const info=!creating && _tmplAnimData;
    $('tmplModalTitle').textContent=info?PlayerText.content('character',info.name):tr('新建角色模板','New character template');
    $('rc-meta').textContent=info?[info.is_active?tr('已启用','Enabled'):tr('已停用','Disabled'), info.is_default?tr('默认模板','Default'):''].filter(Boolean).join(' · '):'';
    $('rc-info-title').textContent=creating?tr('基本信息','Basic info'):RoleView.name('info');
    $('rc-file-label').textContent=modelFile?tr('重新选择模型','Choose another file'):tr('上传 GLB 模型','Upload GLB model');
    const save=$('role-save'),undo=$('rc-undo');
    const available=standard.includes(tab)||RoleRig.canSave(tab);
    const complete=tab==='calibration'&&available&&!_tmplAnimData.is_calibrated;
    save.textContent=creating?tr('创建并配置','Create & configure'):complete?tr('完成并保存校准','Finish & save'):
      tr('保存','Save ')+(tab==='info'?tr('资料','profile'):RoleView.name(tab));
    const hasName=!!$('tmpl-name').value.trim();
    save.disabled=busy||!available||(creating?modelStatus!=='ready'||!hasName:
      (!dirty.has(tab)&&!complete)||(tab==='weapon'&&(loadingWeapons||!weaponReady)));
    undo.textContent=creating?tr('取消','Cancel'):tr('撤销本区更改','Revert section');
    undo.hidden=!creating&&!dirty.has(tab);undo.disabled=busy;
    const note=$('rc-feedback');
    note.classList.toggle('rc-warning',!busy&&(creating?modelStatus==='invalid':!!dirty.size));
    note.textContent=busy?tr('正在保存…','Saving…'):
      creating?createHint(hasName):
      dirty.size?tr('未保存 · ','Unsaved · ')+[...dirty].map(RoleView.name).join('、'):tr('所有分区均已保存','All changes saved');
    modal.querySelectorAll('.rc-nav button').forEach(b=>b.classList.toggle('rc-dirty',dirty.has(b.dataset.tab)));
    $('rc-reset-view').disabled=standard.includes(tab)?!_tmplAnimData.glb_url:!RoleRig.canSave(tab)&&tab!=='weapon';
  }
  function createHint(hasName){
    if(modelStatus==='invalid')return tr('模型无法读取，请重新选择文件','Invalid model. Choose a different file.');
    if(modelStatus==='checking')return tr('正在检查模型文件…','Checking model file…');
    if(!modelFile&&!hasName)return tr('填写模板名称并选择模型文件','Enter a name and choose a model');
    if(!modelFile)return tr('请选择模型文件','Choose a model file');
    if(!hasName)return tr('请填写模板名称','Enter a template name');
    return tr('模型已就绪，可以创建模板','Model ready. You can create the template.');
  }
  function showPhoto(file){
    if(photoURL)URL.revokeObjectURL(photoURL);
    photoURL=file?URL.createObjectURL(file):null;
    const pic=$('tmpl-thumb-preview');
    pic.replaceChildren();
    if(photoURL||_tmplAnimData.thumbnail_url){
      const img=new Image(); img.alt=tr('角色预览图','Thumbnail');
      img.src=photoURL||_tmplAnimData.thumbnail_url;pic.append(img);
    }
  }
  function fillInfo(){
    const t=_tmplAnimData;
    for(const [field,id] of Object.entries(fieldIds)){
      const el=$(id);
      if(el.type==='checkbox')el.checked=field==='is_active'?t[field]!==false:!!t[field];
      else el.value=t[field]??({sort_order:0,access_level:'public',character_role:'player'}[field]??'');
    }
    $('tmpl-thumbnail').value='';
    showPhoto(null);
    $('tmpl-glb-current').textContent=t.glb_url?.split('/').pop()||tr('内置角色','Built-in character');
    const src=t.model_source_platform;
    $('rc-source').textContent=src&&src!=='auto'?tr('来源 · ','Source · ')+(window.getSupportedPlatforms?.().find(p=>p.id===src)?.name||src):'';
    $('rc-next').hidden=!t.glb_url;
  }
  function fileChanged(file){
    if(!creating||busy)return;
    if(file&&(!/\.(glb|gltf)$/i.test(file.name)||!file.size)){
      showToast(tr('请选择非空的 GLB 或 glTF 模型文件','Please select a non-empty GLB or glTF file'),'error');
      file=null;
    }
    modelFile=file||null;manualPlatform=false;modelStatus=file?'checking':'empty';
    if(!file)$('tmpl-glb-file').value='';
    $('rc-picked').hidden=!file;
    $('rc-filename').textContent=file?file.name+' · '+(file.size>=1048576?(file.size/1048576).toFixed(2)+' MB':Math.ceil(file.size/1024)+' KB'):'';
    $('rc-create-preview').hidden=!file;
    $('tmpl-platform-selector').value='auto';
    $('rc-detection').textContent='';
    RolePreview.dispose();
    if(file)RolePreview.show(file,$('rc-create-preview'),(platform,count)=>{
      modelStatus='ready';
      if(!manualPlatform&&platform&&[...$('tmpl-platform-selector').options].some(o=>o.value===platform))$('tmpl-platform-selector').value=platform;
      $('rc-detection').textContent=tr('检测到 '+count+' 根骨骼','Detected '+count+' bones')+(platform?' · '+platform:tr(' · 来源未识别',' · Unknown source'));
      refresh();
    },()=>{
      modelStatus='invalid';
      refresh();
    });
    mark('info');
  }
  function profile(){
    const fd=new FormData();
    for(const [field,id] of Object.entries(fieldIds)){
      const el=$(id);
      const value=el.type==='checkbox'?el.checked:el.value.trim();
      const original=_tmplAnimData[field]??'';
      if(!creating&&String(value)===String(original))continue;
      if(creating&&field==='is_active')continue;
      fd.append(field,value);
    }
    const image=$('tmpl-thumbnail').files[0];
    if(image)fd.append('thumbnail',image);
    if(creating){
      if(!modelFile)throw Error(tr('请选择角色模型','Please choose a character model'));
      fd.append('glb_file',modelFile);
      const platform=$('tmpl-platform-selector').value||'auto';
      fd.append('model_source_platform',platform);
      if(!['auto','manual','unknown'].includes(platform)){
        const map=window.generateSystemBoneMap?.(platform);
        if(map?.platform)fd.append('auto_bone_map',JSON.stringify(map));
      }
    }
    return fd;
  }
  // Use the existing admin XHR interceptor and show progress for large models.
  function upload(fd){
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest(),bar=$('rc-progress');
      xhr.open(creating?'POST':'PUT',api+(creating?'':'/'+encodeURIComponent(_currentTmplId)));
      xhr.setRequestHeader('Authorization',headers().Authorization);
      xhr.timeout=240000;xhr.responseType='json';
      xhr.upload.onprogress=e=>{if(e.lengthComputable){bar.hidden=false;bar.value=e.loaded/e.total*100}};
      xhr.onload=()=>{
        if(xhr.status<200||xhr.status>=300||!xhr.response?.template?.id){
          reject(Error(xhr.response?.error||tr('保存失败','Save failed')+' · HTTP '+xhr.status));return;
        }
        resolve(xhr.response.template);
      };
      xhr.onerror=xhr.ontimeout=()=>reject(Error(tr('上传中断或超时，请检查连接','Upload failed or timed out')));
      xhr.send(fd);
    });
  }
  function showWeapons(value){
    const list=_weaponsList.map(w=>[w.id,PlayerText.content('weapon',w.name)]);
    if(value&&!list.some(([id])=>id===value))list.push([value,tr('当前武器（不可用）','Current weapon (unavailable)')]);
    select($('tmpl-weapon-id'),[['',tr('无武器','No weapon')],...list],value||'');
  }
  async function weapons(value){
    const el=$('tmpl-weapon-id'),seq=++weaponSeq, signal=session.signal;
    loadingWeapons=true;weaponReady=false;el.disabled=true;refresh();
    try{
      const data=await request('/weapons','GET',null,signal);
      if(seq!==weaponSeq||signal.aborted)return;
      _weaponsList=data.weapons||[];
      showWeapons(value);
      weaponReady=true;el.disabled=false;RoleRig.refreshWeapon?.();
    }catch(e){
      if(!signal.aborted&&seq===weaponSeq)select(el,[['',tr('加载失败，请刷新','Load failed. Refresh to retry.')]]);
    }finally{if(seq===weaponSeq&&!signal.aborted){loadingWeapons=false;refresh()}}
  }
  function go(key){
    if(!RoleView.tabs.includes(key)||creating&&key!=='info')return;
    if(tab==='sounds'&&key!==tab)stopTmplSound();
    if(tab==='anims'&&key!==tab)RolePreview.stop();
    tab=key;
    modal.dataset.tab=tab;
    modal.querySelectorAll('.rc-nav button').forEach(b=>b.setAttribute('aria-pressed',String(tab===b.dataset.tab)));
    for(const k of RoleView.tabs)$('tmpl-sub-'+k).hidden=tab!==k;
    $('rc-options').scrollTop=0;
    $('rc-preview').hidden=!standard.includes(tab);
    $('bone-preview').hidden=tab!=='bones';
    $('calibration-preview').hidden=!['calibration','weapon'].includes(tab);
    $('rc-skin').hidden=$('calibration-preview').hidden;
    $('rc-stage-hint').textContent=tr('拖动旋转 · 滚轮缩放','Drag to rotate · Scroll to zoom');
    if(!creating){
      if(!standard.includes(tab))RolePreview.dispose();
      RoleRig.show(tab);
      if(standard.includes(tab))RolePreview.show(_tmplAnimData.glb_url);
      if(tab==='anims')renderTmplAnimUploads();
      if(tab==='sounds')renderTmplSoundConfig();
      if(tab==='weapon'&&!weaponReady&&!loadingWeapons)weapons(_tmplAnimData.weapon_id);
    }
    refresh();
  }
  function init(t){
    session?.abort();session=new AbortController();
    RolePreview.dispose();stopTmplSound();
    _currentTmplId=t?.id||null;_tmplAnimData=t||{};
    _currentBoneMapping=obj(t?.bone_mapping_config);
    creating=!t;dirty.clear();modelFile=null;manualPlatform=false;modelStatus='empty';
    loadingWeapons=weaponReady=false;
    $('tmpl-id').value=_currentTmplId||'';
    $('tmpl-glb-file').value='';
    $('rc-filename').textContent='';$('rc-picked').hidden=true;
    $('rc-detection').textContent='';$('rc-create-preview').hidden=true;
    $('tmpl-weapon-id').replaceChildren();
    modal.classList.toggle('rc-creating',creating);
    $('rc-create-model').hidden=!creating;
    $('rc-current').hidden=creating;
    $('rc-active-row').hidden=creating;
    RoleView.translate();$('tmpl-platform-selector').value='auto';
    fillInfo();resetTmplActions();resetTmplSounds();RoleRig.reset(_tmplAnimData);
    modal.classList.add('active');document.body.classList.add('rc-modal-open');
    go('info');
    $('tmpl-name').focus({preventScroll:true});
  }
  async function open(id){
    if(busy||active())return;
    const seq=++loadSeq;
    initialFocus=document.activeElement;
    try{
      const t=id?(await request('/'+encodeURIComponent(id))).template:null;
      if(seq!==loadSeq)return;
      if(id&&!t?.id)throw Error(tr('角色模板不存在','Template not found'));
      init(t);
    }catch(e){showToast(e.message,'error')}
  }
  function close(){
    if(busy)return false;
    if(dirty.size&&!confirm(tr('放弃尚未保存的修改并返回模板库？','Discard unsaved changes and return to the library?')))return false;
    ++loadSeq;session?.abort();RolePreview.dispose();RoleRig.dispose();
    modal.classList.remove('active');document.body.classList.remove('rc-modal-open');
    _currentTmplId=null;_tmplAnimData={};_currentBoneMapping={};dirty.clear();
    resetTmplActions();resetTmplSounds();modelFile=null;
    $('tmpl-glb-file').value='';$('tmpl-thumbnail').value='';showPhoto(null);
    initialFocus?.focus?.({preventScroll:true});
    return true;
  }
  function undo(){
    if(creating){dirty.clear();close();return}
    if(tab==='info')fillInfo();
    else if(tab==='anims'){resetTmplActions();renderTmplAnimUploads()}
    else if(tab==='sounds'){resetTmplSounds();renderTmplSoundConfig()}
    else {
      if(tab==='weapon')$('tmpl-weapon-id').value=_tmplAnimData.weapon_id||'';
      RoleRig.revert(tab,_tmplAnimData);
    }
    mark(tab,false);
  }
  async function save(){
    if(busy||$('role-save').disabled)return;
    if(tab==='info'){
      if(!$('tmpl-name').value.trim()){showToast(tr('请输入模板名称','Enter a name'),'error');$('tmpl-name').focus();return}
      if(!$('tmpl-sort-order').reportValidity())return;
    }
    const isNew=creating;
    busy=true;modal.querySelector('.rc-work').inert=true;refresh();
    try{
      if(tab==='info'){
        const t=await upload(profile());
        if(isNew)init(t);
        else{Object.assign(_tmplAnimData,t);fillInfo()}
      }else if(tab==='sounds'){
        if(!await saveTmplSounds())return;
      }else if(tab==='anims'){
        if(!await saveAnimFiles())return;
      }else if(tab==='weapon'){
        const patch=RoleRig.weaponPatch();
        const id=$('tmpl-weapon-id').value||null;
        if(id!==(_tmplAnimData.weapon_id||null))patch.weapon_id=id;
        if(Object.keys(patch).length)await request('/'+encodeURIComponent(_currentTmplId)+'/weapon','PUT',patch);
        Object.assign(_tmplAnimData,patch);RoleRig.weaponSaved(patch);
      }else Object.assign(_tmplAnimData,await RoleRig.save(tab));
      dirty.delete(tab);
      showToast(isNew?tr('模板已创建，可以继续配置','Template created'):RoleView.name(tab)+tr('已保存',' saved'));
      loadTemplates();
    }catch(e){showToast(e.message,'error')}
    finally{
      busy=false;modal.querySelector('.rc-work').inert=false;
      $('rc-progress').hidden=true;refresh();
    }
  }
  $('rc-close').onclick=$('rc-back').onclick=close;
  $('rc-undo').onclick=undo;$('role-save').onclick=save;
  $('rc-stop').onclick=RolePreview.stop;
  $('rc-reset-view').onclick=()=>standard.includes(tab)?RolePreview.reset():resetCalibrationView();
  $('rc-reload-weapon').onclick=()=>weapons(weaponReady?$('tmpl-weapon-id').value:_tmplAnimData.weapon_id);
  $('tmpl-weapon-id').onchange=()=>mark('weapon');
  $('rc-weapons-link').onclick=()=>{if(close())showPage('weapons')};
  $('tmpl-glb-file').onchange=e=>fileChanged(e.target.files[0]);
  $('tmpl-platform-selector').onchange=()=>{manualPlatform=true;mark('info')};
  $('rc-remove-file').onclick=()=>fileChanged(null);
  const drop=$('rc-drop');
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('over')};
  drop.ondragleave=()=>drop.classList.remove('over');
  drop.ondrop=e=>{
    e.preventDefault();drop.classList.remove('over');
    if(e.dataTransfer.files.length!==1){showToast(tr('请只选一个模型文件','Choose one file'),'error');return}
    $('tmpl-glb-file').files=e.dataTransfer.files;fileChanged(e.dataTransfer.files[0]);
  };
  $('tmpl-sub-info').oninput=()=>mark('info');
  $('tmpl-thumbnail').onchange=e=>{showPhoto(e.target.files[0]);mark('info')};
  modal.addEventListener('click',e=>{
    const b=e.target.closest('button[data-tab]');
    if(b&&!busy)go(b.dataset.tab);
  });
  modal.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!busy){
      e.stopPropagation();
      if($('bone-popup').offsetParent)closeBonePopup();else close();
    }
    if(e.key==='Tab'){
      const focus=[...modal.querySelectorAll('button,input,select,a[href]')].filter(n=>n.offsetParent&&!n.disabled&&n.type!=='hidden');
      if(e.shiftKey&&document.activeElement===focus[0]){e.preventDefault();focus.at(-1)?.focus()}
      else if(!e.shiftKey&&document.activeElement===focus.at(-1)){e.preventDefault();focus[0]?.focus()}
    }
  });
  window.addEventListener('beforeunload',e=>{if(active()&&(dirty.size||busy)){e.preventDefault();e.returnValue=''}});
  function translate(){
    if(!active())return;
    RoleView.translate();
    if(weaponReady)showWeapons($('tmpl-weapon-id').value);
    if(!creating)go(tab);else refresh();
  }
  return {open,close,save,go,mark,refresh,translate};
})();
function openTemplateModal(id){return RoleEditor.open(id)}
function closeTemplateModal(){return RoleEditor.close()}
function switchTmplTab(tab){RoleEditor.go(tab)}
function saveTemplate(){return RoleEditor.save()}
