(function adminMonsters(){
  'use strict';
  const $=id=>document.getElementById(id);
  const t=(zh,en)=>window.i18n?.getCurrentLocale?.()?.startsWith('en') ? en : zh;
  const poolName=raw=>window.i18n.content('rewardPool',raw);
  const esc=v=>String(v??'').replace(/[<>"'&]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const shapes=['slime','goblin','golem','ghost','spider','boss'];
  const label=type=>window.i18n?.t('adminWorld.geometry'+type[0].toUpperCase()+type.slice(1))||type;
  const num=n=>Number(n||0).toLocaleString();
  const round=n=>Math.round(Number(n||0)*10)/10;
  const pt=p=>`${round(p?.x)}, ${round(p?.z)}`;
  const state=m=>m.runtime_status||(m.is_active?'alive':'dead');
  const stateLabels=()=>({alive:t('在场','Active'),dead:t('死亡','Dead'),respawning:t('重生中','Respawning'),waiting:t('待出现','Scheduled'),ended:t('已结束','Ended'),disabled:t('已暂停','Paused')});
  const modes=()=>({fixed:t('固定','Fixed'),random:t('随机游荡','Roam'),patrol:t('路线巡逻','Patrol')});
  const mode=m=>m.motion_enabled?m.patrol_mode:'fixed';
  const pal=k=>window.MonsterVisuals?.palette[k]||'#44ff88';
  const safeColor=(c,k)=>/^#[\da-f]{6}$/i.test(c)?c:pal(k);
  const symbols={
    plus:'M12 5v14M5 12h14',refresh:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
    find:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
    edit:'M15 5l4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z',
    pin:'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0M14 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    close:'M6 6l12 12M6 18L18 6',check:'M4 12l5 5L20 6',back:'M15 5l-7 7 7 7',next:'M9 5l7 7-7 7',
    timer:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
    gift:'M4 11v10h16V11M2 7h20v4H2zM12 7v14M12 7C5 7 4 2 7 2c3 0 5 5 5 5s2-5 5-5c3 0 2 5-5 5',
    map:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16M15 5v16',
    focus:'M12 2v5m0 10v5M2 12h5m10 0h5M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
    play:'M7 4l13 8-13 8z',pause:'M8 5v14M16 5v14',copy:'M9 9h12v12H9zM5 15H3V3h12v2',
    trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'
  };
  const icon=k=>`<svg class="ma-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" aria-hidden="true"><path d="${symbols[k]}"/></svg>`;
  const data={rows:[],zone:'',offset:0,overlaps:new Map()};
  const endpoint='/api/monster/';
  async function request(url,method='GET',body){
    const res=await fetch(url,{method,cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    const json=await res.json();
    if(!res.ok) throw Error(json.error||json.message||`HTTP ${res.status}`);
    return json;
  }
  // 只保留有限张 2D 缩略图。列表、侧栏和弹窗共用一个 WebGL 上下文。
  let renderer,ready,unavailable=false;
  const thumbs=new Map();
  async function paint(scope){
    const nodes=Array.from(scope.querySelectorAll('canvas[data-shape]'));
    if(!nodes.length||unavailable) return;
    try{
      if(!window.THREE?.WebGLRenderer) await (ready||=window._waitForTHREE());
      if(!renderer){
        renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});
        renderer.setSize(360,360,false);
        renderer.domElement.addEventListener('webglcontextlost',()=>{renderer=null;thumbs.clear()});
      }
      for(const el of nodes){
        if(!el.isConnected) continue;
        const type=el.dataset.shape, color=safeColor(el.dataset.tint,type), size=el.width;
        const key=type+color+size;
        if(el.dataset.drawn===key)continue;
        if(!thumbs.has(key)){
          const cv=document.createElement('canvas');
          cv.width=cv.height=size;
          renderer.setSize(size,size,false);
          MonsterVisuals.preview(renderer,type,color);
          cv.getContext('2d').drawImage(renderer.domElement,0,0);
          if(thumbs.size>=48) thumbs.delete(thumbs.keys().next().value);
          thumbs.set(key,cv);
        }
        const ctx=el.getContext('2d');
        ctx.clearRect(0,0,size,size);ctx.drawImage(thumbs.get(key),0,0);
        el.dataset.drawn=key;
        el.hidden=false;
      }
      scope.classList.add('ma-rendered');
    }catch(err){unavailable=true;console.warn('[Monsters] Preview unavailable',err)}
  }
  const picture=(k,c,size=96)=>`<canvas aria-hidden="true" data-shape="${esc(k)}" data-tint="${safeColor(c,k)}" width="${size}" height="${size}"></canvas>`;
  const pill=m=>`<span class="ma-pill ${state(m)}">${stateLabels()[state(m)]}</span>`;
  const when=m=>m.schedule_mode==='daily'?`${t('每天','Daily')} ${m.daily_start}–${m.daily_end}`:m.schedule_mode==='window'?t('指定时段','Time window'):t('常驻','Always');
  const area=$('monsters-content'), limit=10;
  let lang='',page=1,filter='all',selected='',cluster=null,seq=0,menu=null,timer,found=[];
  const tags=()=>({all:t('全部','All'),alive:t('在场','Active'),waiting:t('待出现','Upcoming'),dead:t('死亡','Dead'),disabled:t('已暂停','Paused'),ended:t('已结束','Ended')});
  function mount(){
    lang=t('zh','en');
    area.innerHTML=`
    <header class="ma-top"><h2>${t('怪物管理','Monsters')} <small id="ma-total"></small></h2>
      <span class="ma-stamp" id="ma-stamp"></span>
      <button id="ma-reload">${icon('refresh')}${t('刷新','Refresh')}</button>
      <button class="ma-primary" id="ma-new">${icon('plus')}${t('新建怪物','Add monster')}</button>
    </header>
    <div class="ma-workspace">
      <section class="ma-block ma-list">
        <div class="ma-filters" id="ma-filters"></div>
        <div class="ma-tools">
          <label class="ma-search">${icon('find')}<input type="search" id="ma-query" placeholder="${t('搜索名称、编号或奖池','Name, ID or pool')}" aria-label="${t('搜索怪物','Search monsters')}"></label>
          <select id="ma-shape" aria-label="${t('外形','Appearance')}"><option value="">${t('全部外形','All appearances')}</option>${shapes.map(k=>`<option value="${k}">${label(k)}</option>`).join('')}</select>
          <select id="ma-extra" aria-label="${t('筛选条件','Filter')}"><option value="">${t('全部配置','All settings')}</option>
          <option value="drop">${t('已绑奖池','With rewards')}</option><option value="none">${t('未绑奖池','No rewards')}</option>
          <option value="overlap">${t('出生点重叠','Shared spawn')}</option><option value="timed">${t('限时活动','Timed')}</option>
          <option value="moving">${t('可移动','Moving')}</option></select>
          <button id="ma-reset" class="ma-link">${t('重置','Reset')}</button>
        </div>
        <div id="ma-cluster" hidden></div>
        <div id="ma-rows"></div>
        <footer class="ma-pages" id="ma-pages"></footer>
      </section>
      <aside class="ma-context">
        <section class="ma-block ma-chart">
          <header>${icon('map')} ${t('出生点分布','Spawn locations')} <button data-ma="fit" class="ma-link">${t('全图','Fit all')}</button></header>
          <div id="ma-distribution"></div>
          <button id="ma-overlap" class="ma-link"></button>
        </section>
        <section class="ma-block" id="ma-detail"></section>
      </aside>
    </div>`;
    $('ma-new').onclick=()=>window.showMonsterModal();
    $('ma-reload').onclick=()=>load();
    $('ma-reset').onclick=reset;
    $('ma-query').oninput=$('ma-shape').onchange=$('ma-extra').onchange=()=>{page=1;draw()};
    $('ma-overlap').onclick=()=>{reset();$('ma-extra').value='overlap';draw()};
  }
  function reset(focusId){
    $('ma-query').value=$('ma-shape').value=$('ma-extra').value='';
    page=1;filter='all';cluster=null;
    if(typeof focusId==='string'){selected=focusId;return}
    draw();
  }
  function list(){
    const q=$('ma-query').value.trim().toLowerCase(), shape=$('ma-shape').value, extra=$('ma-extra').value;
    return data.rows.filter(m=>{
      if(cluster&&!cluster.includes(m.id))return false;
      if(q&&![m.monster_type,m.id,m.pool_name,poolName(m.pool_name)].some(v=>v?.toLowerCase().includes(q)))return false;
      if(shape&&shape!==m.geometry_type)return false;
      if(extra==='overlap')return data.overlaps.get(pt(m.spawn_position))>1;
      if(extra==='moving')return mode(m)!=='fixed';
      if(extra==='timed')return m.schedule_mode!=='always';
      if(extra==='drop')return !!m.drop_pool_id;
      return extra!=='none'||!m.drop_pool_id;
    });
  }
  const group=m=>state(m)==='respawning'?'dead':state(m);
  function bindMap(ids){
    $('ma-query').value=$('ma-shape').value=$('ma-extra').value='';
    cluster=ids;selected=ids[0];page=1;filter='all';draw();
    if(innerWidth<1050) area.scrollIntoView({block:'start'});
  }
  function draw(){
    closeMenu();
    const visible=list(), counts={};
    for(const m of visible) counts[group(m)]=(counts[group(m)]||0)+1;
    $('ma-total').textContent=data.rows.length;
    $('ma-filters').innerHTML=Object.entries(tags()).map(([key,text])=>`<button data-filter="${key}" aria-pressed="${key===filter}">${text} <b>${key==='all'?visible.length:counts[key]||0}</b></button>`).join('');
    $('ma-cluster').hidden=!cluster;
    if(cluster)$('ma-cluster').innerHTML=`<button data-ma="unpin">${icon('pin')}${t('已选地图位置','Map selection')} · ${cluster.length} ${icon('close')}</button>`;
    found=filter==='all'?visible:visible.filter(m=>group(m)===filter);
    const pages=Math.max(1,Math.ceil(found.length/limit));
    page=Math.min(pages,Math.max(1,page));
    const rows=found.slice((page-1)*limit,page*limit);
    if(!rows.some(m=>m.id===selected)) selected=rows[0]?.id;
    $('ma-rows').innerHTML=rows.length?`<div class="ma-row ma-head"><span>${t('怪物 / 编号','Monster / ID')}</span><span>${t('状态 / 生命值','Status / HP')}</span><span>${t('出生点 / 行为','Spawn / Movement')}</span><span>${t('出现 / 重生','Schedule / Respawn')}</span><span>${t('掉落奖励','Rewards')}</span><span>${t('操作','Actions')}</span></div>${rows.map(row).join('')}`:
      `<div class="ma-empty">${t('暂无符合条件的怪物','No matching monsters')} <button data-ma="clear">${t('清除筛选','Clear filters')}</button></div>`;
    $('ma-pages').innerHTML=`<span>${t('共','Total')} ${found.length} ${t('只','')}</span><button data-ma="prev" aria-label="${t('上一页','Previous')}" ${page===1?'disabled':''}>${icon('back')}</button><b>${page} / ${pages}</b><button data-ma="next" aria-label="${t('下一页','Next')}" ${page===pages?'disabled':''}>${icon('next')}</button>`;
    const collisions=[...data.overlaps.values()].filter(x=>x>1);
    $('ma-overlap').textContent=collisions.length?t(`${collisions.length} 处重叠 · 查看 ${collisions.reduce((a,b)=>a+b,0)} 只怪物 →`,`${collisions.length} shared locations · View →`):t('出生点无重叠','No shared locations');
    $('ma-overlap').disabled=!collisions.length;
    detail();
    paint($('ma-rows'));
  }
  function row(m){
    const ratio=Math.max(0,Math.min(100,100*m.health/m.max_health));
    const id=esc(m.id), pos=pt(m.spawn_position), count=data.overlaps.get(pos), k=m.geometry_type||'slime';
    return `<div class="ma-row ma-item" data-id="${id}" aria-current="${selected===m.id}">
      <button class="ma-who" data-ma="focus"><span class="ma-thumb" style="--tint:${safeColor(m.geometry_color,k)}">${picture(k,m.geometry_color)}</span>
      <span><strong title="${esc(m.monster_type)}">${esc(m.monster_type)}</strong><small>Lv.${m.level} · #${id.slice(0,6)}</small></span></button>
      <div>${pill(m)}<small>${num(m.health)} / ${num(m.max_health)}</small><div class="ma-hp"><i style="width:${ratio}%"></i></div></div>
      <div><strong class="ma-coords">${pos} ${count>1?`<em title="${t('共用出生点','Shared spawn')}">×${count}</em>`:''}</strong><small>${modes()[mode(m)]}${mode(m)!=='fixed'?' · '+m.move_range+' m':''}</small></div>
      <div><strong>${esc(when(m))}</strong><small>${m.respawn_seconds?`${m.respawn_seconds}s ${t('重生','respawn')}`:t('不重生','No respawn')}</small></div>
      <div>${m.drop_pool_id?`<strong title="${esc(poolName(m.pool_name))}">${esc(poolName(m.pool_name)||'—')}</strong><small class="${Number(m.pool_remaining)?'':'ma-warn'}">${Math.round(m.drop_rate*100)}% · ${t('余','Stock ')}${num(m.pool_remaining)}</small>`:`<small>${t('未绑定','No pool')}</small>`}</div>
      <div class="ma-actions"><button data-ma="edit">${icon('edit')}${t('编辑','Edit')}</button><button data-ma="more" aria-label="${t('更多操作','More actions')}">•••</button></div></div>`;
  }
  function detail(){
    const m=found.find(m=>m.id===selected), box=$('ma-detail');
    area.querySelectorAll('.ma-item').forEach(el=>el.setAttribute('aria-current',String(el.dataset.id===selected)));
    window.MonsterMap.overview($('ma-distribution'),data.rows,selected,bindMap);
    box.hidden=!m;if(!m)return;
    const disabled=state(m)==='disabled', refreshable=['dead','respawning'].includes(state(m));
    const time=m.next_spawn_at||m.activity_ends_at;
    box.innerHTML=`<div class="ma-bio" style="--tint:${safeColor(m.geometry_color,m.geometry_type)}">${picture(m.geometry_type,m.geometry_color,192)}
      <div><strong>${esc(m.monster_type)}</strong><small>${esc(label(m.geometry_type||'slime'))} · Lv.${m.level}</small>${pill(m)}</div></div>
      <dl>${[[t('当前坐标 X, Z','Current X, Z'),pt(m.current_position||m.spawn_position)],
        [t('攻击 / 防御','ATK / DEF'),num(m.attack_power)+' / '+num(m.defense)],
        [t('击杀经验','XP'),num(m.reward_exp)],
        ...(time?[[m.next_spawn_at?t('下次出现','Next spawn'):t('本场结束','Ends'),new Date(time).toLocaleString()]]:[])
      ].map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      <div class="ma-metrics">${[[m.kill_count,t('被击杀','Kills')],[m.drop_count,t('掉落','Drops')],[m.picked_count,t('已领取','Claimed')]].map(([a,b])=>`<span><b>${num(a)}</b>${b}</span>`).join('')}</div>
      <footer class="ma-actions"><button data-ma="toggle">${icon(disabled?'play':'pause')}${disabled?t('恢复','Resume'):t('暂停','Pause')}</button>
      <button data-ma="${refreshable?'revive':'clone'}">${refreshable?icon('refresh')+t('立即重生','Respawn'):icon('copy')+t('复制新建','Duplicate')}</button></footer>`;
    paint(box);
  }
  function closeMenu(){menu?.remove();menu=null}
  function more(btn,m){
    closeMenu();
    const rect=btn.getBoundingClientRect();
    menu=document.createElement('div'); menu.className='ma ma-menu';
    const entries=[['toggle',m.enabled?'pause':'play',m.enabled?t('暂停','Pause'):t('恢复','Resume')],['clone','copy',t('复制新建','Duplicate')]];
    if(['dead','respawning'].includes(state(m)))entries.push(['revive','refresh',t('立即重生','Respawn')]);
    entries.push(['remove','trash',t('删除','Delete')]);
    menu.innerHTML=entries.map(([k,ic,label])=>`<button data-ma="${k}">${icon(ic)}${label}</button>`).join('');
    document.body.append(menu);
    menu.style.left=Math.max(4,rect.right-menu.offsetWidth)+'px';
    menu.style.top=(rect.bottom+menu.offsetHeight+4<innerHeight?rect.bottom+4:rect.top-menu.offsetHeight-4)+'px';
    menu.onclick=e=>{const k=e.target.closest('button')?.dataset.ma;if(k){closeMenu();action(k,m)}};
    menu.querySelector('button').focus();
  }
  document.addEventListener('pointerdown',e=>{if(!menu?.contains(e.target))closeMenu()});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenu()});
  window.addEventListener('scroll',closeMenu,true);
  window.addEventListener('resize',closeMenu);
  let writing=false;
  async function action(k,m){
    if(!m||writing)return;
    if(k==='edit'||k==='clone')return window.MonsterEditor.open(m,k==='clone');
    const title={toggle:m.enabled?t('暂停并移出场景','Pause and hide'):t('恢复','Resume'),remove:t('永久删除','Delete permanently'),revive:t('立即满血重生','Respawn at full health')}[k];
    if(!title||!confirm(`${title}「${m.monster_type}」#${m.id.slice(0,6)} ?`))return;
    writing=true;
    try{
      const url=endpoint+encodeURIComponent(m.id);
      if(k==='remove')await request(url,'DELETE');
      if(k==='revive')await request(url+'/respawn','POST',{});
      if(k==='toggle')await request(url,'PUT',{enabled:!m.enabled});
      showToast(t('已更新','Updated'));await load();
    }catch(err){showToast(err.message,'error')}finally{writing=false}
  }
  area.addEventListener('click',e=>{
    const btn=e.target.closest('button'), row=e.target.closest('.ma-item');
    if(btn?.dataset.filter){filter=btn.dataset.filter;page=1;draw();return}
    const k=btn?.dataset.ma;
    if(k==='clear')return reset();
    if(k==='unpin'){cluster=null;draw();return}
    if(k==='fit')return window.MonsterMap.fit();
    if(k==='prev'||k==='next'){page+=k==='prev'?-1:1;draw();return}
    if(!row&&!k)return;
    const id=row?.dataset.id||selected, m=data.rows.find(r=>r.id===id);
    if(row&&selected!==id){selected=id;detail()}
    if(k==='more')return more(btn,m);
    if(k&&m)action(k,m);
  });
  async function load(quiet=false){
    if(lang!==t('zh','en'))mount();
    const token=++seq;
    clearTimeout(timer);
    if(!quiet)$('ma-reload').disabled=true;
    try{
      const json=await request(endpoint);
      if(seq!==token)return;
      data.rows=json.monsters||[];
      data.zone=json.timeZone;
      data.offset=Date.parse(json.serverTime)-Date.now()||0;
      data.overlaps.clear();
      for(const m of data.rows){
        const p=pt(m.spawn_position);data.overlaps.set(p,(data.overlaps.get(p)||0)+1);
      }
      $('ma-stamp').textContent=t('更新于 ','Updated ')+new Date().toLocaleTimeString();
      draw();
    }catch(err){
      if(!quiet)showToast(err.message,'error');
      $('ma-stamp').textContent=t('更新失败，请刷新','Refresh failed');
    }finally{
      if(seq===token){
        $('ma-reload').disabled=false;
        timer=setTimeout(function refresh(){
          if(!area.getClientRects().length)return;
          if(document.hidden||menu||$('monsterModal').open||writing){timer=setTimeout(refresh,5000);return}
          load(true);
        },15000);
      }
    }
  }
  window.MonsterAdmin={t,esc,data,icon,shapes,label,mode,modes,request,pal,safeColor,picture,paint,pt,load,endpoint,round,reset};
  window.loadMonsters=()=>load();
  window.showMonsterModal=window.showSpawnMonsterModal=()=>window.MonsterEditor.open();
})();
