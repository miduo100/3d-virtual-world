// Keep the editor light until the generated models drawer is first opened.
(() => {
  'use strict';
  const api = window.EditorGeometry ||= {};
  const t = window.adminText;
  const drawer = document.getElementById('panel-content');
  const nav = document.createElement('button');
  const panel = document.createElement('section');
  const cube = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 8v10l9 5 9-5v-6M3 8l9 5 5-3m-5 3v10M19 1l1.2 3.8L24 6l-3.8 1.2L19 11l-1.2-3.8L14 6l3.8-1.2z"/></svg>';
  nav.id='nav-generated';
  nav.type='button';
  nav.className='nav-item';
  nav.setAttribute('aria-controls','panel-generated');
  nav.setAttribute('aria-expanded','false');
  nav.innerHTML=cube+'<span class="nav-text"></span><span class="nav-tooltip" aria-hidden="true"></span>';
  nav.onclick=()=>window.switchPanel('generated');
  document.getElementById('nav-models').after(nav);
  panel.id='panel-generated';
  panel.className='panel-view';
  panel.innerHTML=`<h2>${cube}<span></span></h2>
    <div class="eg-tabs"><button type="button" aria-pressed="true"></button><button type="button" aria-pressed="false"></button></div>
    <div class="eg-loading" role="status"></div>
    <div class="eg-library" hidden></div><div id="geometry-studio" hidden></div>
    <div class="eg-hint"></div>`;
  drawer.append(panel);
  const [browse,create]=panel.querySelectorAll('.eg-tabs button');
  const libraryHost=panel.querySelector('.eg-library');
  const host=panel.querySelector('#geometry-studio');
  const message=panel.querySelector('.eg-loading');
  const login=document.createElement('a');
  login.href='/admin_login.html';
  login.target='_blank';
  login.rel='noopener';
  login.hidden=true;
  login.style.cssText='font-size:13px;text-align:center;color:#304fc9;font-weight:600';
  panel.querySelector('.eg-hint').before(login);
  panel.addEventListener('keydown',e=>e.stopPropagation());
  function labels(){
    login.textContent=t('重新登录后台 ↗','Sign in again ↗');
    const label=t('生成模型','Generated models');
    nav.setAttribute('aria-label',label);
    nav.querySelector('.nav-text').textContent=t('生成模型','Generate');
    nav.querySelector('.nav-tooltip').textContent=t('使用已生成的模型或创建新样式','Browse saved models or create a design');
    panel.querySelector('h2 span').textContent=label;
    browse.textContent=t('已生成','Saved models');
    create.textContent=t('新建样式','New design');
    panel.querySelector('.eg-hint').textContent=t('加入后自动保存到场景，可拖动调整位置。','Added objects are saved to the scene. Drag to reposition.');
  }
  labels();
  function style(file){
    const el = document.createElement('link');
    el.rel='stylesheet';
    el.href='/css/'+file+'.css?v=3';
    document.head.append(el);
  }
  style('geometryStudio');
  style('editorGeometry');
  const scripts=new Map();
  function load(file){
    if(scripts.has(file))return scripts.get(file);
    const el=document.createElement('script');
    const ready=new Promise((resolve,reject)=>{
      el.onload=resolve;
      el.onerror=()=>{el.remove();scripts.delete(file);reject(Error(t('模块加载失败','Module load failed')))};
      el.src='/js/'+file+'.js?v=5';
      document.head.append(el);
    });
    scripts.set(file,ready);
    return ready;
  }
  let active=false, designing=false, library, controller, loading, catalog, inspection, dirty=false;
  function generator(){
    if(!controller) controller=window.GeometryStudio.start(host,catalog,{
      place:api.place, notify:window.showNotification,
      onSaved(){dirty=true;if(active&&!designing)refresh()}
    });
    return controller;
  }
  function refresh(){
    library.refresh(dirty);
    dirty=false;
  }
  function render(){
    if(!active||!library)return;
    message.hidden=true;
    libraryHost.hidden=designing;
    host.hidden=!designing;
    if(designing){
      library.suspend();
      generator();
    }else refresh();
  }
  async function init(){
    await Promise.all(['geometryStudio/studio','editorGeometry/place','editorGeometry/library'].map(load));
    const studio=window.GeometryStudio;
    studio.onUnauthorized=()=>{login.hidden=false};
    catalog=await studio.prepare();
    library=api.createLibrary(libraryHost,{
      t, templateName:studio.templateName, onPlace:api.place,
      async onInspect(row){
        inspection?.abort();
        const {signal}=inspection=new AbortController();
        try {
          const {building}=await studio.request(row.id,null,signal);
          if(signal.aborted)return;
          const data=building.geometry_data;
          if(!data?.components?.length)throw Error(t('此模型没有可预览的几何部件','No geometry to preview'));
          if(![1,2].includes(data.studioVersion)){
            return studio.inspectStandalone(building,data.components,api.place);
          }
          if(await generator().inspect(row.id,building) && active)choose(true);
        }catch(err){if(!signal.aborted)window.showNotification(err.message,'error')}
      }
    });
  }
  function choose(next){
    inspection?.abort();
    designing=next;
    browse.setAttribute('aria-pressed',!next);
    create.setAttribute('aria-pressed',next);
    if(library)return render();
    if(loading)return;
    if(!scripts.size)style('editorGeometryLibrary');
    message.textContent=t('正在加载模型…','Loading models…');
    loading=init().then(render).catch(err=>{
      loading=null;
      const retry=document.createElement('button');
      retry.textContent=t('重试','Retry');
      retry.onclick=()=>choose(designing);
      message.replaceChildren(err.message,' ',retry);
    });
  }
  browse.onclick=()=>choose(false);
  create.onclick=()=>choose(true);
  function update(){
    const visible=panel.classList.contains('active')&&!drawer.classList.contains('collapsed');
    if(active===visible)return;
    active=visible;
    nav.setAttribute('aria-expanded',active);
    if(active){
      drawer.scrollTop=0;
      choose(designing);
    }else {
      inspection?.abort();
      library?.suspend();
    }
  }
  const observer=new MutationObserver(update);
  for(const el of [drawer,panel])observer.observe(el,{attributes:true,attributeFilter:['class']});
  // Signing in in a separate tab keeps the world and the draft intact. Never replay a write.
  window.addEventListener('storage',event=>{
    if(event.key!=='adminToken'||!event.newValue||login.hidden)return;
    login.hidden=true;
    if(!library)return;
    if(active&&!designing)refresh();
    host.querySelector('.gs-status [data-do="retry"]')?.click();
  });
  new MutationObserver(()=>{if(!drawer.classList.contains('collapsed') && (active || drawer.querySelector(':is(#panel-models,#panel-threejs-code,#panel-free-assets).active')))window.onWindowResize()})
    .observe(document.getElementById('right-scene-panel'),{attributes:true,attributeFilter:['class']});
  window.addEventListener('genesis:locale',()=>{
    labels();
    controller?.localize();
    if(active&&!designing&&library)refresh();
  });
})();
