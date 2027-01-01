(() => {
  'use strict';
  const api = window.UploadedLibrary ||= {};
  const t = (zh, en) => window.adminText?.(zh,en) || zh;
  const fill = 'display:block;width:100%;height:100%;';
  const idle = () => new Promise(done => window.requestIdleCallback
    ? requestIdleCallback(done,{timeout:180}) : requestAnimationFrame(done));

  function message(el, text) {
    const label=document.createElement('span');
    label.style.cssText=fill+'display:grid;place-items:center;color:#64748b;font:12px "Segoe UI",sans-serif';
    label.textContent=text;
    el.replaceChildren(label);
  }

  function thumbnailPath(row) {
    const bytes = Number(row.disk_size || row.file_size);
    // Ordinary LOD variants borrow their textures from the main model in the
    // world. Prefer the textured source when it fits the preview budget.
    if (bytes>16*1024*1024 || row.faces>350000) {
      if (row.mid_path && row.mid_faces>0 && row.mid_faces<=450000) return row.mid_path;
      if (row.low_path && row.low_faces>0 && row.low_faces<=450000) return row.low_path;
      if (bytes>24*1024*1024 || row.faces>450000) return null;
    }
    return row.path;
  }

  function interactive(host, model, signal) {
    const canvas = document.createElement('canvas');
    canvas.style.cssText=fill+'touch-action:none;cursor:grab';
    canvas.tabIndex=0;
    canvas.setAttribute('aria-label',t('模型预览，方向键旋转，加减键缩放','Preview. Arrow keys rotate, plus and minus zoom.'));
    host.replaceChildren(canvas);
    const ctx=canvas.getContext('2d');
    const initial={yaw:.52,pitch:.32,zoom:1}, view={...initial};
    let next=0, drag;
    function draw() {
      next=0;
      const w=host.clientWidth,h=host.clientHeight;
      if(!w || !h || signal.aborted)return;
      const dpr=Math.min(2,window.devicePixelRatio||1,1200/Math.max(w,h));
      const width=Math.round(w*dpr),height=Math.round(h*dpr);
      if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height}
      const image=api.visualStage.draw(model,width,height,view.yaw,view.pitch,view.zoom);
      ctx.clearRect(0,0,width,height);
      ctx.drawImage(image,0,0);
    }
    function move(dx=0,dy=0,factor=1) {
      view.yaw-=dx;
      view.pitch=Math.max(-1.53,Math.min(1.53,view.pitch+dy));
      view.zoom=Math.max(.25,Math.min(6,view.zoom*factor));
      next ||= requestAnimationFrame(draw);
    }
    const home=()=>{Object.assign(view,initial);move()};
    canvas.onpointerdown=e=>{
      if(!e.isPrimary || e.button!==0)return;
      drag=[e.clientX,e.clientY];
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor='grabbing';
    };
    canvas.onpointermove=e=>{
      if(!drag||!e.isPrimary)return;
      move((e.clientX-drag[0])*.01,(e.clientY-drag[1])*.01);
      drag=[e.clientX,e.clientY];
    };
    canvas.onlostpointercapture=()=>{drag=null;canvas.style.cursor='grab'};
    canvas.onwheel=e=>{e.preventDefault();move(0,0,Math.exp(-e.deltaY*.0016))};
    canvas.ondblclick=home;
    canvas.onkeydown=e=>{
      const keys={ArrowLeft:[-.18],ArrowRight:[.18],ArrowUp:[0,.18],ArrowDown:[0,-.18],
        '+':[0,0,1.15],'-':[0,0,1/1.15]};
      if(e.key==='Home')home();
      else if(Object.hasOwn(keys,e.key))move(...keys[e.key]);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    draw();
    const observer=new ResizeObserver(()=>move());
    observer.observe(host);
    signal.addEventListener('abort',()=>{
      cancelAnimationFrame(next);
      observer.disconnect();
      canvas.remove();
    },{once:true});
  }

  api.createVisuals=()=>{
    const {visualAssets:assets,visualStage:stage}=api;
    const rows=new WeakMap(), waiting=new Set();
    let active, detail;
    const observer=new IntersectionObserver(entries=>{
      for(const {target,isIntersecting} of entries){
        if(isIntersecting && target.isConnected)waiting.add(target);
        else waiting.delete(target);
      }
      pump();
    });
    async function pump(){
      if(active||detail||!waiting.size)return;
      const el=waiting.values().next().value;
      const row=rows.get(el);
      const {signal}=active=new AbortController();
      let root;
      try{
        let src=await assets.image(row);
        if(!src){
          const path=thumbnailPath(row);
          if(!path)return message(el,t('点击预览大模型','Open large model'));
          await idle();
          if(!waiting.has(el)||signal.aborted||detail)return;
          root=await assets.load(path,signal);
          if(!waiting.has(el)||signal.aborted)return;
          const canvas=stage.draw(stage.frame(root),308,220);
          src=canvas.toDataURL('image/webp',.92);
          void assets.image(row,src);
        }
        if(signal.aborted)return;
        const image=new Image();
        image.alt='';
        image.draggable=false;
        image.style.cssText=fill+'object-fit:contain;pointer-events:none';
        image.src=src;
        el.replaceChildren(image);
      }catch{
        if(!signal.aborted)message(el,t('缩略图不可用','No thumbnail'));
      }finally{
        if(root)stage.release(root);
        // If a card scrolled out during loading, it still needs its observer
        // so re-entering the viewport can enqueue a new attempt.
        if(!signal.aborted&&!detail&&waiting.delete(el))observer.unobserve(el);
        active=null;
        pump();
      }
    }
    function reset(){
      active?.abort();
      observer.disconnect();
      observer.takeRecords();
      waiting.clear();
    }
    function observe(el,row){
      if(row.no_mesh)return message(el,t('没有可预览的网格','No mesh to preview'));
      if(row.missing)return message(el,t('文件缺失','File missing'));
      message(el,'···');
      rows.set(el,row);
      observer.observe(el);
    }
    function closePreview(){
      if(!detail)return;
      detail.abort();
      detail=null;
      pump();
    }
    async function preview(el,row){
      detail?.abort();
      active?.abort();
      const {signal}=detail=new AbortController();
      if(row.no_mesh)return message(el,t('没有可预览的网格','No mesh to preview'));
      if(row.missing)return message(el,t('文件缺失','File missing'));
      message(el,t('正在加载模型…','Loading model…'));
      try{
        const root=await assets.load(row.path,signal,row.online===true);
        signal.addEventListener('abort',()=>stage.release(root),{once:true});
        interactive(el,stage.frame(root),signal);
        return true;
      }catch{
        if(!signal.aborted){
          message(el,t('预览不可用，请检查模型文件','Preview unavailable. Check the model file.'));
          closePreview();
        }
      }
    }
    return {observe,reset,preview,closePreview,thumbnailPath};
  };
})();
