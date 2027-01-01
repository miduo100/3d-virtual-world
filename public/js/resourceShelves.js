(() => {
  'use strict';
  const t=window.adminText,uploads=window.UploadedLibrary;
  const assets=new Map();
  function fetchModule(file){
    if(assets.has(file))return assets.get(file);
    const css=file.endsWith('.css');
    const request=new Promise((resolve,reject)=>{
      const tag=document.createElement(css?'link':'script');
      tag.onload=resolve;
      tag.onerror=()=>{
        tag.remove();assets.delete(file);
        reject(Error(t('资源加载失败，请重试','Could not load the file. Retry')+' · '+file));
      };
      if(css){tag.href='/css/'+file+(file==='onlineShelf.css'?'?v=2':'?v=1');tag.rel='stylesheet'}
      else {tag.async=false;tag.src='/js/'+file+(file.includes('?')?'':'?v=1')}
      document.head.append(tag);
    });
    assets.set(file,request);
    return request;
  }
  const modules=files=>Promise.all(files.map(fetchModule));
  const author=()=>modules(['codeAuthor.css','threejsInputAdapter.js?v=2',
    'codeShelf/preview.js?v=2','codeShelf/author.js?v=2']);
  const host=document.getElementById('code-shelf');
  const panel=document.getElementById('panel-threejs-code'),drawer=document.getElementById('panel-content');
  const nav=document.getElementById('nav-threejs-code');
  let active=false,library,loading;
  async function init(){
    host.textContent=t('正在加载代码库…','Loading code library…');
    try{
      await uploads.loadUI();
      await modules(['codeShelf.css','codeShelf/catalog.js','codeShelf/art.js','codeShelf/library.js']);
      library=window.CodeShelf.createLibrary(host,author);
      if(active)library.open();
    }catch(e){
      const retry=document.createElement('button');
      retry.textContent=e.message;
      retry.onclick=()=>{loading=init()};
      host.replaceChildren(retry);
    }finally{loading=null}
  }
  function sync(){
    const visible=panel.classList.contains('active')&&!drawer.classList.contains('collapsed');
    if(visible===active)return;
    active=visible;
    nav.setAttribute('aria-expanded',active);
    if(!active)return library?.hide();
    drawer.scrollTop=0;
    if(library)library.open();
    else loading ||= init();
  }
  nav.setAttribute('role','button');
  nav.setAttribute('aria-controls',panel.id);
  nav.setAttribute('aria-expanded','false');
  nav.tabIndex=0;
  nav.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();e.stopPropagation();nav.click()}};
  panel.onkeydown=e=>e.stopPropagation();
  const observer=new MutationObserver(sync);
  for(const el of [drawer,panel])observer.observe(el,{attributes:true,attributeFilter:['class']});
  sync();
  window.addEventListener('genesis:locale',()=>library?.localize());
  window.loadThreejsCodeBlocks=()=>library?.reload();

  async function online(){
    try{
      await Promise.all([uploads.loadUI(),modules(['onlineShelf.css','onlineDetail.css'])]);
      await modules(['onlineShelf/ui.js','onlineShelf/actions.js','onlineShelf/singles.js','onlineShelf/kits.js?v=2','onlineShelf/detail.js']);
      await fetchModule('freeAssetLibrary.js?v=7');
    }catch(e){
      console.error('[OnlineShelf]',e);
      const retry=document.createElement('button');
      retry.type='button';retry.className='nav-item';
      retry.textContent=t('在线重试','Retry');
      retry.title=e.message;
      retry.onclick=()=>{retry.remove();online()};
      document.getElementById('nav-ground').after(retry);
    }
  }
  online();
})();
