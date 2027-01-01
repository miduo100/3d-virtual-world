// Polyfork paginates remotely. Sorting and status filters explicitly apply
// to one page so "local" never pretends to enumerate the external catalogue.
(() => {
  'use strict';
  const api=window.OnlineShelf ||= {};
  const {t,el,button,icon,fmtSize,picture,search,choice,message,explain}=api.ui;
  const terms={
    树木:'tree',树:'tree',松树:'pine',树林:'forest',森林:'forest',草:'grass',草地:'grass',花:'flower',花草:'flower',植物:'plant',盆栽:'plant',
    建筑:'building',大楼:'tower',房子:'house',房屋:'house',住宅:'house',高楼:'tower',城市:'city',商铺:'shop',商店:'shop',塔楼:'tower',塔:'tower',学校:'school',
    城堡:'castle',村庄:'village',中世纪:'medieval',桥:'bridge',桥梁:'bridge',寺庙:'temple',门:'door',窗:'window',围墙:'wall',道路:'road',街道:'street',
    汽车:'car',跑车:'sports car',车:'car',卡车:'truck',货车:'truck',出租车:'taxi',火车:'train',自行车:'bike',摩托车:'motorcycle',飞机:'plane',船:'boat',轮船:'ship',
    角色:'character',人物:'person',男:'male',女:'female',动物:'animal',猫:'cat',狗:'dog',马:'horse',恐龙:'dinosaur',鸟:'bird',鱼:'fish',
    家具:'furniture',椅子:'chair',桌子:'table',沙发:'sofa',长椅:'bench',凳子:'stool',床:'bed',柜子:'cabinet',书架:'bookshelf',灯:'lamp',路灯:'street lamp',
    喷泉:'fountain',公园:'park',石头:'rock',山:'mountain',雪:'snow',太空:'space',宇宙:'space',木头:'wood',木箱:'crate',箱子:'box',灯塔:'lighthouse',
    北京:'beijing',上海:'shanghai',香港:'hong kong',纽约:'new york',东京:'tokyo',首尔:'seoul',巴黎:'paris',伦敦:'london'
  };
  api.keyword=q=>q.trim().split(/\s+/).map(x=>Object.hasOwn(terms,x)?terms[x]:x).join(' ');
  const pageSize=24;
  api.createSingles=({host,state,actions,provider,count})=>{
    const cache=new Map();
    let seq=0,lookup=0,requestController,timer,sort='recent',filter='all',compact=false;
    let input,grid,stats,chips,pager,sorter,status,rows,tiles;
    let matching=new Map(),localError=false,checking=false;

    function build(){
      const offset=grid?.scrollTop||0;
      host.replaceChildren();
      input=search(host,'fal-q',t('搜索模型，如树木、汽车或 house','Search trees, cars or houses'),state.q,
        (value,now)=>{
          clearTimeout(timer);
          if(now)return query(value);
          timer=setTimeout(()=>query(value),310);
        },()=>query(input.value,state.cls,state.page,true));
      chips=el('div','chips');chips.id='fal-chips';
      const bar=el('div','bar'),modes=el('div','modes');
      sorter=choice('sort',t('本页排序','Sort this page'),[
        ['recent',t('最新发布','Newest')],['light',t('本页面数少','Page · Fewest tris')],
        ['heavy',t('本页面数多','Page · Most tris')],['name',t('本页名称','Page · Name')]
      ],sort,k=>{sort=k;render()});
      status=choice('status',t('本页状态筛选','Filter this page'),[
        ['all',t('全部状态','All states')],['local',t('本页已入库','Page · Saved')],
        ['new',t('本页未入库','Page · Unsaved')],['rig',t('本页含骨骼','Page · Rigged')],
        ['heavy',t('本页高面数','Page · Detailed')]
      ],filter,k=>{filter=k;render()});
      tiles=button('view',t('网格视图','Grid view'),'grid','',()=>mode(false));
      rows=button('view',t('列表视图','List view'),'list','',()=>mode(true));
      modes.append(tiles,rows);bar.append(sorter,status,modes);
      stats=el('div','notice');
      grid=el('div','grid');grid.id='fal-grid';pager=el('footer','pager');
      host.append(chips,bar,stats,grid,pager);
      mode(compact);categories();render(offset);
    }
    function mode(value){
      compact=value;grid.classList.toggle('fal-rows',value);
      tiles.setAttribute('aria-pressed',!value);rows.setAttribute('aria-pressed',value);
    }
    function categories(){
      const classes=provider().classes||[{k:'',t:'全部',en:'All'}];
      chips.replaceChildren(...classes.map(c=>{
        const title=t(c.t,c.en||c.t);
        const b=button('chip',title,'',title,()=>query(input.value,c.k));
        b.dataset.cls=c.k;b.setAttribute('aria-pressed',c.k===state.cls);
        return b;
      }));
    }
    async function refreshLocal(){
      const ticket=++lookup;
      if(!state.items.length)return;
      checking=true;localError=false;
      const map=await actions.localRecords(state.items.map(it=>it.id)).catch(()=>null);
      if(ticket!==lookup)return;
      checking=false;
      localError=!map;matching=map||new Map();
      render(grid.scrollTop);
    }
    async function query(q=state.q,cls=state.cls,page=1,force=false){
      clearTimeout(timer);requestController?.abort();
      const ticket=++seq;lookup++;
      const p=provider(),normalized=api.keyword(q);
      const key=JSON.stringify([p.id,normalized,cls,page]);
      input.value=q;
      const previous=cache.get(key);
      const cached=!force&&previous&&Date.now()-previous.at<300000;
      Object.assign(state,{q,cls,page,loading:true,error:null,total:0,items:[]});
      matching.clear();localError=checking=false;
      categories();render();
      try{
        requestController=new AbortController();
        const result=cached?previous:await p.search({q:normalized,cls,page,perPage:pageSize,signal:requestController.signal});
        if(ticket!==seq)return;
        if(!cached){
          cache.set(key,{...result,at:Date.now()});
          if(cache.size>60)cache.delete(cache.keys().next().value);
        }
        state.total=result.total||result.items.length;
        state.items=result.items.map(it=>({...it,url:p.glbUrl(it)}));
      }catch(e){
        if(ticket!==seq)return;
        state.error=explain(e);
      }
      state.loading=false;
      const refresh=refreshLocal();
      render();
      await refresh;
    }
    function pagination(shown){
      const pages=Math.max(1,Math.ceil(state.total/pageSize));
      const go=num=>{
        const next=Math.min(pages,Math.max(1,Math.trunc(Number(num))||1));
        if(next!==state.page)query(state.q,state.cls,next);
      };
      const back=button('back',t('上一页','Previous page'),'left','',()=>go(state.page-1));
      const next=button('next',t('下一页','Next page'),'right','',()=>go(state.page+1));
      back.id='fal-prev';next.id='fal-next';back.disabled=state.page===1;next.disabled=state.page>=pages;
      const jump=el('input');jump.id='fal-pageinfo';jump.type='number';
      jump.min=1;jump.max=pages;jump.value=state.page;
      jump.setAttribute('aria-label',t('跳转页码','Page number'));
      jump.onkeydown=e=>{if(e.key==='Enter')go(jump.value)};
      jump.onchange=()=>go(jump.value);jump.onblur=()=>{jump.value=state.page};
      const label=filter==='all'?t('共 '+state.total+' 个模型',state.total+' models'):t('本页 '+shown+' 个',shown+' on page');
      pager.replaceChildren(el('span','total',label),back,jump,el('span','','/ '+pages),next);
    }
    function render(offset=0){
      count('single',state.loading?'…':state.total);
      pager.replaceChildren();stats.replaceChildren();stats.hidden=true;
      if(state.error)return message(grid,state.error,()=>query(state.q,state.cls,state.page,true));
      if(state.loading)return message(grid,t('正在读取在线模型…','Loading online assets…'));
      const term=api.keyword(state.q),notes=[];
      if(term!==state.q.trim())notes.push(t('匹配 ','Matched ')+term);
      if(state.remoteOnly)notes.push(t('仅远程加入','Remote placement'));
      if(localError)notes.push(t('入库状态暂不可用','Saved status unavailable'));
      if(notes.length){stats.hidden=false;stats.textContent=notes.join(' · ');stats.title=stats.textContent}
      const byLocal=['local','new'].includes(filter);
      const list=state.items.filter(it=>{
        if(byLocal)return !checking&&!localError&&matching.has(String(it.id))===(filter==='local');
        if(filter==='rig')return it.hasRig;
        if(filter==='heavy')return it.tris>=50000;
        return true;
      });
      if(sort==='name')list.sort((a,b)=>a.title.localeCompare(b.title));
      if(sort==='heavy')list.sort((a,b)=>b.tris-a.tris);
      if(sort==='light')list.sort((a,b)=>(a.tris||Infinity)-(b.tris||Infinity));
      pagination(list.length);
      if(!state.items.length)return message(grid,t('未找到模型，请更换关键词或分类。','No models found. Try another search.'));
      if(byLocal&&checking)return message(grid,t('正在核对入库状态…','Checking local copies…'));
      if(byLocal&&localError)return message(grid,t('入库状态暂不可用','Saved status unavailable'),refreshLocal);
      if(!list.length)return message(grid,t('本页没有匹配项，可翻页或更改筛选。','No matches on this page. Try another page or filter.'));
      grid.replaceChildren(...list.map(card));
      grid.scrollTop=offset;
    }
    function card(item) {
      const entry=el('article','card'),source=state.providerId;
      entry.dataset.id=item.id;
      const local=matching.get(String(item.id))||null;
      const run=async action=>{
        entry.classList.add('fal-busy');join.disabled=true;
        try{return await actions.execute(item,action,source,file=>{
          if(state.items.includes(item)){lookup++;checking=false;matching.set(String(item.id),file);render(grid.scrollTop)}
          void refreshLocal();
        })}
        finally{entry.classList.remove('fal-busy');join.disabled=false}
      };
      const open=()=>api.openDetail({item,local,run,remoteOnly:state.remoteOnly});
      const image=button('thumb',t('预览 · ','Preview · ')+item.title,'cube','',open);
      picture(image,item.thumb);
      if(local)image.append(el('span','local',t('已入库','Saved')));
      if(item.hasRig)image.append(el('span','rig',t('骨骼','Rig')));
      const body=el('div','body');
      const title=button('name',item.title,'',item.title,open);
      const marks=el('div','metrics');
      const n=Number(item.tris);
      const tri=n?n.toLocaleString('en-US')+t(' 面',' tris'):t('面数未知','Unrated');
      marks.append(icon('triangle'),el('span','',tri));
      const size=el('span','size',fmtSize(item.size));size.title=size.textContent;
      const badge=el('span','badge',!n?t('待检测','Unrated'):n<50000?t('轻量','Light'):t('注意性能','High detail'));
      badge.dataset.tone=!n?'muted':n>=50000?'warn':'light';
      const tail=el('div','tail');
      const hint=state.remoteOnly?t('远程加入','Place remotely'):local?t('加入场景','Place model'):t('入库并加入','Save and place');
      const join=button('join',hint+' · '+item.title,'plus',state.remoteOnly?t('远程','Link'):t('加入','Add'),()=>run(state.remoteOnly?'remote':'add'));
      tail.append(badge,join);body.append(title,marks,size,tail);entry.append(image,body);
      return entry;
    }
    build();
    return {build,query,refreshLocal,render:()=>render(grid.scrollTop),cache,size:()=>matching.size};
  };
})();
