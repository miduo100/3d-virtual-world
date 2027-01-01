(function(){
  'use strict';
  const $=s=>document.querySelector(s),grid=$('.grid'),sheet=$('.sheet'),$btn=s=>$('#'+s);
  const print=new URLSearchParams(location.search).has('sheet');
  if(print)document.body.classList.add('print');
  const icons={
    pause:'M8 5v14 M16 5v14', play:'M7 4l13 8L7 20z',next:'M9 5l7 7-7 7',prev:'M15 5l-7 7 7 7',
    close:'M5 5l14 14M19 5 5 19',expand:'M14 4h6v6m0-6-7.5 7.5M10 20H4v-6m0 6 7-7',
    hand:'M7.6 13 4 6.7c-.9-1.7 1.5-3 2.5-1.4L10 11 6.6 4.5c-.9-1.8 1.6-3.1 2.6-1.3l3.5 6.5-2.5-5c-.9-1.8 1.7-3.2 2.6-1.5l3.2 6-1.1-2.8c-.6-1.6 1.7-2.5 2.5-1l3 6.8c2.8 7.2-6.6 13.1-12 7.9l-5.6-6c-1-1.3.5-3.2 2-2l3.3 2.3M20 2l2 3M6 22l-4-4'
  };
  function icon(name){return '<svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><path d="'+icons[name]+'"/></svg>'}
  function button(id,ic,txt=''){$btn(id).innerHTML=icon(ic)+txt}
  function fail(msg){$('#problem').hidden=false;$('#problem').textContent=msg}
  if(!window.THREE||!window.NpcStudio)return fail('未能加载角色资源，请刷新页面。');
  const T=window.THREE;
  let renderer;
  try{renderer=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:false})}
  catch(error){return fail('3D 预览需要支持 WebGL 2 的浏览器，请开启硬件加速后重试。')}
  renderer.setClearColor(0,0);renderer.outputColorSpace=T.SRGBColorSpace;
  let selected=-1,clock=print ? 0.42:0,paused=print||matchMedia('(prefers-reduced-motion: reduce)').matches;
  let spin=false,speaking=false,dirty=true;
  button('prev','prev');button('next','next');button('close','close','返回图鉴');button('all','hand','一起打招呼');
  function pause(next){
    paused=next;dirty=true;const label=paused?'播放动作':'暂停动作';
    button('freeze',paused?'play':'pause',label);$btn('freeze').setAttribute('aria-label',label);
  }
  pause(paused);
  const lightRig=new T.Group();
  lightRig.add(new T.HemisphereLight(0xfff9f0,0xffdfda,1.72));
  function sun(hex,power,x,y,z){const a=new T.DirectionalLight(hex,power);a.position.set(x,y,z);lightRig.add(a)}
  sun(0xfff3e1,2.19,-3,5,3.8);sun(0xc8ddff,.77,4,1.25,2);sun(0xfff8df,2.32,1.8,4,-4);
  const lightCanvas=document.createElement('canvas');lightCanvas.width=lightCanvas.height=128;
  const ctx=lightCanvas.getContext('2d'),fade=ctx.createRadialGradient(64,64,1,64,64,64);
  fade.addColorStop(0,'#311a28a3');fade.addColorStop(.38,'#371e3255');fade.addColorStop(1,'#37264100');
  ctx.fillStyle=fade;ctx.fillRect(0,0,128,128);
  const tex=new T.CanvasTexture(lightCanvas);tex.colorSpace=T.SRGBColorSpace;
  const yaw=[-.22,.18,-.24,-.30,.17,.22], two=Math.PI*2;
  const stamp=i=>String(i+1).padStart(2,'0');
  const actors=NpcStudio.list.map((data,i)=>{
    const npc=NpcStudio.create(T,data.id),scene=new T.Scene(),pivot=new T.Group();
    npc.animate(.43,0,0);pivot.add(npc.root);
    const bb=new T.Box3().setFromObject(npc.root,true);
    const card=document.createElement('article');card.className='card';
    card.style.setProperty('--tint',data.tint);card.style.setProperty('--accent',data.ink);
    card.innerHTML='<button type="button" class="stage" aria-label="放大查看'+data.name+'，'+data.role+'"></button><span class="number">'+stamp(i)+'</span><span class="expand">'+icon('expand')+'</span><span class="tag"><strong>'+data.name+'</strong><small>'+data.role+'</small></span>';
    const stage=card.querySelector('button'),canvas=document.createElement('canvas');canvas.className='canvas';stage.append(canvas);grid.append(card);
    const camera=new T.OrthographicCamera(-1,1,1,-1,.1,20);
    const shadow=new T.Mesh(new T.PlaneGeometry(1.94,1.24),new T.MeshBasicMaterial({map:tex,transparent:true,opacity:i===2 ? 0.46:.63,depthWrite:false}));
    shadow.rotation.x=-Math.PI/2;shadow.position.y=-.003;scene.add(shadow,pivot,lightRig.clone());
    if(i!==2)for(const x of [-.15,.15]){
      const contact=shadow.clone();contact.scale.set(.3,.48,1);contact.position.set(x,0,.03);scene.add(contact);
    }
    const inst={i,stage,canvas,ctx:canvas.getContext('2d'),npc,scene,card,camera,pivot,height:bb.max.y,yaw:yaw[i],welcome:-9};
    drag(stage,()=>inst);return inst;
  });
  function draw(a){
    const details=selected>=0;
    const {canvas,stage,ctx,npc,scene,camera,pivot,height,i}=a;
    const el=details?sheet.querySelector('.stage'):stage;
    const w=el.clientWidth,h=el.clientHeight;if(!(w&&h))return;
    const ratio=Math.min(2.1,devicePixelRatio*(print?1.25:1.14));
    const W=Math.round(w*ratio),H=Math.round(h*ratio);
    if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H}
    if(renderer.domElement.width!==W||renderer.domElement.height!==H) renderer.setSize(W,H,false);
    const compact=!details&&w<248;
    const half=Math.max(height*(compact ? 0.674:details ? 0.61:.606),h/w*(i===2||i===4 ? 0.932:.877));
    const aim=height*.49-(compact ? 0.096:0);
    const dx=!details&&!compact?-.058:0;
    camera.position.set(dx,aim+1.63,8.7);camera.lookAt(dx,aim,0);
    camera.left=-half*w/h;camera.right=half*w/h;camera.top=half;camera.bottom=-half;camera.updateProjectionMatrix();
    pivot.rotation.y=a.yaw;
    const t=clock+i*.367;
    const greet=(clock-a.welcome)/2.4;
    npc.animate(t,greet>0&&greet<1?greet:0,speaking&&details ? 0.55-.31*Math.cos(clock*18)-.14*Math.cos(clock*27):0);
    renderer.render(scene,camera);ctx.clearRect(0,0,W,H);ctx.drawImage(renderer.domElement,0,0);
  }
  let last=performance.now(),painted=0;
  function frame(now){
    const dt=Math.min(.085,(now-last)/1000);last=now;
    if(!paused){clock+=dt;if(selected>=0&&spin)actors[selected].yaw+=dt*1.1}
    if(dirty||(!paused&&now-painted>=(selected<0?32:15))){
      if(selected>=0)draw(actors[selected]);else actors.forEach(draw);
      painted=now;dirty=false;
    }
    requestAnimationFrame(frame);
  }
  function turning(v){spin=v;$btn('turn').setAttribute('aria-pressed',String(v));dirty=true}
  function talk(v){speaking=v;$btn('talk').setAttribute('aria-pressed',String(v));dirty=true}
  function open(i){
    const prior=selected;
    if(prior>=0)actors[prior].stage.append(actors[prior].canvas);
    selected=i;dirty=true;turning(false);talk(false);
    document.body.classList.toggle('detail',i>=0);sheet.hidden=i<0;
    if(i<0){
      if(prior>=0){actors[prior].yaw=yaw[prior];actors[prior].stage.focus({preventScroll:true});window.scrollTo(0,scrollAt)}
      return;
    }
    if(prior<0)scrollAt=window.scrollY;
    const data=NpcStudio.list[i],a=actors[i];
    a.yaw=yaw[i];sheet.style.setProperty('--tint',data.tint);sheet.style.setProperty('--accent',data.ink);
    sheet.querySelector('.stage').append(a.canvas);
    sheet.querySelector('.kicker').textContent=stamp(i)+' / '+data.role;
    sheet.querySelector('h2').textContent=data.name;sheet.querySelector('p').textContent=data.bio;
    window.scrollTo(0,0);if(prior<0)$btn('close').focus({preventScroll:true});
  }
  let scrollAt=0;
  function drag(el,get){
    let down=null,dragged=false;
    el.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary)return;
      dragged=false;down={x:e.clientX,yaw:get().yaw};el.setPointerCapture(e.pointerId);
    };
    el.onpointermove=e=>{
      if(!down||!e.isPrimary)return;
      const dx=e.clientX-down.x;if(Math.abs(dx)>4)dragged=true;
      if(dragged){turning(false);get().yaw=down.yaw+dx*two/(el.clientWidth*1.2);dirty=true}
    };
    el.onlostpointercapture=el.onpointercancel=()=>{down=null};
    el.onclick=e=>{if(dragged&&e.detail){dragged=false;return}if(selected<0)open(get().i)};
  }
  drag(sheet.querySelector('.stage'),()=>actors[selected]);
  function greet(who){pause(false);talk(false);who.forEach((a,j)=>a.welcome=clock+j*.115)}
  $btn('all').onclick=()=>greet(actors);
  $btn('wave').onclick=()=>greet([actors[selected]]);
  $btn('freeze').onclick=()=>pause(!paused);
  $btn('talk').onclick=()=>{pause(false);talk(!speaking)};
  $btn('turn').onclick=()=>{pause(false);turning(!spin)};
  $btn('reset').onclick=()=>{turning(false);actors[selected].yaw=0};
  $btn('close').onclick=()=>open(-1);
  $btn('prev').onclick=()=>open((selected+actors.length-1)%actors.length);
  $btn('next').onclick=()=>open((selected+1)%actors.length);
  window.addEventListener('keydown',e=>{
    if(selected<0)return;
    if(e.key==='Escape')open(-1);
    if(e.key==='ArrowLeft')$btn('prev').click();
    if(e.key==='ArrowRight')$btn('next').click();
  });
  new ResizeObserver(()=>dirty=true).observe($('main'));
  window.addEventListener('resize',()=>dirty=true);
  frame(last);
})();
