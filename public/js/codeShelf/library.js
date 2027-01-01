(() => {
  'use strict';
  const api=window.CodeShelf ||= {};
  api.createLibrary=(host,prepareAuthor)=>{
    const {el,button,icon,t}=window.UploadedLibrary.ui;
    const {load,filter,valid,save,categories,motion}=api.catalog;
    const pageSize=24;
    const state={q:'',category:'all',sort:'recent',type:'all',page:1};
    let rows=[],active=false,list,count,pager,filters,search,grid,compact;
    let current,dialogRequest,busy=false,asList=false;
    const menu=el('div','menu');
    menu.setAttribute('popover','auto');
    menu.addEventListener('keydown',e=>e.stopPropagation());
    document.body.append(menu);
    const plus=(b)=>window.addThreejsCodeBlockToScene(b.id,b.name);
    const report=e=>window.showNotification(e.message,'error');
    function note(message,retry=false){
      const box=el('div','empty');
      box.append(icon('cube'),el('p','',message));
      if(retry)box.append(button('retry',t('重试','Retry'),'',t('重试','Retry'),()=>reload()));
      list.replaceChildren(box);
      pager.replaceChildren();
      count.textContent='…';
    }
    async function reload(offset=list.scrollTop){
      if(!active)return;
      current?.abort();
      const {signal}=current=new AbortController();
      rows=[];
      note(t('正在读取代码库…','Loading blocks…'));
      try{
        const items=await load(signal);
        if(signal.aborted)return;
        rows=items;
        render(offset);
      }catch{
        if(!signal.aborted)note(t('无法读取代码库','Could not load blocks'),true);
      }finally{if(!signal.aborted)current=null}
    }
    async function onPreview(b,data){
      if(!b?.id)return;
      const entry=await save(b,data);
      const row=rows.find(x=>x.id===b.id);
      if(row&&valid(row,entry)){
        row.stats=entry;
        if(active)render(list.scrollTop);
      }
    }
    async function onSave(block,add){
      Object.assign(state,{q:'',category:'all',sort:'updated',type:'all',page:1});
      layout();
      const result=reload(0);
      if(add)await plus(block);
      return result;
    }
    async function open(mode,b){
      if(busy)return;
      busy=true;
      const {signal}=dialogRequest=new AbortController();
      try{
        const [_,block]=await Promise.all([prepareAuthor(),b?fetch('/api/threejs-blocks/'+b.id,{signal,cache:'no-store'})
          .then(async res=>{
            const json=await res.json();
            if(!res.ok||!json.block)throw Error(t('无法读取该代码块，请刷新','Unable to open this block. Try refreshing.'));
            return json.block;
          }):null]);
        if(active&&!signal.aborted)api.openAuthor({block,mode,onPreview,onSave});
      }catch(e){if(!signal.aborted)report(e)}
      finally{busy=false}
    }
    function more(target,b){
      const item=(key,name)=>button('code-'+key,name,'',name,()=>{menu.hidePopover();open(key,b)});
      menu.replaceChildren(item('preview',t('预览效果','Preview')),item('edit',t('编辑代码','Edit code')),
        item('copy',t('复制为新代码','Duplicate')));
      const rect=target.getBoundingClientRect();
      menu.showPopover();
      menu.style.left=Math.max(8,rect.right-menu.offsetWidth)+'px';
      menu.style.top=(rect.bottom+menu.offsetHeight+8>innerHeight?rect.top-menu.offsetHeight-4:rect.bottom+4)+'px';
      menu.firstChild.focus();
    }
    function card(b){
      const preview=()=>open('preview',b);
      const item=el('article','card'),thumb=button('thumb',t('预览','Preview')+' · '+b.name,'','',preview);
      const image=el('div','image');
      const src=b.stats?.cover||b.thumbnail_url;
      const fallback=()=>image.replaceChildren(api.fallback(b),el('span','hint',t('点击预览','Preview')));
      if(src&&/^(?:data:image\/(?:webp|jpeg|png);base64,|https:\/\/|\/(?!\/))/i.test(src)){
        const img=new Image();
        img.alt='';img.loading='lazy';img.referrerPolicy='no-referrer';img.draggable=false;
        img.onerror=fallback;img.src=src;
        image.append(img);
      }else fallback();
      const animated=motion(b);
      const kind=el('span','format',animated?t('动态','Motion'):t('静态','Static'));
      if(!b.stats)kind.title=t('根据代码和标签预判，点击预览检测','Estimated from source and tags. Preview to measure.');
      if(animated)kind.classList.add('cs-motion');
      thumb.append(image,kind);
      thumb.draggable=true;
      thumb.ondragstart=e=>window.onThreejsCodeDragStart(e,b.id,b.name);
      thumb.ondragend=e=>window.onThreejsCodeDragEnd(e);
      const meta=el('div','meta'),caption=button('name',b.name,'',b.name,preview);
      caption.title=[b.name,b.description,...(b.tags||[])].filter(Boolean).join(' · ');
      const info=el('div','metrics');
      const stats=b.stats;
      const hasStats=stats?.faces!=null;
      const measure=hasStats?(stats.faces===0&&stats.particles?stats.particles.toLocaleString('en-US')+t(' 粒子',' points'):
        stats.faces.toLocaleString('en-US')+t(' 面',' tris')):Number(b.code_length).toLocaleString('en-US')+t(' 字符',' chars');
      const mark=icon('triangle');
      if(!hasStats)mark.firstChild.setAttribute('d','M7 6 1 12 7 18M17 6 23 12 17 18M14 3 10 21');
      info.append(mark,el('span','',measure),el('span','uses',t(...categories[b.category])));
      const bottom=el('div','bottom');
      const heavy=stats&&(stats.faces>=50000||stats.calls>=100||stats.particles>=10000||stats.lights>=10);
      const partial=stats?.partial||stats?.invalid;
      const badge=el('span','status',!stats?t('待检测','Unrated'):stats.failed?t('需检查','Check'):heavy?t('注意性能','Heavy'):
        partial?t('部分预览','Partial'):animated?t('动态效果','Motion'):t('轻量','Light'));
      badge.dataset.state=!stats?'unknown':stats.failed?'missing':heavy||partial?'heavy':animated?'lod':'light';
      if(hasStats)badge.title=t('绘制调用 ','Draw calls ')+stats.calls+t(' · 粒子 ',' · Particles ')+stats.particles+t(' · 灯光 ',' · Lights ')+stats.lights;
      const add=button('add',t('加入场景','Add to scene')+' · '+b.name,'plus',t('加入','Add'),async()=>{
        add.disabled=true;
        try{await plus(b)}finally{add.disabled=false}
      });
      bottom.append(badge,add);
      meta.append(caption,info,bottom);
      const actions=button('more',t('更多操作','Actions')+' · '+b.name,'more','',e=>more(e.currentTarget,b));
      item.append(thumb,actions,meta);
      return item;
    }
    function render(offset=0){
      const {items,counts}=filter(rows,state);
      const pages=Math.max(1,Math.ceil(items.length/pageSize));
      state.page=Math.min(pages,Math.max(1,state.page));
      for(const b of filters.children){
        b.setAttribute('aria-pressed',state.category===b.dataset.key);
        b.title=b.textContent+' · '+counts[b.dataset.key];
      }
      const start=(state.page-1)*pageSize;
      if(items.length)list.replaceChildren(...items.slice(start,start+pageSize).map(card));
      else note(rows.length?t('没有匹配的代码，请调整筛选。','No matching blocks. Try another filter.'):t('点击新增代码，创建第一个代码块。','Choose New code to start.'));
      count.textContent=items.length;
      const back=button('back',t('上一页','Previous page'),'left','',()=>{state.page--;render()});
      const next=button('next',t('下一页','Next page'),'right','',()=>{state.page++;render()});
      back.disabled=state.page<=1;next.disabled=state.page>=pages;
      const total=el('span','total',t('共 '+items.length+' 个代码块',items.length+' blocks'));
      total.setAttribute('aria-live','polite');
      pager.replaceChildren(total,back,el('span','',state.page+' / '+pages),next);
      list.scrollTop=offset;
    }
    function change(key,value){
      state[key]=value;
      state.page=1;
      if(!current)render();
    }
    function mode(value){
      asList=value;
      list.classList.toggle('ul-compact',asList);
      grid.setAttribute('aria-pressed',!asList);
      compact.setAttribute('aria-pressed',asList);
    }
    function select(parent,key,title,glyph,options){
      const box=el('label','select'),input=el('select');
      input.setAttribute('aria-label',title);
      for(const [k,text] of Object.entries(options))input.add(new Option(t(...text),k));
      input.value=state[key];
      input.onchange=()=>change(key,input.value);
      box.append(icon(glyph),input,icon('down'));
      parent.append(box);
    }
    function layout(){
      const header=el('header');
      const sign=icon('cube');
      sign.firstChild.setAttribute('d','M7 6 1 12 7 18M17 6 23 12 17 18M14 3 10 21');
      count=el('span','count','…');
      header.append(sign,el('h2','',t('代码库','Code')),count,
        button('primary',t('新增代码','New code'),'plus',t('新增代码','New code'),()=>open('create')));
      const bar=el('div','search'),field=el('label');
      search=el('input');
      search.type='search';search.value=state.q;
      search.placeholder=t('搜索代码名称、描述或标签','Search name, description or tags');
      search.setAttribute('aria-label',search.placeholder);
      search.oninput=search.oncompositionend=e=>{if(!e.isComposing)change('q',search.value)};
      field.append(icon('search'),search);
      bar.append(field,button('refresh',t('刷新代码库','Refresh blocks'),'reload','',()=>reload()));
      filters=el('div','categories');
      for(const key of Object.keys(categories)){
        const name=t(...categories[key]);
        const b=button('category',name,'',name,()=>change('category',key));
        b.dataset.key=key;
        filters.append(b);
      }
      const options=el('div','bar');
      select(options,'sort',t('排序','Sort by'),'sort',{recent:['最新创建','Newest'],updated:['最近修改','Updated'],name:['名称顺序','Name'],faces:['面数从高到低','Most triangles']});
      select(options,'type',t('按类型筛选','Filter type'),'filter',{all:['全部类型','All types'],static:['静态','Static'],motion:['动态','Motion'],untested:['待检测','Unrated']});
      const modes=el('div','modes');
      grid=button('grid',t('网格视图','Grid'),'grid','',()=>mode(false));
      compact=button('list',t('列表视图','List'),'list','',()=>mode(true));
      modes.append(grid,compact);
      options.append(modes);
      list=el('div','results');
      pager=el('footer');
      host.replaceChildren(header,bar,filters,options,list,pager);
      mode(asList);
    }
    layout();
    return {
      open(){active=true;reload()},
      hide(){active=false;current?.abort();dialogRequest?.abort();menu.hidePopover()},
      localize(){layout();if(active)reload()},
      reload
    };
  };
})();
