(function adminMonsterMap(){
  'use strict';
  const {t,esc,icon,round,pt}=window.MonsterAdmin;
  let chart;
  // 同一套 X/Z 坐标用于概览与选点。在像素空间合并邻近点，保留每个点对应的全部怪物。
  function plot(el,{center,span,points=[],home,path=[],radius=0,select,onClick}){
    const w=el.clientWidth||320,h=el.clientHeight||250;
    const unit=h/(span*2);
    const project=p=>[w/2+(p.x-center.x)*unit,h/2+(p.z-center.z)*unit];
    const back=(x,y)=>({x:round((x-w/2)/unit+center.x),z:round((y-h/2)/unit+center.z)});
    const step=10**Math.floor(Math.log10(60/unit));
    const tick=[1,2,5,10].map(n=>n*step).find(n=>n*unit>34);
    const clusters=[];
    let svg='';
    for(const horizontal of [true,false]){
      const min=horizontal?back(0,0).x:back(0,0).z, max=horizontal?back(w,0).x:back(0,h).z;
      for(let i=Math.ceil(min/tick);i<=Math.floor(max/tick);i++){
        const v=i*tick;
        const [x,y]=project({x:v,z:v});
        svg+=`<path d="${horizontal?`M${x} 0V${h}`:`M0 ${y}H${w}`}" stroke="${i?'#233345':'#43566a'}"/>`;
        if(horizontal?x>28:y<h-26)svg+=`<text x="${horizontal?x+3:5}" y="${horizontal?h-6:y-4}" fill="#8397ad" font-size="10">${round(v)}</text>`;
      }
    }
    if(home){
      const [x,y]=project(home);
      if(radius)svg+=`<circle cx="${x}" cy="${y}" r="${radius*unit}" fill="#49ddb114" stroke="#4decc2" stroke-dasharray="4 3"/>`;
      if(path.length)svg+=`<polyline points="${[home,...path,...(path.length>1?[path[0]]:[])].map(p=>project(p).join(',')).join(' ')}" fill="none" stroke="#7cb6ff" stroke-width="2"/>`;
      svg+=`<circle cx="${x}" cy="${y}" r="8" fill="#50ebbb" stroke="#112c29" stroke-width="3"/><circle cx="${x}" cy="${y}" r="14" fill="none" stroke="#50ebbbaa"/>`;
      for(const [i,p] of path.entries()){
        const [a,b]=project(p),outside=Math.hypot(home.x-p.x,home.z-p.z)>radius+.0001;
        svg+=`<circle cx="${a}" cy="${b}" r="10" fill="${outside?'#ff9a75':'#82baff'}"/><text x="${a}" y="${b+4}" text-anchor="middle" font-size="11" font-weight="bold" fill="#08111f">${i+1}</text>`;
      }
    }
    const buckets=new Map();
    const chosen=select&&points.find(m=>m.id===select);
    // 局部视图优先把标记放在选中项的坐标，避免邻近点让标记偏离中心。
    for(const m of chosen?[chosen,...points.filter(m=>m!==chosen)]:points){
      const [x,y]=project(m.spawn_position);
      if(x<0||y<0||x>w||y>h)continue;
      if(home){
        svg+=`<circle cx="${x}" cy="${y}" r="3.5" fill="#ffbc6fbb"/>`;
        continue;
      }
      // 相邻格子的点也可能压住彼此，按显示间距聚合，保证每个标记可点。
      const col=Math.floor(x/28),line=Math.floor(y/28);
      let node;
      for(let i=col-1;i<=col+1&&!node;i++)for(let j=line-1;j<=line+1&&!node;j++){
        node=buckets.get(i+':'+j)?.find(c=>Math.hypot(c.x-x,c.y-y)<28);
      }
      if(!node){
        node={x,y,ids:[],title:pt(m.spawn_position),nearby:false};
        const key=col+':'+line;
        if(!buckets.has(key))buckets.set(key,[]);
        buckets.get(key).push(node);clusters.push(node);
      }
      node.ids.push(m.id);
      node.nearby ||= node.title!==pt(m.spawn_position);
    }
    el.innerHTML=`<svg width="100%" height="100%" aria-hidden="true">${svg}</svg>`+clusters.map(({x,y,ids,title,nearby},idx)=>{
      if(nearby)title+=t(' 附近',' nearby');
      return (
      `<button type="button" class="ma-node ${ids.length>1?'many':''} ${ids.includes(select)?'chosen':''}" data-node="${idx}" title="${esc(title)} · ${ids.length}" aria-label="${t('筛选出生点','Show location')} ${esc(title)}" style="left:${Math.max(15,Math.min(w-15,x))}px;top:${Math.max(15,Math.min(h-15,y))}px">${ids.length>1?ids.length:''}</button>`);
    }).join('');
    el.onclick=e=>{
      const b=e.target.closest('[data-node]'),rect=el.getBoundingClientRect();
      if(b)return onClick(clusters[b.dataset.node].ids);
      if(home)onClick(back(e.clientX-rect.left,e.clientY-rect.top));
    };
  }
  function overview(el,rows,id,onClick){
    if(!chart||chart.el!==el){
      chart?.observer.disconnect();
      const observer=new ResizeObserver(()=>render());
      chart={el,observer,full:false};
      observer.observe(el);
    }
    if(chart.id!==id)chart.full=false;
    Object.assign(chart,{rows,id,onClick});render();
  }
  function render(){
    const {el,rows,id,onClick,full}=chart;
    const selected=rows.find(m=>m.id===id);
    let center=selected?.spawn_position||{x:0,z:0},span=14;
    if(full||!selected){
      center={x:0,z:0};
      for(const m of rows)span=Math.max(span,Math.abs(m.spawn_position.x)*1.25,Math.abs(m.spawn_position.z)*1.25);
    }
    el.innerHTML=`<div class="ma-plot"></div><div class="ma-axis">X → &nbsp; Z ↓ &nbsp; · &nbsp; ${full||!selected?t('全图','World'):t('选中点附近','Local')}</div>`;
    plot(el.firstChild,{center,span,points:rows,select:id,onClick});
    const btn=el.parentNode.querySelector('[data-ma=fit]');
    btn.textContent=full?t('局部','Local'):t('全图','Fit all');
    btn.disabled=!selected;
  }
  function attach(el,onPoint){
    let center=null,span=15,config;
    el.innerHTML=`<div class="ma-plot"></div><div class="ma-zoom">
      <button type="button" data-z="in" aria-label="${t('放大','Zoom in')}">＋</button>
      <button type="button" data-z="out" aria-label="${t('缩小','Zoom out')}">−</button>
      <button type="button" data-z="origin" title="${t('世界原点','World origin')}">0</button>
      <button type="button" data-z="home" aria-label="${t('回到出生点','Center on spawn')}">${icon('focus')}</button></div>`;
    const canvas=el.firstChild;
    const draw=()=>{if(config&&canvas.clientWidth)plot(canvas,{...config,center,span,onClick:onPoint})};
    const resize=new ResizeObserver(draw);
    resize.observe(canvas);
    el.querySelector('.ma-zoom').onclick=e=>{
      const command=e.target.closest('button')?.dataset.z;
      if(command==='home'){center=config.home;span=Math.max(6,config.radius*1.25||20)}
      if(command==='origin'){center={x:0,z:0};span=85}
      if(command==='in'||command==='out')span=Math.min(2000000,Math.max(1,span*(command==='in' ? .5 : 2)));
      draw();
    };
    return {
      update(next,focus){
        config=next;
        if(!center||focus){center=next.home;span=Math.max(6,next.radius*1.25||20)}
        draw();
      },
      dispose(){resize.disconnect()}
    };
  }
  window.MonsterMap={overview,fit(){chart.full=!chart.full;render()},attach};
})();
