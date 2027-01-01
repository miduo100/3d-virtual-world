// Load the library only on the first visit to the uploads drawer.
(() => {
  'use strict';
  const api = window.UploadedLibrary ||= {};
  const panel = document.getElementById('panel-models');
  const drawer = document.getElementById('panel-content');
  const host = document.getElementById('uploaded-library');
  const modules = new Map();
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    const css = file.endsWith('.css');
    const ready = new Promise((resolve,reject) => {
      const el = document.createElement(css?'link':'script');
      el.onload = resolve;
      el.onerror = () => { el.remove(); modules.delete(file); reject(Error(file)); };
      if (css) { el.rel='stylesheet'; el.href='/css/'+file+'?v=2'; }
      else el.src='/js/uploadedLibrary/'+file+'.js?v=2';
      document.head.append(el);
    });
    modules.set(file,ready);
    return ready;
  }
  // The three drawers share visual controls, one WebGL stage and a single loader.
  api.loadUI=(withPreview=false)=>Promise.all(['ui','uploadedLibrary.css','uploadedDetails.css',
    ...(withPreview?['visualAssets','visualStage','visuals']:[])].map(load));
  let visible=false, library, pending;
  async function start() {
    host.textContent=window.adminText('正在加载模型库…','Loading library…');
    try {
      await Promise.all(['uploadedLibrary.css','uploadedLibraryImport.css','uploadedDetails.css',
        'import','visualAssets','visualStage','visuals','ui','details','library'].map(load));
      library=api.createLibrary(host);
      if (visible) library.open();
    } catch (e) {
      console.error('[UploadedLibrary]',e);
      const retry=document.createElement('button');
      retry.textContent=window.adminText('加载失败，点击重试','Unable to load. Retry');
      retry.onclick=()=>{pending=start()};
      host.replaceChildren(retry);
    } finally { pending=null; }
  }
  function sync() {
    const next=panel.classList.contains('active')&&!drawer.classList.contains('collapsed');
    if (next===visible) return;
    visible=next;
    if (!next) return library?.hide();
    drawer.scrollTop=0;
    if (library) library.open();
    else pending ||= start();
  }
  api.placed=path=>library?.placed(path);
  // uploadMetaDialog.js updates metadata after the initial upload.
  window.refreshUploadedModels=()=>library?.refresh();
  window.addEventListener('genesis:locale',()=>library?.localize());
  panel.addEventListener('keydown',e=>e.stopPropagation());
  const observer=new MutationObserver(sync);
  for (const target of [drawer,panel]) observer.observe(target,{attributes:true,attributeFilter:['class']});
  sync();
})();
