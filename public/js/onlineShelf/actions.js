// Explicit placement actions. Viewing a card never downloads to local storage.
(() => {
  'use strict';
  const api=window.OnlineShelf ||= {};
  const {request,notify,t:adminText,authHeaders,explain}=api.ui;
  api.createActions=(state,getProvider)=>{
  /** 取落点的地面高度：优先当前地形的高度场，取不到则 0 */
  function groundY(x, z) {
    try {
      var list = (typeof terrainList !== 'undefined') ? terrainList : null;  // 编辑器顶层 let 词法绑定
      if (list && list.length && window.TerrainHeight) {
        var tid = (typeof terrainSelectedId !== 'undefined') ? terrainSelectedId : null;
        var t = null, i;
        for (i = 0; i < list.length; i++) { if (String(list[i].id) === String(tid)) { t = list[i]; break; } }
        if (!t) { for (i = 0; i < list.length; i++) { if (list[i].active) { t = list[i]; break; } } }
        if (!t) t = list[0];
        if (t && typeof window.TerrainHeight.createSampler === 'function') {
          var sampler = window.TerrainHeight.createSampler(t.params || {}, t.seed || 1);
          var y = sampler(x, z);
          if (typeof y === 'number' && isFinite(y)) return y;
        }
      }
    } catch (e) { /* 地形不可用就落到 y=0 */ }
    return 0;
  }

  function dropPoint() {
    var px = 0, pz = 20, py = 0;
    try {
      var cam = (typeof camera !== 'undefined') ? camera : null;   // 编辑器顶层 let 词法绑定
      if (cam && cam.position && cam.getWorldDirection && window.THREE) {
        var dir = new window.THREE.Vector3();
        cam.getWorldDirection(dir);
        px = cam.position.x + dir.x * 20;
        pz = cam.position.z + dir.z * 20;
      }
    } catch (e) { /* ignore */ }
    py = groundY(px, pz);
    return { x: Math.round(px * 100) / 100, y: Math.round(py * 1000) / 1000, z: Math.round(pz * 100) / 100 };
  }

  async function placeUrl(glbUrl, title) {
    if (!glbUrl) { notify(adminText('❌ 该资产没有可用的 GLB 地址', '❌ No GLB URL is available for this asset.'), 'error'); return; }
    // 注意：这里必须用独立的 _placingObject 而不是 state.placing —— 默认流程是
    // 「placeItem 里先下载、再调本函数放置」，此时 state.placing 已为 true，
    // 若共用同一个标志，放置会被自己挡掉（2026-10-29 实测踩到）。
    if (state._placingObject) { notify(adminText('正在放置上一个模型，请稍候…', 'Still placing the previous model. Please wait…'), 'info'); return; }
    state._placingObject = true;
    try {
      var pt = dropPoint();
      var body = {
        type: 'uploaded_model',
        name: String(title || '免费模型').slice(0, 120),
        model_path: glbUrl,
        model_type: 'gltf',
        position_x: pt.x, position_y: pt.y, position_z: pt.z,
        rotation_x: 0, rotation_y: 0, rotation_z: 0,
        scale_x: 1, scale_y: 1, scale_z: 1
      };
      var r = await fetch('/api/world/objects', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, authHeaders()),
        body: JSON.stringify(body)
      });
      var j = await r.json().catch(function () { return {}; });
      if (!r.ok || !j || !j.id) {
        throw new Error((j && (j.details || j.error)) || ('HTTP ' + r.status));
      }
      notify(adminText('✅ 已放入世界：', '✅ Placed in the world: ') + (title ? body.name : adminText(body.name, 'Free model')), 'success');

      try { if (typeof window.loadWorldObjects === 'function') await window.loadWorldObjects(); } catch (e) { /* ignore */ }
      setTimeout(function () { focusAndSelect(j.id); }, 300);
      return true;
    } catch (e) {
      notify(adminText('❌ 放置失败：', '❌ Placement failed: ') + explain(e), 'error');
    } finally {
      state._placingObject = false;
    }
  }

  function focusAndSelect(id) {
    try {
      if (typeof window.focusObject === 'function') window.focusObject(id);
      var list = (typeof worldObjects !== 'undefined') ? worldObjects : null;
      if (list && typeof window.selectObject === 'function') {
        var obj = null;
        for (var i = 0; i < list.length; i++) { if (String(list[i].id) === String(id)) { obj = list[i]; break; } }
        if (obj) window.selectObject(obj, false);
      }
      if (typeof window.updateRightObjectList === 'function') window.updateRightObjectList();
    } catch (e) { /* ignore */ }
  }

  /* ============================ 下载入库（默认路径） ============================ */

  /**
   * 默认行为：**先下载到本服务器，再用本地路径放置**。
   * 理由（2026-10-29 用户决策）：一个世界里同一件资产会被反复加载，
   * 若全世界都去热链第三方 CDN，对方的带宽/请求量会被我们放大的世界数量打爆。
   * 因此"点一下"= 落到本服务器 + 本服务器提供给所有玩家。
   *
   * 许可提示只在**每个浏览器第一次**弹一次（localStorage 记忆），不干扰后续操作。
   */
  function ensureLicenseAck() {
    if (state.licenseAck) return true;
    var p = getProvider();
    var provider = p ? p.id : state.providerId;
    var ok = window.confirm(adminText(
      '将把模型文件下载并保存到本世界服务器：\n' +
      '  public/models/uploaded/free/' + provider + '/<资产id>.glb\n' +
      '之后所有玩家都从本服务器加载，不再请求对方 CDN。\n\n' +
      '许可提醒：' + (p ? p.license : '') + '\n' +
      '第三方条款把「保留自己的副本并对他人提供」视为再分发；\n' +
      '若这个世界要对外分发这些模型，请先取得对方的平台许可。\n\n' +
      '点「确定」表示你已知悉（本浏览器不再提示）。',
      'This server will download the model and save it here:\n' +
      '  public/models/uploaded/free/' + provider + '/<asset-id>.glb\n' +
      'All players will load it from this server.\n\n' +
      'License: ' + (p ? p.licenseEn || p.license : '') + '\n' +
      'Serving your own copies counts as redistribution. Get the provider’s permission before sharing these models publicly.\n\n' +
      'Select OK to acknowledge. This browser will remember your choice.'
    ));
    if (ok) {
      state.licenseAck = true;
      try { localStorage.setItem('fal_license_acked', '1'); } catch (e) { /* ignore */ }
    }
    return !!ok;
  }


  async function localRecords(ids,provider=state.providerId) {
    if(!ids.length)return new Map();
    const q=new URLSearchParams({provider,ids:ids.join(',')});
    const result=await request('local?'+q);
    return new Map(result.models.map(m=>[String(m.assetId),m]));
  }

  async function execute(item,action,source,update){
    if(state.placing||state.importing){
      notify(adminText('正在处理上一件，请稍候…','Still processing a previous item.'),'info');
      return false;
    }
    if(source!==state.providerId||!['add','save','remote'].includes(action))return false;
    state.placing=true;
    try {
      if(action==='remote')return !!await placeUrl(item.url,item.title);
      if(!ensureLicenseAck())return false;
      let file;
      try{
        // Verify the current path again: a displayed model might have been
        // simplified, restored or removed from the local library meanwhile.
        const local=await localRecords([item.id],source).catch(()=>null);
        file=local?.get(String(item.id));
        if(!file){
          notify(adminText('正在下载到本服务器…','Downloading to this server…'));
          const result=await request('import','POST',{provider:source,id:item.id,title:item.title});
          if(!result.path)throw Error(adminText('未返回本地路径','Missing local model path'));
          file={path:result.path,assetId:item.id,id:result.modelId,display_name:item.title};
        }
      }catch(e){
        const error=adminText('下载失败：','Download failed: ')+explain(e);
        if(action==='save'){notify(error,'error');return false}
        if(!window.confirm(error+adminText('\n改用远程链接加入场景吗？每次加载都将请求对方 CDN。',
          '\nPlace it using a remote link? Each load will contact the provider’s CDN.')))return false;
        return !!await placeUrl(item.url,item.title);
      }
      if(source===state.providerId)update(file);
      void window.refreshUploadedModels?.();
      if(action==='save'){
        notify(adminText('已保存到模型库 · ','Saved to the library · ')+item.title,'success');
        return true;
      }
      return !!await placeUrl(file.path,file.display_name||item.title);
    }finally{state.placing=false}
  }
  return {dropPoint,focusAndSelect,execute,ensureLicenseAck,localRecords};
  };
})();
