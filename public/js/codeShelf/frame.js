// Child of preview.js. Use the same object capture and sanitization path as placement.
(() => {
  'use strict';
  if(parent===window)return;
  window.addEventListener('message',receive);
  function receive(ev){
    if(ev.source!==parent||ev.data?.type!=='code-shelf'||!ev.ports[0])return;
    window.removeEventListener('message',receive);
    const port=ev.ports[0];
    const t=(zh,en)=>ev.data.en?en:zh;
    window.ThreeJSIssueRegistry?.applyConfig(ev.data.config);
    draw(ev.data.code,t,ev.data.models||[],ev.data.textures||[]).then(result=>port.postMessage(result)).catch(e=>{
      port.postMessage({error:e?.message||String(e)});
    });
  }
  const nextFrame=()=>new Promise(done=>requestAnimationFrame(done));

  async function draw(code,t,models,textures){
    const T=window.THREE;
    if(!T||!T.OrbitControls||!window.ThreeJSCodeRunner)
      throw Error(t('预览组件加载失败，请重试。','Preview components failed to load. Retry.'));
    // An opaque preview is offline. Keep geometry inspectable when textures
    // are unavailable and report any missing resources to the author.
    let partial=false,asyncError;
    window.addEventListener('unhandledrejection',ev=>{asyncError=ev.reason;ev.preventDefault()});
    if(models.length){
      // r185 FileLoader 先查缓存。GLB 内嵌贴图经 img(blob:) 解码，避免 ImageBitmapLoader 走 fetch。
      T.Cache.enabled=true;
      for(const [name,data] of models)T.Cache.add('file:'+name,data);
      window.createImageBitmap=undefined;
    }
    const images=new Map();
    await Promise.all(textures.map(async ([path,blob])=>{
      const image=new Image(),url=URL.createObjectURL(blob);
      try{
        image.src=url;
        await image.decode();
        images.set(path,image);
      }catch(e){partial=true}
      finally{URL.revokeObjectURL(url)}
    }));
    const needsAssets=/\b(?:GLTFLoader|VOXLoader|VideoTexture|FBXLoader|OBJLoader|AudioLoader)\b/.test(code);
    const unavailable=t('未读到模型或贴图。请将模型放到本站 models 目录并使用明确的 .glb 或 .vox 路径。','Missing files. Use a local .glb or .vox path under models/.');
    window.addEventListener('securitypolicyviolation',()=>{partial=true});
    const original=T.TextureLoader.prototype.load;
    function finishTexture(loader,url,tex,onLoad){
      loader.manager.itemStart(url);
      queueMicrotask(()=>{
        try{onLoad?.(tex)}
        finally{loader.manager.itemEnd(url)}
      });
      return tex;
    }
    T.TextureLoader.prototype.load=function(url,onLoad,...args){
      if(/^(data|blob):/i.test(url))return original.call(this,url,onLoad,...args);
      if(images.has(url)){
        const tex=new T.Texture(images.get(url));
        tex.needsUpdate=true;
        return finishTexture(this,url,tex,onLoad);
      }
      partial=true;
      const tex=new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);
      tex.needsUpdate=true;
      return finishTexture(this,url,tex,onLoad);
    };
    T.CubeTextureLoader.prototype.load=function(urls,onLoad){
      partial=true;
      return finishTexture(this,String(urls),new T.CubeTexture(),onLoad);
    };
    const api=window.ThreeJSCodeRunner;
    const ifc=window.ThreeJSIssueRegistry?.auditCode(code).findings.find(f=>f.id==='ISS-1016');
    if(ifc)throw Error(t(ifc.hint,'Convert the IFC model to GLB and load it with GLTFLoader.'));
    const runner=api.runThreeJSCode(code,{THREE:T,mode:'world',offline:true,onPartial:()=>{partial=true}});
    const root=runner.object;
    const ok=await api.waitForContent(runner);
    if(!ok&&asyncError)throw asyncError;
    if(!ok&&runner.initializing)throw Error(needsAssets||partial?unavailable:t('等待 5 秒后仍未生成对象，请检查异步入口。','No object after 5 seconds. Check async initialization.'));
    if(runner.initializing||runner.error||asyncError)partial=true;
    if(!root)throw Error(t('代码未生成对象。','No world object was created.'));
    let lights=0,particles=0,objects=0,invalid=false;
    const box=new T.Box3(),part=new T.Box3();
    root.updateWorldMatrix(true,true);
    root.traverseVisible(node=>{
      if(/^(Axes|Grid|Camera|PolarGrid|Box3?)Helper$/.test(node.type)){node.visible=false;return}
      if(node.isLight)lights++;
      if(!api.isContent(node))return;
      const source=node.isInstancedMesh||node.isSkinnedMesh?node:node.geometry;
      if(!source.boundingBox)source.computeBoundingBox?.();
      if(!source.boundingBox||source.boundingBox.isEmpty())return;
      part.copy(source.boundingBox).applyMatrix4(node.matrixWorld);
      if(![...part.min,...part.max].every(Number.isFinite)){node.visible=false;invalid=true;return}
      box.union(part);
      if(node.isPoints)particles+=node.geometry.attributes?.position?.count||0;
      objects++;
    });
    if(!objects&&(partial||needsAssets))throw Error(unavailable);
    if(!objects)throw Error(t('未检测到可放置的对象。请在 createGeometry 中返回模型，或把模型添加到场景。','No visible object. Return an object from createGeometry or add one to the scene.'));
    const center=box.getCenter(new T.Vector3());
    let radius=box.getSize(new T.Vector3()).length()/2;
    if(!Number.isFinite(radius))throw Error(t('模型边界无效。','Invalid object bounds.'));
    radius=Math.max(radius,.1);

    const renderer=new T.WebGLRenderer({antialias:true,logarithmicDepthBuffer:true});
    const canvas=renderer.domElement;
    renderer.setPixelRatio(Math.min(1.6,devicePixelRatio));
    // A mid-dark backdrop keeps light and additive materials legible, including
    // on the thumbnail's letterboxed edges.
    const background=/AdditiveBlending|emissiveIntensity/.test(code)?'#34455e':'#a4b5cb';
    renderer.setClearColor(background);
    renderer.toneMapping=T.NeutralToneMapping??T.ACESFilmicToneMapping;
    renderer.toneMappingExposure=.9;
    document.body.replaceChildren(canvas);
    const scene=new T.Scene();
    const key=new T.DirectionalLight(0xfffaf3,2);
    key.position.set(2,5,3);
    const fill=new T.DirectionalLight(0xe4edff,1.35);
    fill.position.set(-4,3,-3);
    scene.add(root,key,fill,new T.HemisphereLight(0xf9fbff,0xc4c6cb,1.6));
    const camera=new T.PerspectiveCamera(37,1,radius*.001,radius*120);
    const controls=new T.OrbitControls(camera,canvas);
    controls.target.copy(center);
    controls.minDistance=radius*.05;
    controls.maxDistance=radius*55;
    controls.enablePan=false;

    function resize(){
      const w=Math.max(1,innerWidth),h=Math.max(1,innerHeight);
      renderer.setSize(w,h,false);
      camera.aspect=w/h;
      camera.updateProjectionMatrix();
    }
    resize();
    // Frame the projected bounds, including flat objects and wide structures.
    const direction=new T.Vector3(.67,.55,1).normalize();
    camera.position.copy(center).addScaledVector(direction,radius*4);
    camera.lookAt(center);
    const halfAngle=Math.tan(camera.fov*Math.PI/360);
    const inverse=camera.quaternion.clone().invert();
    let distance=radius*.6;
    for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
      const c=new T.Vector3(x,y,z).sub(center).applyQuaternion(inverse);
      const fit=Math.max(Math.abs(c.x)/camera.aspect,Math.abs(c.y))/halfAngle;
      if(Number.isFinite(fit))distance=Math.max(distance,c.z+fit*1.16);
    }
    camera.position.copy(center).addScaledVector(direction,distance);
    controls.update();
    controls.saveState();
    canvas.ondblclick=()=>controls.reset();
    const animated=/\b(?:requestAnimationFrame|setAnimationLoop|AnimationMixer|onBeforeRender|onFrame|animate)\b/.test(code);
    let raf=0,disposed=false;
    function render(){
      renderer.render(scene,camera);
    }
    function loop(){
      if(disposed)return;
      runner.onFrame();
      render();
      raf=requestAnimationFrame(loop);
    }
    let shaderError='';
    renderer.debug.onShaderError=(gl,program,vs,fs)=>{
      const info=gl.getShaderInfoLog(vs)||gl.getShaderInfoLog(fs)||gl.getProgramInfoLog(program)||'';
      shaderError=t('着色器编译失败。','Shader compilation failed. ')+info.trim().slice(0,360);
    };
    window.addEventListener('resize',()=>{resize();render()});
    window.addEventListener('pagehide',()=>{
      disposed=true;
      cancelAnimationFrame(raf);
      controls.dispose();
      runner.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },{once:true});
    await nextFrame();
    render();
    if(shaderError)throw Error(shaderError);
    const {triangles:faces,calls}=renderer.info.render;
    const thumb=document.createElement('canvas');
    thumb.width=344;thumb.height=236;
    const ctx=thumb.getContext('2d');
    ctx.fillStyle=background;
    ctx.fillRect(0,0,thumb.width,thumb.height);
    const scale=Math.min(thumb.width/canvas.width,thumb.height/canvas.height);
    const w=canvas.width*scale,h=canvas.height*scale;
    ctx.drawImage(canvas,(thumb.width-w)/2,(thumb.height-h)/2,w,h);
    const cover=thumb.toDataURL('image/webp',.87);
    if(animated)raf=requestAnimationFrame(loop);
    else controls.addEventListener('change',render);
    return {faces,calls,lights,particles,animated,cover,partial,invalid};
  }
})();
