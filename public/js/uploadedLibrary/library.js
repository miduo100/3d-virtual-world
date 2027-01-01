(() => {
  'use strict';
  const api=window.UploadedLibrary ||= {};
  api.createLibrary=host=>{
    const {t,el,icon,button,title,format,faces,categories,states,sorts,badge,advice}=api.ui;
    const visuals=api.createVisuals();
    const state={page:1,pageSize:24,sort:'recent',performance:'all',category:'all',q:''};
    let active=false, pending, timer, savedScroll=0, compact=false;
    let search, list, pager, count, filters, performance, sort, grid, rows;
    const adding=new Set();
    const details=api.createDetails({visuals,refresh:()=>reload(true),add});
    const importer=api.createImport({onUploaded(){
      Object.assign(state,{page:1,sort:'recent',performance:'all',category:'all',q:''});
      savedScroll=0;
      layout();
      return reload(true);
    }});
    const categoryName=k=>t(...categories[k]);
    function markMode(value){
      compact=value;
      grid.setAttribute('aria-pressed',!value);
      rows.setAttribute('aria-pressed',value);
      list.classList.toggle('ul-compact',value);
    }
    function select(parent,label,glyph,key,options){
      const box=el('label','select');
      const input=el('select');
      input.setAttribute('aria-label',label);
      for(const [k,text] of Object.entries(options))input.add(new Option(t(...text),k));
      input.value=state[key];
      input.onchange=()=>change(key,input.value);
      box.append(icon(glyph),input,icon('down'));
      parent.append(box);
      return input;
    }
    function layout(){
      const header=el('header');
      count=el('span','count','…');
      header.append(icon('cube'),el('h2','',t('模型库','Models')),count,
        button('primary',t('导入模型','Import models'),'plus',t('导入','Import'),importer.open));
      const tools=el('div','search'),field=el('label');
      search=el('input');
      search.type='search';
      search.placeholder=t('搜索模型、标签或路径','Search models, tags or paths');
      search.setAttribute('aria-label',search.placeholder);
      search.maxLength=160;
      search.value=state.q;
      const query=()=>change('q',search.value.trim());
      search.oninput=search.oncompositionend=e=>{
        clearTimeout(timer);
        if(!e.isComposing)timer=setTimeout(query,240);
      };
      search.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter')query()};
      field.append(icon('search'),search);
      tools.append(field,button('refresh',t('刷新模型库','Refresh library'),'reload','',()=>reload(true)));
      filters=el('div','categories');
      for(const k of Object.keys(categories)){
        const b=button('category',categoryName(k),'',categoryName(k),()=>change('category',k));
        b.dataset.key=k;
        filters.append(b);
      }
      const bar=el('div','bar');
      sort=select(bar,t('排序','Sort by'),'sort','sort',sorts);
      performance=select(bar,t('按性能筛选','Filter by performance'),'filter','performance',states);
      grid=button('grid',t('网格视图','Grid view'),'grid','',()=>markMode(false));
      rows=button('rows',t('列表视图','List view'),'list','',()=>markMode(true));
      const modes=el('div','modes');
      modes.append(grid,rows);
      bar.append(modes);
      list=el('div','results');
      list.setAttribute('aria-label',t('已上传模型','Uploaded models'));
      list.setAttribute('role','region');
      pager=el('footer');
      markMode(compact);
      host.replaceChildren(header,tools,filters,bar,list,pager);
    }
    function change(key,value){
      state[key]=value;
      state.q=search.value.trim();
      state.page=1;
      savedScroll=0;
      reload();
    }
    function page(data){
      const pages=Math.max(1,Math.ceil(data.total/data.pageSize));
      const go=n=>{
        n=Math.min(pages,Math.max(1,Math.trunc(+n)||1));
        if(n===state.page)return;
        state.page=n;
        savedScroll=0;
        reload();
      };
      const back=button('back',t('上一页','Previous page'),'left','',()=>go(state.page-1));
      const next=button('next',t('下一页','Next page'),'right','',()=>go(state.page+1));
      back.disabled=state.page<=1;
      next.disabled=state.page>=pages;
      const jump=el('input');
      jump.type='number';
      jump.min=1;
      jump.max=pages;
      jump.value=state.page;
      jump.setAttribute('aria-label',t('跳转页码','Page number'));
      jump.onkeydown=e=>{if(e.key==='Enter')go(jump.value)};
      jump.onchange=()=>go(jump.value);
      jump.onblur=()=>{jump.value=state.page};
      const total=el('span','total',t('共 '+data.total+' 个模型',data.total+' models'));
      total.setAttribute('aria-live','polite');
      pager.replaceChildren(total,back,jump,el('span','','/ '+pages),next);
    }
    async function add(row){
      if(row.missing||row.no_mesh||adding.has(row.id))return;
      adding.add(row.id);
      try{await window.addUploadedModelToScene(row.path,title(row))}
      finally{adding.delete(row.id)}
    }
    function card(row){
      const name=title(row), item=el('article','card');
      const thumb=button('thumb',t('预览','Preview')+' · '+name,'','',()=>details.open(row));
      const image=el('div','image');
      thumb.append(image,el('span','format',format(row)+(row.has_lod&&row.performance!=='lod'?' · LOD':'')));
      if(!row.missing&&!row.no_mesh){
        thumb.draggable=true;
        thumb.ondragstart=e=>window.onModelDragStart(e,row.path,name);
        thumb.ondragend=e=>window.onModelDragEnd(e);
      }
      const more=button('more',t('更多操作','Actions')+' · '+name,'more','',e=>details.more(e.currentTarget,row));
      const meta=el('div','meta');
      const caption=button('name',name,'',name,()=>details.open(row));
      const metrics=el('div','metrics');
      const uses=el('span','uses',row.usage_count?t('已用 '+row.usage_count,'Used '+row.usage_count):t('未使用','Unused'));
      uses.title=t('场景使用次数','Scene placements');
      const measure=el('span','',row.faces>=100000?
        t(+(row.faces/10000).toFixed(1)+' 万面',Intl.NumberFormat('en',{notation:'compact'}).format(row.faces)+' tris'):faces(row.faces));
      measure.title=faces(row.faces);
      metrics.append(icon('triangle'),measure,uses);
      const bottom=el('div','bottom');
      const label=badge(row);
      label.title=advice(row);
      const join=button('add',t('加入场景','Add to scene')+' · '+name,'plus',t('加入','Add'),()=>add(row));
      join.disabled=!!(row.missing||row.no_mesh);
      bottom.append(label,join);
      meta.append(caption,metrics,bottom);
      item.append(thumb,more,meta);
      visuals.observe(image,row);
      return item;
    }
    function note(text,retry){
      const box=el('div','empty');
      box.append(icon('cube'),el('p','',text));
      if(retry)box.append(button('refresh',t('重试','Retry'),'',t('重试','Retry'),()=>reload(true)));
      list.replaceChildren(box);
    }
    function render(data){
      state.page=data.page;
      uploadedModels=data.models;
      count.textContent=data.total;
      for(const b of filters.children)b.title=categoryName(b.dataset.key)+' · '+data.counts.categories[b.dataset.key];
      for(const option of performance.options){
        const key=option.value;
        option.textContent=t(...states[key])+(key==='all'?'':' · '+data.counts.performance[key]);
      }
      if(data.total)list.replaceChildren(...data.models.map(card));
      else note(t('没有匹配的模型，请调整搜索或筛选条件。','No matches. Try another filter or search.'));
      list.scrollTop=savedScroll;
      page(data);
    }
    async function reload(fresh=false){
      clearTimeout(timer);
      pending?.abort();
      if(!active)return;
      const {signal}=pending=new AbortController();
      visuals.reset();
      for(const b of filters.children)b.setAttribute('aria-pressed',b.dataset.key===state.category);
      const params=new URLSearchParams(state);
      if(fresh)params.set('refresh','1');
      const offset=savedScroll;
      pager.replaceChildren();
      note(t('正在读取模型信息…','Loading models…'));
      try{
        const res=await fetch('/api/uploaded-models/library?'+params,{signal,cache:'no-store'});
        if(!res.ok)throw Error('HTTP '+res.status);
        const data=await res.json();
        if(signal.aborted)return;
        savedScroll=offset;
        render(data);
      }catch(e){
        if(!signal.aborted){
          console.error('[UploadedLibrary]',e);
          note(t('模型库加载失败','Unable to load models'),true);
        }
      }
    }
    layout();
    return {
      open(){active=true;reload()},
      hide(){
        active=false;
        savedScroll=list.scrollTop;
        clearTimeout(timer);
        pending?.abort();
        visuals.reset();
        details.hide();
      },
      placed(path){
        if(active&&uploadedModels.some(r=>r.path===path)){savedScroll=list.scrollTop;reload()}
      },
      refresh(){savedScroll=list.scrollTop;return reload(true)},
      localize(){
        details.hide();
        importer.localize();
        layout();
        reload();
      }
    };
  };
})();
