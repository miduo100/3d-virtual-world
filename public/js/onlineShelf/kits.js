// Only public cover images are requested while browsing kits. Layouts and
// the authenticated import path are requested after explicit user actions.
(() => {
  'use strict';
  const api=window.OnlineShelf ||= {};
  const {t,el,button,icon,request,notify,message,choice,picture,modal,search,explain}=api.ui;

  function emblem(title){
    const sets=[[/castle|medieval|kingdom|fort|village/i,'castle'],[/city|urban|street|town|contemporary/i,'city'],
      [/space|sci-fi|planet|robot/i,'sky'],[/ship|pirate|sea|boat/i,'anchor'],[/car|truck|road/i,'car'],
      [/mountain|tree|island|forest|park/i,'hills']];
    return sets.find(([test])=>test.test(title))?.[1]||'layers';
  }
  function sceneImage(host,kit,large=false,onMissing=()=>{}){
    const sources=[...new Set([large&&kit.poster,kit.thumb,...(kit.coverFallbacks||[])])]
      .filter(url=>/^https:\/\//i.test(url));
    const image=el('img');
    image.alt=kit.title+t(' · 整套场景',' · Complete scene');
    image.loading=large?'eager':'lazy';
    image.decoding='async';image.referrerPolicy='no-referrer';image.draggable=false;
    image.onload=()=>{image.dataset.ready='true'};
    const next=()=>{
      if(sources.length){image.src=sources.shift();return}
      image.remove();onMissing();
    };
    image.onerror=next;
    host.append(image);next();
  }
  function footprint(layout,angle){
    const canvas=el('canvas','plan');canvas.width=560;canvas.height=274;
    canvas.setAttribute('aria-label',t('摆放点俯视图','Top view of placements'));
    const ctx=canvas.getContext('2d'),a=angle*Math.PI/180;
    const points=layout.filter(p=>p?.part!=='_terrain').map(p=>{
      const x=Number(p?.x)||0,z=Number(p?.z)||0;
      return [Math.cos(a)*x+Math.sin(a)*z,Math.cos(a)*z-Math.sin(a)*x,p?.part||p?.key||''];
    });
    if(!points.length)return canvas;
    const xs=points.map(p=>p[0]),zs=points.map(p=>p[1]);
    const x0=Math.min(...xs),x1=Math.max(...xs),z0=Math.min(...zs),z1=Math.max(...zs);
    const ratio=Math.min(516/Math.max(x1-x0,1),230/Math.max(z1-z0,1));
    ctx.fillStyle='#eaf1fb';ctx.fillRect(0,0,560,274);ctx.fillStyle='#d3def3';
    for(let i=0;i<560;i+=28)ctx.fillRect(i,0,1,274);
    for(let i=0;i<274;i+=28)ctx.fillRect(0,i,560,1);
    points.forEach(([x,z,key])=>{
      ctx.fillStyle=/grass|tree|plant|bush|pine|flower/i.test(key)?'#32a286':'#516bd9';
      ctx.beginPath();ctx.arc(280+(x-(x0+x1)/2)*ratio,137+(z-(z0+z1)/2)*ratio,points.length>300?3:5,0,Math.PI*2);ctx.fill();
    });
    return canvas;
  }
  api.createKits=({host,state,actions,count,settings,singles})=>{
    let term='',filter='',sort='default',queryId=0,detailId=0,list=[],loaded=false,loading=false,error='';
    let current,grid,dialog,run,rotation=0,collision=false;
    function build(){
      host.replaceChildren();
      search(host,'fal-kit-q',t('搜索套件名称，如城堡、城市','Find a kit by name'),term,value=>{term=value;render()},()=>load(true));
      const row=el('div','bar');
      row.append(choice('kit-filter',t('套件状态','Kit status'),[
        ['',t('全部套件','All kits')],['ready',t('有布局','With layout')],['partial',t('仅零件','Parts only')],['large',t('大型场景','Large kits')]
      ],filter,v=>{filter=v;render()}),choice('kit-sort',t('套件排序','Sort kits'),[
        ['default',t('默认顺序','Default')],['small',t('摆放点少优先','Fewest placements')],['large',t('摆放点多优先','Most placements')]
      ],sort,v=>{sort=v;render()}));
      grid=el('div','kit-grid');grid.id='fal-kit-grid';host.append(row,grid);
      render();
    }
    async function load(force=false){
      if(!force&&(loaded||loading)){count('kit',loaded?list.length:'…');return}
      const token=++queryId;
      error='';loading=true;render();
      try{
        const r=await request('kits?provider='+encodeURIComponent(state.providerId));
        if(token!==queryId)return;
        list=r.kits||[];loaded=true;
      }catch(e){if(token===queryId){error=explain(e);loaded=false}}
      finally{if(token===queryId){loading=false;render()}}
    }
    function render(){
      count('kit',loading?'…':list.length);
      if(error)return message(grid,error,()=>load(true));
      if(loading)return message(grid,t('正在读取套件…','Loading kits…'));
      const q=api.keyword(term).toLowerCase();
      const results=list.filter(k=>{
        if(![k.title,k.id].some(str=>String(str).toLowerCase().includes(q)))return false;
        if(filter==='ready')return k.placements>0;
        if(filter==='partial')return !k.placements;
        if(filter==='large')return k.placements>=100;
        return true;
      });
      if(sort!=='default')results.sort((a,b)=>(a.placements-b.placements)*(sort==='small'?1:-1));
      if(!results.length)return message(grid,t('没有匹配的套件','No matching kits'));
      grid.replaceChildren(...results.map(k=>{
        const card=button('kit',k.title,'','',()=>open(k.id));
        card.dataset.kit=k.id;
        const visual=el('span','emblem');visual.dataset.kind=emblem(k.title);
        visual.append(icon(visual.dataset.kind));
        sceneImage(visual,k);
        const body=el('span','kit-body');
        const brief=t('零件 '+k.partsPublished+' · 摆放点 '+k.placements,k.partsPublished+' parts · '+k.placements+' placements');
        const badge=el('span','badge',!k.placements?(k.status==='filling-up'?t('搭建中','In progress'):t('仅零件','Parts only')):
          k.placements>=100?t('大型场景','Large kit'):t('有布局','Has layout'));
        badge.dataset.tone=!k.placements?'muted':k.placements>=100?'warn':'light';
        body.append(el('strong','kit-name',k.title),el('span','kit-meta',brief),badge);
        card.append(visual,body,icon('right'));
        return card;
      }));
      grid.scrollTop=0;
    }
    async function open(id){
      if(state.importing)return;
      const ticket=++detailId;
      dialog?.close();current=run=null;
      const selected=list.find(item=>String(item.id)===String(id));
      const {d,close,title}=modal('kit-dialog',selected?.title||t('套件详情','Kit details'));
      d.id='fal-kit-detail';dialog=d;
      d.addEventListener('close',()=>{if(dialog===d){dialog=run=current=null;detailId++}});
      const body=el('section','kit-content');
      message(body,t('正在读取零件与布局…','Loading the parts and layout…'));d.append(body);d.showModal();
      try{
        const reply=await request('kits/'+encodeURIComponent(id)+'?provider='+encodeURIComponent(state.providerId));
        if(ticket!==detailId||!d.open)return;
        const k=current=reply.kit;
        const parts=k.parts||[],layout=k.layout||[],n=layout.length||k.composition?.placements||0;
        const ready=layout.length>0;
        title.textContent=k.title;
        const detail=t(parts.length+' 个零件 · '+n+' 个摆放点',parts.length+' parts · '+n+' placements');
        const counts=el('strong','kit-summary',detail);
        const plan=el('div','plan-wrap');
        const strip=el('div','parts');
        for(const part of parts){
          const thumb=el('span','part');thumb.title=part.title;
          thumb.append(icon('cube'));picture(thumb,part.thumb);strip.append(thumb);
        }
        const heading=el('div','bar'),poster=el('div','kit-poster');
        heading.append(counts);
        body.replaceChildren(heading,poster);
        const showPlan=active=>{
          plan.hidden=!active;poster.hidden=active;
          const label=active?t('整套场景','Scene preview'):t('俯视布局','Top view');
          toggle.textContent=toggle.title=label;toggle.setAttribute('aria-label',label);
        };
        const toggle=button('preview-toggle','','','',()=>showPlan(plan.hidden));
        if(ready){
          heading.append(toggle);
          plan.title=t('每个点代表一次摆放','Each dot represents a placement');
          body.append(plan);
          showPlan(false);
        }
        sceneImage(poster,k,true,()=>{
          poster.hidden=toggle.hidden=true;plan.hidden=false;
        });
        if(parts.length)body.append(el('h3','',t('零件预览','Kit parts')),strip);
        const msg=el('p','muted');msg.id='fal-kit-progress';msg.setAttribute('role','status');
        if(!ready){
          msg.textContent=k.needsKey?(k.hasKey?t('未获取布局，请在设置中检查密钥。','Layout unavailable. Check the key in Settings.'):t('整套导入需要配置密钥。','Set an API key to import the entire kit.')):
            t('该套件暂无布局，暂时无法整套导入。','No layout is available for this kit yet.');
          body.append(msg);
          if(k.needsKey)body.append(button('edit-key',t('打开设置','Settings'),'settings',t('打开设置','Settings'),settings));
          return;
        }
        const pt=actions.dropPoint();
        const note=el('p','notice',t('预计新增 '+n+' 个对象。重复导入会叠加，批量碰撞可能影响性能。',
          'About '+n+' objects. Repeated imports overlap. Collision on many parts may slow the scene.'));
        const position=el('p','muted',t('视角前方 · 落点 ','In front of the camera · ')+[pt.x,pt.y,pt.z].join(' / '));
        const controls=el('div','bar');
        const input=el('input');input.id='fal-kit-rot';input.type='number';input.value=rotation;input.step='any';
        const rotate=el('label','option',t('旋转角度 °','Rotate °'));rotate.append(input);
        const check=el('input');check.type='checkbox';check.id='fal-kit-collision';check.checked=collision;
        const collide=el('label','option');collide.append(check,t('启用碰撞','Collision'));
        const redraw=()=>{rotation=Number(input.value)||0;plan.replaceChildren(footprint(layout,rotation))};
        redraw();input.oninput=()=>{redraw();if(!toggle.hidden)showPlan(true)};check.onchange=()=>{collision=check.checked};
        controls.append(rotate,collide);body.append(position,controls,note,msg);
        const place=t('整套导入','Import kit');
        const start=button('primary',place,'plus',place,()=>run?.());start.id='fal-kit-import';
        const footer=el('footer');footer.append(start);d.append(footer);
        run=async()=>{
          if(state.importing||state.placing||!d.open||!input.reportValidity())return;
          if(!actions.ensureLicenseAck())return;
          const detail=position.textContent+' · '+rotation+'°';
          if(!window.confirm(t('导入「'+k.title+'」？','Import “'+k.title+'”?')+'\n'+detail+'\n'+note.textContent))return;
          state.importing=true;
          close.disabled=start.disabled=input.disabled=check.disabled=true;
          d.oncancel=e=>e.preventDefault();
          msg.textContent=t('正在下载零件并加入世界，请保持页面打开…','Downloading and placing parts. Keep the page open…');
          msg.scrollIntoView({block:'nearest'});
          try{
            const result=await request('import-kit','POST',{provider:state.providerId,id:k.id,...pt,
              rotateDeg:rotation,hasCollision:collision,namePrefix:k.title+' · '});
            msg.textContent=summary(result);
            notify(msg.textContent.split('\n')[0],result.complete===false?'warning':'success');
            void window.refreshUploadedModels?.();void singles.refreshLocal();
            try{await window.loadWorldObjects?.();window.updateRightObjectList?.()}catch{}
            if(result.firstId)setTimeout(()=>actions.focusAndSelect(result.firstId),400);
          }catch(e){
            const first=e.info?.partErrors?.[0];
            msg.textContent=t('导入失败 · ','Import failed · ')+explain(e)+(first?' · '+(first.id||first.key)+' '+explain(first.error):'');
          }finally{
            d.oncancel=null;
            close.disabled=start.disabled=input.disabled=check.disabled=state.importing=false;
            msg.scrollIntoView({block:'nearest'});
          }
        };
      }catch(e){if(ticket===detailId)message(body,explain(e),()=>open(id))}
    }
    function summary(r){
      const parts=r.models||[],reuse=parts.filter(m=>m.reused).length;
      const lines=[t('已新增 '+r.created+' 个对象，复用 '+reuse+'/'+parts.length+' 个零件',
        'Created '+r.created+' objects. Reused '+reuse+'/'+parts.length+' parts.')];
      if(r.groupName)lines.push(t('已编组 · ','Group · ')+r.groupName);
      else if(r.created>=2)lines.push(t('自动编组未完成，可手动编组。','Group manually in the object list.'));
      if(r.hasTerrain)lines.push(t('已包含地形','Terrain included'));
      if(r.skipped?.terrain)lines.push(t('跳过地面 · ','Skipped terrain · ')+r.skipped.terrain);
      if(r.skipped?.noPath)lines.push(t('跳过缺失的摆放点 · ','Skipped placements · ')+r.skipped.noPath);
      if(r.foreignParts?.length)lines.push(t('跨套件零件 · ','Shared parts · ')+r.foreignParts.length);
      if(r.unresolvedKeys?.length)lines.push(t('未匹配 · ','Unmatched · ')+r.unresolvedKeys.slice(0,5).join(', '));
      if(r.partErrors?.length){
        const first=r.partErrors[0];
        lines.push(t('失败零件 · ','Failed parts · ')+r.partErrors.length+' · '+(first.id||first.key)+' '+explain(first.error));
      }
      return lines.join('\n');
    }
    build();
    return {build,load,open,importKit:()=>run?.(),changedKey(){if(current)open(current.id)},
      reset(){loaded=loading=false;queryId++;list=[];dialog?.close()},
      diag:()=>({kitsLoaded:loaded,kits:list.length,kitCurrent:current?.id||null,kitHasLayout:!!current?.layout?.length})};
  };
})();
