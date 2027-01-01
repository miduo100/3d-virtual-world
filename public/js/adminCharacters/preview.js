// Preview a local selection without uploading it. Only the current view owns a renderer.
window.RolePreview = (() => {
  const {$,tr} = RoleUI;
  let view;
  function free(root){
    root?.traverse(n=>{
      n.geometry?.dispose(); n.skeleton?.dispose();
      for(const m of [].concat(n.material||[])){
        for(const value of Object.values(m))if(value?.isTexture)value.dispose();
        m.dispose();
      }
    });
  }
  function stop(){
    $('rc-stop').hidden=true;
    $('rc-stage-hint').textContent=tr('拖动旋转 · 滚轮缩放','Drag to rotate · Scroll to zoom');
    if(!view)return;
    view.motion?.abort();
    view.renderer?.setAnimationLoop(null);
    view.mixer?.stopAllAction();
    if(view.mixer)view.mixer.uncacheRoot(view.model);
    view.mixer=null;
    view.draw?.();
  }
  function dispose(){
    if(!view)return;
    stop();
    view.abort.abort();view.resize?.disconnect();
    view.controls?.dispose();
    free(view.scene||view.model);
    view.renderer?.dispose();
    view.renderer?.forceContextLoss();
    view.host.replaceChildren();
    view=null;
  }
  function message(s,text,retry){
    const note=document.createElement('div'); note.className='role-rig-message';
    const label=document.createElement('span'); label.textContent=text;note.append(label);
    if(retry){
      const btn=document.createElement('button');btn.textContent=tr('重新加载','Retry');
      btn.onclick=()=>show(s.input,s.host,s.onDetect,s.onInvalid);note.append(btn);
    }
    s.host.replaceChildren(note);
  }
  async function gltf(input,signal){
    const local=input instanceof File;
    let data;
    if(local)data=await input.arrayBuffer();
    else{
      const r=await fetch(window.fixAssetProtocol?.(input)||input,{signal});
      if(!r.ok||r.headers.get('Content-Type')?.includes('text/html'))throw Error('HTTP '+r.status);
      data=await r.arrayBuffer();
    }
    signal.throwIfAborted();
    await _waitForTHREE();
    signal.throwIfAborted();
    const manager=new THREE.LoadingManager();
    // Single-file preview: neither the admin page nor a dropped model needs remote dependencies.
    manager.setURLModifier(url=>{
      if(/^(data:|blob:)/i.test(url))return url;
      throw Error(tr('请导出包含贴图和数据的独立 GLB 文件','Please use a self-contained GLB'));
    });
    const loader=new THREE.GLTFLoader(manager);
    const draco=THREE.DRACOLoader&&new THREE.DRACOLoader().setDecoderPath('/js/libs/draco/');
    if(draco)loader.setDRACOLoader(draco);
    try{
      const asset=await loader.parseAsync(await fixGLBTextureURIs(data),'');
      if(signal.aborted){free(asset.scene);signal.throwIfAborted()}
      return asset;
    }finally{draco?.dispose()}
  }
  function setup(s,bounds){
    const host=s.host, model=s.model;
    const scene=s.scene=new THREE.Scene();
    const cam=new THREE.PerspectiveCamera(38,1,0.01,200);
    const pivot=new THREE.Group();pivot.add(model);scene.add(pivot);
    const size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
    const scale=2/Math.max(size.y,size.x,size.z,0.01);
    pivot.scale.setScalar(scale);
    pivot.position.set(-center.x*scale,-bounds.min.y*scale,-center.z*scale);
    const h=size.y*scale,w=size.x*scale;
    const grid=new THREE.GridHelper(12,36,0x528e84,0x344654);
    grid.material.transparent=true;grid.material.opacity=.48;scene.add(grid);
    scene.add(new THREE.HemisphereLight(0xf6fbff,0xb6c4df,2.15));
    const light=new THREE.DirectionalLight(0xfff4e6,2.1);light.position.set(2,4,3);scene.add(light);
    const renderer=s.renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
    renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));
    host.replaceChildren(renderer.domElement);
    const ctrl=s.controls=new THREE.OrbitControls(cam,renderer.domElement);
    s.draw=()=>renderer.render(scene,cam);
    ctrl.addEventListener('change',s.draw);
    s.reset=()=>{
      const d=Math.max(h,w/cam.aspect,1.2)/(2*Math.tan(cam.fov*Math.PI/360))*1.26+size.z*scale*.42;
      ctrl.target.set(0,h/2,0);
      cam.position.set(0,h/2+.15,d);
      ctrl.update();s.draw();
    };
    const resize=()=>{
      if(view!==s||!host.clientWidth||!host.clientHeight)return;
      cam.aspect=host.clientWidth/host.clientHeight;
      cam.updateProjectionMatrix();
      renderer.setSize(host.clientWidth,host.clientHeight,false);
      s.draw();
    };
    s.resize=new ResizeObserver(resize);s.resize.observe(host);
    resize();s.reset();
  }
  async function show(input,host=$('rc-preview'),onDetect,onInvalid){
    if(view&&view.host===host&&input===view.input&&!view.failed)return;
    dispose();
    const s=view={input,host,onDetect,onInvalid,abort:new AbortController()};
    if(!input){
      message(s,tr('内置角色 · 无独立模型文件','Built-in character · no model file'));
      return;
    }
    message(s,tr('正在加载模型…','Loading model…'));
    try{
      const asset=await gltf(input,s.abort.signal);
      if(s!==view){free(asset.scene);return}
      s.model=asset.scene;
      const bounds=new THREE.Box3().setFromObject(s.model);
      if(bounds.isEmpty())throw Error(tr('模型中没有可显示的网格','No visible mesh'));
      if(onDetect){
        const names=new Set();
        s.model.traverse(o=>{if(o.isBone)names.add(o.name||o.uuid)});
        const best=window.detectModelPlatform?.(s.model)?.[0];
        onDetect(best?.confidence>.6?best.platform:null,names.size);
      }
      s.valid=true;
      setup(s,bounds);
    }catch(error){
      if(view!==s)return;
      if(!s.valid)onInvalid?.();
      dispose();
      view={...s,abort:new AbortController(),failed:true,model:null,scene:null,renderer:null,draw:null,reset:null,controls:null};
      const msg=error.message==='HTTP 404'?RoleUI.missingModel(input):
        tr('模型预览失败','Model preview failed')+' · '+error.message;
      message(view,msg,true);
    }
  }
  async function play(url,key='preview',label=''){
    const s=view;
    if(!s?.model||!s?.renderer){showToast(tr('角色模型尚未加载，无法预览动作','Load a model to preview motions'),'error');return}
    stop();const motion=s.motion=new AbortController();
    try{
      const asset=await gltf(url,motion.signal);
      const clips=asset.animations;
      free(asset.scene);
      if(!clips.length)throw Error(tr('文件没有动作片段','No motion clip found'));
      // 与 world.js 的外部骨骼动作一致。补偿模块在初始化时读取 THREE，须等模型加载完再引入。
      await Promise.all([
        import('../anim-retarget-helper.js?v=2'),
        import('../duplicateBoneChainFixer.js'),
        import('../animConventionCompensator.js?v=3')
      ]);
      if(view!==s||motion.signal.aborted)return;
      if(!s.checkedBones){
        window.DuplicateBoneChainFixer.fix(s.model);
        s.checkedBones=true;
      }
      const helper=window.AnimRetargetHelper;
      const selected=helper.selectClip(clips,key);
      // 旋转轨道可能需要改名后才能匹配模型，不能依赖原始名称判断是否过滤位移。
      const clip=selected.tracks.some(t=>t.name.endsWith('.quaternion'))
        ?helper.prepareExternalClip(selected,s.model,key):selected;
      const mixer=s.mixer=new THREE.AnimationMixer(s.model);
      mixer.clipAction(clip).play();
      const part=clips.length>1?tr('片段 ','Clip ')+(clips.indexOf(selected)+1)+' / '+clips.length:'';
      if(label||part)$('rc-stage-hint').textContent=[label,part].filter(Boolean).join(' · ');
      $('rc-stop').hidden=false;
      let previous=performance.now();
      s.renderer.setAnimationLoop(now=>{
        mixer.update(Math.min(.08,Math.max(0,(now-previous)/1000)));previous=now;s.draw();
      });
    }catch(e){if(!motion.signal.aborted)showToast(tr('动作预览失败','Motion preview failed')+' · '+e.message,'error')}
  }
  return {gltf,show,stop,dispose,play,reset:()=>view?.reset?.()};
})();
