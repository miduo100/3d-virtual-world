/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 * Entry point for the online library. Only search when the drawer is open.
 */
(() => {
  'use strict';
  const api=window.OnlineShelf;
  const {el,icon,button,modal,request,notify,explain,t}=api.ui;
  const version='2.0.0', PER_PAGE=24;
  const providers=Object.create(null);
  const state={started:false,providerId:'polyfork',q:'',cls:'',page:1,total:0,items:[],tab:'single',
    remoteOnly:false,placing:false,importing:false,keyConfigured:false,licenseAck:false};
  let singles,kits,active=false,nav,panel,title,number,singleTab,kitTab,models,scenes,settingsBtn;
  function registerProvider(p){if(p?.id)providers[p.id]=p}
  const getProvider=()=>providers[state.providerId];
  registerProvider({
    id: 'polyfork',
    label: 'Polyfork.dev',
    homepage: 'https://polyfork.dev/',
    license: '免费商用·免署名；禁止再分发文件本体',
    licenseEn: 'Free for commercial use. No attribution required. Do not redistribute the files.',
    corsDirect: true,
    classes: [
      { k: '', t: '全部', en: 'All' },
      { k: 'prop', t: '道具', en: 'Props' },
      { k: 'building', t: '建筑', en: 'Buildings' },
      { k: 'vehicle', t: '载具', en: 'Vehicles' },
      { k: 'character', t: '角色', en: 'Characters' }
    ],
    glbUrl: function (item) {
      return 'https://polyfork.dev/cdn/' + encodeURIComponent(item.id) + '.glb';
    },
    search: async function (opts) {
      var u = new URL('https://polyfork.dev/api/assets');
      u.searchParams.set('free', '1');
      u.searchParams.set('per_page', String(opts.perPage || PER_PAGE));
      u.searchParams.set('page', String(opts.page || 1));
      u.searchParams.set('sort', 'latest');
      if (opts.q) u.searchParams.set('q', String(opts.q).slice(0, 80));
      if (opts.cls) u.searchParams.set('class', String(opts.cls));

      var r = await fetch(u.toString(), { cache:'no-store', signal:opts.signal, credentials:'omit' });
      if (!r.ok) throw new Error('搜索失败 HTTP ' + r.status);
      var j = await r.json();
      var items = (j.assets || []).filter(a=>/^[a-z0-9][a-z0-9-]{2,79}$/i.test(a.id)).map(function (a) {
        return {
          id: a.id,
          title: a.title || a.id,
          thumb: typeof a.thumbnail === 'string' ? a.thumbnail : '',
          tris: a.triangles || 0,
          cls: a.class || '',
          hasRig: !!a.has_rig,
          size: a.size_m || null,
          url: getProvider().glbUrl(a)
        };
      });
      return { total: j.total || items.length, items: items, coverage: j.coverage || null };
    }
  });


  function count(tab,value){if(tab===state.tab)number.textContent=value}
  const actions=api.createActions(state,getProvider);
  async function checkKey(){
    const provider=state.providerId;
    const data=await request('key-status?provider='+encodeURIComponent(provider));
    if(provider===state.providerId)state.keyConfigured=!!data.configured;
    return data;
  }
  function settings(){
    const {d,close}=modal('settings',t('在线模型库设置','Online library settings'));
    const content=el('section','prefs');
    const source=el('select');source.id='fal-provider';
    for(const p of Object.values(providers))source.add(new Option(p.label,p.id));
    source.value=state.providerId;
    const label=el('label','field',t('资产源','Asset source'));label.append(source);
    const licence=el('p','license');
    const remote=el('input');remote.type='checkbox';remote.id='fal-remote-only';remote.checked=state.remoteOnly;
    const option=el('label','option');
    option.append(remote,t('单个模型默认仅远程加入','Use remote links by default for single models'));
    const info=el('p','muted',t('默认入库后放置，已入库的模型会直接复用。远程链接每次加载都会请求第三方服务器。','Models are normally saved and reused locally. Remote links request the provider on every load.'));
    const key=el('input');key.type='password';key.maxLength=200;key.id='fal-key';key.autocomplete='off';
    key.placeholder=t('粘贴新的 API Key','Paste new API key');
    const status=el('p','muted');status.id='fal-key-status';
    const account=el('a','',t('获取密钥 ↗','Create key ↗'));account.target='_blank';account.rel='noopener';account.href='https://polyfork.dev/account';
    const hint=el('p','muted',t('仅整套导入需要密钥，保存后对整个服务器生效。','A key is only required for importing full kits. Changes apply server-wide.'));
    hint.append(' ',account);
    const keyLabel=el('label','field',t('套件 API Key','Kit API key'));keyLabel.htmlFor=key.id;
    const group=el('div','api'),row=el('div','bar');
    const save=button('primary',t('保存密钥','Save key'),'',t('保存密钥','Save key'),async()=>{
      if(!key.value.trim()){key.focus();return}
      save.disabled=source.disabled=close.disabled=true;d.oncancel=e=>e.preventDefault();
      try{
        await request('key','PUT',{provider:state.providerId,key:key.value.trim()});
        key.value='';await update();
        kits.changedKey();
      }catch(e){status.textContent=t('保存失败 · ','Save failed · ')+explain(e)}
      finally{save.disabled=source.disabled=close.disabled=false;d.oncancel=null}
    });
    save.id='fal-key-save';row.append(key,save);
    group.append(keyLabel,hint,row,status);
    async function update(){
      const p=getProvider();
      const link=el('a','',t('官网 ↗','Website ↗'));link.href=p.homepage;link.target='_blank';link.rel='noopener';
      licence.replaceChildren(t(p.license,p.licenseEn||p.license)+' ',link);
      group.hidden=p.id!=='polyfork';
      if(group.hidden)return;
      status.textContent=t('正在检查密钥状态…','Checking key…');
      try{
        const k=await checkKey();
        status.textContent=k.configured?t('已配置','Configured')+(k.fromEnv?t(' · 来自环境变量',' · From environment'):''):t('未配置密钥','No key configured');
      }catch(e){status.textContent=explain(e)}
    }
    source.onchange=()=>{
      state.providerId=source.value;state.cls='';key.value='';update();
      singles.query(state.q,'');kits.reset();
      if(state.tab==='kit')kits.load(true);
    };
    remote.onchange=()=>{state.remoteOnly=remote.checked;singles.render()};
    content.append(label,licence,option,info,group);
    d.append(content);d.showModal();update();
  }
  function tab(next){
    state.tab=next;
    models.hidden=next!=='single';scenes.hidden=next!=='kit';
    singleTab.setAttribute('aria-pressed',!models.hidden);kitTab.setAttribute('aria-pressed',!scenes.hidden);
    if(next==='kit'){kits.load();checkKey().catch(()=>{})}
    else {singles.render();singles.refreshLocal()}
  }
  function localize(){
    const name=t('互联网','Online');
    nav.setAttribute('aria-label',t('互联网免费模型库','Free online models'));
    nav.querySelector('.nav-text').textContent=name;
    nav.querySelector('.nav-tooltip').textContent=nav.getAttribute('aria-label');
    title.textContent=t('在线模型库','Online models');
    singleTab.textContent=t('单个模型','Models');kitTab.textContent=t('成套场景','Scene kits');
    settingsBtn.title=t('资产源、许可与设置','Source, license and settings');
    settingsBtn.setAttribute('aria-label',settingsBtn.title);
    singles?.build();kits?.build();
  }
  function start(){
    if(state.started)return;
    state.started=true;
    try{state.licenseAck=localStorage.getItem('fal_license_acked')==='1'}catch{}
    nav=el('button');nav.type='button';nav.className='nav-item';nav.id='nav-free-assets';
    nav.setAttribute('aria-controls','panel-free-assets');nav.setAttribute('aria-expanded','false');
    const name=el('span'),tip=el('span');
    name.className='nav-text';tip.className='nav-tooltip';tip.setAttribute('aria-hidden','true');
    nav.append(icon('world'),name,tip);
    nav.onclick=()=>window.switchPanel('free-assets');
    document.getElementById('nav-ground').after(nav);
    const drawer=document.getElementById('panel-content');
    panel=el('div');panel.id='panel-free-assets';panel.className='panel-view';
    panel.onkeydown=e=>e.stopPropagation();
    const root=el('div','root'),header=el('header'),tabs=el('div','tabs');
    title=el('h2');number=el('span','count','…');number.id='fal-count';number.setAttribute('aria-live','polite');
    settingsBtn=button('settings-btn','','settings','',settings);
    header.append(icon('world'),title,number,settingsBtn);
    singleTab=el('button','tab');kitTab=el('button','tab');
    singleTab.type=kitTab.type='button';
    singleTab.dataset.tab='single';kitTab.dataset.tab='kit';
    singleTab.onclick=()=>tab('single');kitTab.onclick=()=>tab('kit');
    singleTab.setAttribute('aria-pressed','true');kitTab.setAttribute('aria-pressed','false');
    tabs.append(singleTab,kitTab);
    models=el('section','view');models.id='fal-view-single';scenes=el('section','view');scenes.id='fal-view-kit';scenes.hidden=true;
    root.append(header,tabs,models,scenes);panel.append(root);drawer.append(panel);
    localize();
    const common={state,actions,count,settings,provider:getProvider};
    singles=api.createSingles({...common,host:models});
    kits=api.createKits({...common,host:scenes,singles});
    window.addEventListener('genesis:locale',localize);
    const sync=()=>{
      const next=panel.classList.contains('active')&&!drawer.classList.contains('collapsed');
      if(next===active)return;
      active=next;nav.setAttribute('aria-expanded',next);
      if(!active)return;
      drawer.scrollTop=0;
      if(state.tab==='kit')kits.load();
      else if(!state.loading)singles.query(state.q,state.cls,state.page);
    };
    const observer=new MutationObserver(sync);
    for(const target of [drawer,panel])observer.observe(target,{attributes:true,attributeFilter:['class']});
    sync();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);
  else start();
  window.FreeAssetLibrary={
    version,providers,registerProvider,open:()=>window.switchPanel('free-assets'),
    search:(q,cls)=>singles.query(q||'',cls??state.cls,1,true),
    retry:()=>singles.query(state.q,state.cls,state.page,true),
    openKits:()=>tab('kit'),reloadKits:()=>kits.load(true),openKit:id=>kits.open(id),importKit:()=>kits.importKit(),
    _diag:()=>({version,started:state.started,provider:state.providerId,providers:Object.keys(providers),q:state.q,cls:state.cls,
      page:state.page,total:state.total,items:state.items.length,loading:state.loading,error:state.error,remoteOnly:state.remoteOnly,
      licenseAck:state.licenseAck,localIds:singles?.size(),cacheKeys:singles?.cache.size,...kits?.diag(),keyConfigured:state.keyConfigured,
      navInjected:!!nav,panelInjected:!!panel,panelActive:active})
  };
})();
