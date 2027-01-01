// Keep the working copy on this device. Only an explicit copy creates an MCP task.
window.PoseEditor = (() => {
  'use strict';
  const {$,tr,node,button,icon,setIcon,toast,confirmAction}=MotionUI;
  const limits=64;
  const options={lockPoses:'lock-poses',returnToStart:'return-start',coordinate:'coordinate'};
  const frameLabel=i=>tr('第 '+(i+1)+' 帧','Frame '+(i+1));
  const defaultOptions=()=>({lockPoses:true,returnToStart:true,coordinate:true});
  const draftId=s=>JSON.stringify([s.worldId,s.templateId,s.modelUrl,s.key]);
  const initial=(rotations,index=0)=>({rotations,duration:index ? .4 : 0,curve:'smooth',note:''});
  function labelBone(name) {
    const key=name.replace(/^mixamorig\d*[:_]?|^J_Bip_/i,'').replace(/^R_/,'Right').replace(/^L_/,'Left').replace(/^C_/,'');
    const zh={Head:'头部',Neck:'颈部',Hips:'骨盆',Spine:'腰部',Spine1:'脊柱',Spine2:'胸部',Chest:'胸部',Shoulder:'肩膀',
      Arm:'上臂',UpperArm:'上臂',ForeArm:'肘部',LowerArm:'肘部',Hand:'手腕',UpLeg:'大腿',UpperLeg:'大腿',Leg:'膝盖',LowerLeg:'膝盖',
      Foot:'脚踝',ToeBase:'脚趾',HeadTop_End:'头顶',Toe_End:'脚尖'};
    let part=key.replace(/^(Right|Left)/,'');
    const finger=part.match(/^Hand(Thumb|Pinky|Ring|Index|Middle)(\d)/);
    const side=key.startsWith('Right')?'右':key.startsWith('Left')?'左':'';
    const digit={Thumb:'拇指',Pinky:'小指',Ring:'无名指',Index:'食指',Middle:'中指'};
    return tr(finger?side+digit[finger[1]]+' '+finger[2]:zh[part]?side+zh[part]:key,
      key.replace(/([a-z])([A-Z])/g,'$1 $2'));
  }
  let database;
  function openStore() {
    return database ||= new Promise((resolve,reject)=>{
      const req=indexedDB.open('genesis.motion.poses',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('drafts');
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>resolve(req.result);
    });
  }
  async function draft(key,value) {
    const db=await openStore();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('drafts',value?'readwrite':'readonly');
      const store=tx.objectStore('drafts');
      const op=value?store.put(value,key):store.get(key);
      tx.oncomplete=()=>resolve(op.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  function create({player,getState,label,submit,restoreView,needsIdle,idleFailed}) {
    let session,ready=false,clipReady=false,opening=false,generation=0,hasLocal=false;
    let clock=0,animation=0,sampling=false,pendingSave=0;
    const active=()=>!!session||opening;
    const working=()=>session.frames[session.index];
    const poses=()=>({boneNames:session.rig.boneNames,frames:session.frames,options:session.options,weapon:session.rig.weapon||null});
    const validation=()=>PoseClip.validate(poses(),window.i18n.getCurrentLocale()==='en-US');
    const title=()=>frameLabel(session.index);
    function saved(ok){
      $('pose-saved').textContent=ok?tr('已存本机','Saved locally'):tr('本机保存失败','Local save failed');
      $('pose-saved').classList.toggle('error',!ok);
    }
    function persist(){
      if(!session)return;
      const s=session;
      const ticket=++pendingSave;
      const data={...poses(),index:s.index,prompt:$('pose-prompt').value};
      $('pose-saved').textContent=tr('保存中…','Saving…');
      draft(s.key,data).then(()=>{
        if(s===session&&ticket===pendingSave){hasLocal=true;saved(true);}
      },()=>{if(s===session&&ticket===pendingSave)saved(false);});
    }
    function enabled(model,clip){
      ready=model;clipReady=clip;
      const eligible=ready&&!active()&&!needsIdle();
      const state=getState(),task=state?.task;
      const first=state?.key==='idle'&&(!state.idleUrl||state.idleFailed);
      $('start-posing').disabled=!eligible;
      $('start-posing').querySelector('span').textContent=opening?tr('正在载入姿势…','Loading pose…'):
        hasLocal?tr('继续编辑关键帧','Continue editing'):first?tr('从初始姿势制作待机','Pose from rest'):tr('开始摆姿势','Start posing');
      $('fresh-poses').textContent=state?.idleUrl&&!first?tr('从待机重新制作','Start over from idle'):tr('从初始姿势重做','Start over from rest');
      $('take-current').hidden=!clip;
      $('take-current').disabled=!eligible||!clipReady;
      $('fresh-poses').hidden=!hasLocal;
      $('fresh-poses').disabled=!eligible;
      $('restore-task').hidden=!task?.poses;
      $('restore-task').disabled=!eligible;
      $('text-mode').disabled=opening;
    }
    function slotChanged(){
      close(false);
      hasLocal=false;
      enabled(false,false);
    }
    async function checkDraft(){
      const state=getState();
      const key=draftId(state),id=generation;
      try {
        const saved=await draft(key);
        if(id===generation&&!active()&&getState()&&key===draftId(getState())){
          hasLocal=!!saved;enabled(ready,clipReady);
        }
      }catch{}
    }
    function mode(posesOn){
      $('pose-mode').setAttribute('aria-pressed',String(posesOn));
      $('text-mode').setAttribute('aria-pressed',String(!posesOn));
      $('text-work').hidden=posesOn;
      $('pose-intro').hidden=!posesOn||!!session;
    }
    function close(restore=true){
      ++generation;
      const s=session;
      opening=false;
      if(s){
        cancelAnimationFrame(animation);
        clock=animation=0;sampling=false;
        s.rig.dispose();session=null;
        $('pose-prompt').value='';
        $('pose-film').replaceChildren();
        $('preview').classList.remove('large');
        $('full').setAttribute('aria-pressed','false');
        document.body.classList.remove('posing');
        $('pose-views').hidden=$('pose-work').hidden=$('pose-strip').hidden=$('pose-bar').hidden=true;
        mode(true);
      }
      enabled(ready,clipReady);
      if(restore)restoreView();
    }
    function trajectory(){
      const p=poses(),path=[p.frames[0].rotations];
      let time=0;
      const steps=Math.min(12,Math.max(3,Math.floor(192/p.frames.length)));
      for(const frame of p.frames.slice(1)){
        for(let k=1;k<=steps;k++)path.push(PoseClip.sample(p,time+frame.duration*k/steps));
        time+=frame.duration;
      }
      return path;
    }
    function fitShots(){
      const frames=session.frames.map(f=>f.rotations);
      if(session.options.returnToStart)frames.push(frames[0]);
      session.rig.frameAll(frames);
    }
    function showControls(){
      const s=session;
      const enabled=$('points').checked&&!s.review&&!sampling;
      const previous=s.frames[s.index-1];
      s.rig.controls({visible:enabled,lockFeet:$('lock-feet').checked,
        ghost:enabled&&$('ghost').checked&&previous?previous.rotations:null,
        trail:enabled&&$('trail').checked?trajectory():[]});
    }
    function screenshot(frame) {
      const captures=session.rig.capture();
      if(!captures?.front||!captures.side)throw Error(tr('未能记录姿势图片，请再试一次。','Could not capture the pose. Please try again.'));
      return {...frame,...captures};
    }
    function remember(){
      const s=session;
      s.history.push({frames:s.frames,index:s.index,options:s.options});
      if(s.history.length>50)s.history.shift();
      s.future.length=0;
    }
    function stepHistory(back){
      const s=session;
      const from=back?s.history:s.future;
      if(!from.length)return;
      (back?s.future:s.history).push({frames:s.frames,index:s.index,options:s.options});
      Object.assign(s,from.pop());
      for(const [field,el] of Object.entries(options))$(el).checked=s.options[field];
      edit(s.index);persist();
    }
    function patch(data,record=true){
      const s=session;
      if(record)remember();
      s.frames=s.frames.map((f,i)=>i===s.index?{...f,...data}:f);
      if(data.rotations||data.curve)showControls();
      film();persist();
    }
    function changed(){
      if(!session||session.review||sampling)return;
      try{
        const rotations=session.rig.read();
        const f=screenshot({...working(),rotations});
        patch(f);
        updateAngles();
      }catch(e){session.rig.set(working().rotations);toast(e.message,true);}
    }
    function setPose(rotations){
      stop();
      if(!rotations)return;
      session.rig.set(rotations);changed();
    }
    function breathe(){
      const s=session;
      if(!s.idle||s.frames.length!==1)return;
      stop();
      if(unchangedRest())return;
      const stance=working(),raised=s.rig.breathPose();
      if(!raised)return;
      try{
        s.rig.set(raised);
        const inhale=screenshot({rotations:raised,duration:1.4,curve:'smooth',note:tr('吸气','Inhale')});
        remember();
        s.frames=[stance,inhale,{...stance,duration:1.6,curve:'smooth',note:tr('回到站姿','Return to stance')}];
        // The last pose already closes this loop. No extra recovery hold.
        s.options={...s.options,returnToStart:false};
        $('return-start').checked=false;
        edit(1);persist();review();
      }catch(e){stop();toast(e.message,true);}
    }
    function unchangedRest(){
      const s=session;
      if(!s.idle||s.rig.idle||s.frames.length!==1||!s.rig.armsSpread()||
        !working().rotations.every((v,i)=>Math.abs(v-s.rig.rest[i])<1e-6))return false;
      toast(tr('双臂仍是模型的初始姿势。请先点「放下双臂」或手动调整第 1 帧。','Choose Lower arms or adjust the first pose before continuing.'),true);
      $('lower-arms').focus();
      return true;
    }
    function insert(i){
      const s=session;
      if(s.frames.length>=limits||unchangedRest())return;
      remember();
      const frame={...s.frames[i],duration:s.idle?1.4:.4,note:'',curve:'smooth'};
      s.frames=s.frames.slice();
      s.frames.splice(i+1,0,frame);
      edit(i+1);persist();
      if(matchMedia('(max-width:720px)').matches)$('preview').scrollIntoView({block:'start'});
    }
    function reorder(delta){
      const s=session;
      const i=s.index,target=i+delta;
      if(target<0||target>=s.frames.length||(!delta&&s.frames.length<2))return;
      remember();
      let frames=s.frames.slice();
      const [f]=frames.splice(i,1);
      if(delta)frames.splice(target,0,f);
      s.frames=frames.map((frame,k)=>({...frame,duration:k?frame.duration||.4:0}));
      edit(Math.min(target,s.frames.length-1));persist();
    }
    function frameTime(){
      return session.frames.slice(0,session.index+1).reduce((a,f)=>a+f.duration,0);
    }
    function film(){
      const {frames,index,history,future,review}=session;
      const host=$('pose-film');
      const left=host.scrollLeft;
      const rows=frames.map((f,i)=>{
        const b=button(null,()=>edit(i),'frame-card');
        b.title=frameLabel(i)+(f.note?' · '+f.note:'');
        b.setAttribute('aria-label',b.title);b.setAttribute('aria-pressed',String(i===index));
        const img=node('img');img.alt='';img.src=f.front;
        const text=i?f.duration.toFixed(2)+' s':tr('起始','Start');
        b.append(img,node('span',String(i+1).padStart(2,'0')),node('small',f.note||text));
        return b;
      });
      const add=button(null,()=>insert(frames.length-1));
      add.id='pose-add';add.append(icon('plus'),node('span',tr('添加一帧','Add pose')));
      add.disabled=frames.length>=limits;
      host.replaceChildren(...rows,add);
      host.scrollLeft=left;
      const item=rows[index].getBoundingClientRect(),wrap=host.getBoundingClientRect();
      if(item.left<wrap.left||item.right>wrap.right)host.scrollLeft+=item.left-wrap.left-(wrap.width-item.width)/2;
      $('frame-count').textContent=frames.length+tr(' 帧',' poses')+' · '+PoseClip.duration(poses()).toFixed(2)+' s';
      $('earlier').disabled=!index;
      $('later').disabled=index===frames.length-1;
      $('duplicate').disabled=frames.length>=limits;
      $('remove-frame').disabled=frames.length<2;
      $('frame-tools').hidden=review;
      $('pose-undo').disabled=!history.length;
      $('pose-redo').disabled=!future.length;
      $('pose-review').disabled=frames.length<2;
      $('lower-arms').hidden=!session.rig.canRelaxArms;
      $('add-breath').hidden=frames.length!==1||!session.rig.canBreathe;
      $('idle-tools').hidden=!session.idle||index!==0||$('lower-arms').hidden&&$('add-breath').hidden;
      $('pose-next').disabled=frames.length>=limits;
      $('pose-next').querySelector('span').textContent=frames.length>=limits?tr('已到 64 帧上限','64 pose limit reached'):
        index===frames.length-1?tr('记录并开始第 '+(index+2)+' 帧','Record and start frame '+(index+2)):
        tr('在此帧后插入','Insert after this pose');
      $('pose-total').textContent=$('frame-count').textContent+' · '+session.rig.boneNames.length+tr(' 根骨骼',' bones');
      $('pose-scrub').disabled=$('pose-play').disabled=$('save-clip').disabled=frames.length<2;
      if(!sampling)updateClock(frameTime());
    }
    function updateClock(t) {
      clock=t;
      const length=PoseClip.duration(poses());
      $('pose-clock').textContent=t.toFixed(2)+' / '+length.toFixed(2)+' s';
      $('pose-scrub').value=length?t/length:0;
    }
    function updateAngles(){
      if(!session)return;
      const rig=session.rig;
      const index=rig.boneNames.indexOf(session.joint);
      const q=index<0?new THREE.Quaternion():new THREE.Quaternion().fromArray(rig.read(),index*4);
      const euler=new THREE.Euler().setFromQuaternion(q,'XYZ');
      for(const row of $('pose-axes').children){
        const axis=row.dataset.axis;
        const degrees=Math.round(euler[axis]*180/Math.PI);
        for(const input of row.querySelectorAll('input,button'))input.disabled=index<0;
        row.querySelector('input').value=degrees;
        row.querySelector('output').textContent=degrees+'°';
      }
      $('joint-reset').disabled=index<0;
    }
    function selectJoint(name){
      if(!session)return;
      session.joint=name||'';
      $('pose-joint').value=session.joint;
      updateAngles();
    }
    function jointList(){
      const {rig,joint}=session;
      const rows=rig.boneNames.map(n=>new Option(labelBone(n),n));
      $('pose-joint').replaceChildren(new Option(tr('选择关节','Select a joint'),''),...rows);
      $('pose-joint').value=joint||'';
    }
    function rotate(axis,delta,absolute=false){
      if(sampling)stop();
      if(!session.joint||(!absolute&&!delta))return false;
      return session.rig.rotate(axis,delta,absolute)!==false;
    }
    function setupAxes(){
      for(const axis of ['x','y','z']){
        const row=node('div',null,'pose-axis');row.dataset.axis=axis;
        const name=axis.toUpperCase(),field=node('input'),out=node('output');
        function nudge(amount){
          const b=button(amount<0?'−':'+',()=>{if(rotate(axis,amount))changed();});
          b.title=name+' '+(amount>0?'+':'')+amount+'°';
          b.setAttribute('aria-label',b.title);return b;
        }
        field.type='range';field.min=-180;field.max=180;field.step=1;
        field.setAttribute('aria-label',tr(name+' 轴旋转',name+' rotation'));
        let moved=false;
        field.oninput=()=>{
          const degrees=Number(field.value);
          if(rotate(axis,degrees,true)){
            moved=true;out.textContent=degrees+'°';
          }else updateAngles();
        };
        field.onchange=()=>{if(moved)changed();moved=false;};
        row.append(node('b',name),nudge(-5),field,nudge(5),out);$('pose-axes').append(row);
      }
    }
    function hint(){
      const {rig,index,review}=session;
      const start=index===0;
      const sword=rig.weapon&&getState()?.key?.startsWith('attack');
      const action=review?tr('检查动作，再交给 AI','Review and send'):
        session.idle?(start?tr('摆好待机站姿','Pose the stance'):tr('调整呼吸和重心','Adjust breathing and balance')):
        start?tr('确定起始姿势','Choose the start'):
        index===1?tr('摆出经过的姿势','Pose the motion'):tr('继续或结束','Continue or finish');
      $('pose-step').textContent=(review?'':title()+' · ')+action;
      $('pose-guide').textContent=review?
        tr('这里播放的是本地补间。满意后复制任务，粘贴给已连接本站 MCP 的 AI。它会收到每帧的姿势、图像和节奏，补充要求可以留空。',
          'This is a local preview. Copy the task into your connected MCP chat. Your AI gets the poses, images and timing. Extra directions are optional.'):
        (start?(session.source==='saved'?tr('已保留原来的姿势。可用「套用姿势」切回角色待机。','Saved pose retained. Choose Idle in Use pose to apply the current idle. '):
          session.frames.length>1?tr('这是动作的起点。','This is the starting pose. '):
          session.source==='preview'?tr('已从预览取帧。','Captured from preview. '):
          rig.idle?tr('默认从待机开始。','Start from idle. '):tr('请先摆好站姿。','Pose a natural stance first. '))+
          tr('拖动蓝点调整关节，拖空白处换视角。确认后点下方按钮，下一帧会继承这个姿势。','Drag a joint or drag empty space to orbit. Record the first pose to start the next one from it.'):
          index===1?(sword?tr('拖手腕举剑，再拖金色菱形调整剑尖。切到侧面看前后。','Raise the hand above the shoulder, then drag the gold diamond to aim the blade. '):
            tr('拖动关节摆出动作最关键的一刻。','Drag joints to shape the key moment. '))+
            tr('还要继续就记录下一帧，也可以直接完成。','Add another pose or finish here.'):
            tr('在转折处多加几帧，AI 就能更清楚地看懂路线。换个视角检查，摆好最后一帧再点「完成摆放」。',
              'Add poses where the direction changes. Finish when the last pose looks right.'));
      $('frame-note').placeholder=tr('帧备注（选填）'+(sword?(start?'，如持剑待机':index===1?'，如举剑蓄力':'，如下劈收势'):'，描述这个姿势'),'Note for this pose (optional)');
      $('pose-prompt').placeholder=tr('例如，举剑慢一点，下劈要有力量。','For example, raise the sword slowly and strike with force.');
      if(session.idle){
        $('pose-guide').textContent=review?
          tr('检查双脚是否站稳、首尾是否衔接。复制任务给已连接 MCP 的 AI，收到待机草稿后点「采用此版」。','Check the feet and loop. Send the task to your connected MCP chat. Choose Use version on the returned draft.'):
          start?tr('先放下双臂，拖动手腕摆好站姿。这一帧会成为其他动作的起点。','Lower both arms and position the wrists. This stance will start other motions.')+
            (rig.canBreathe&&session.frames.length===1?tr('可以生成呼吸循环，也可以手动摆第 2 帧。',' Add breathing or pose frame 2 manually.'):''):
            tr('微调胸口和肩膀，双脚保持不动。可以继续加帧，让最后一帧回到站姿。','Move the chest and shoulders slightly. Keep the feet planted and return to your stance.');
        $('frame-note').placeholder=tr('帧备注（选填），如自然站立、吸气','Optional note, e.g. stance or inhale');
        $('pose-prompt').placeholder=tr('例如，双脚站稳，呼吸舒缓，首尾自然衔接。','For example, keep feet steady and breathing subtle for a seamless loop.');
      }
      $('clip-badge').textContent=review?tr('关键帧预览','Pose preview'):title();
      $('clip-info').textContent=rig.weapon?tr('金色菱形 · 剑尖','Gold diamond · Blade tip'):tr('拖动关节调整姿势','Drag joints to pose');
      $('preview-hint').textContent=tr('拖动空白处旋转 · 滚轮缩放','Drag background to orbit · Scroll to zoom');
    }
    function edit(index){
      const s=session;
      s.review=false;s.index=index;
      $('pose-finish').hidden=true;$('pose-edit').hidden=false;
      $('frame-speed').hidden=!index;
      for(const option of $('pose-origin').options){
        if(option.value)option.disabled=option.value==='previous'?!index:!s.rig[option.value];
      }
      const f=working();
      $('frame-note').value=f.note;$('frame-curve').value=f.curve;$('frame-time').value=f.duration||.4;
      stop();film();hint();updateAngles();
    }
    function pause(){
      cancelAnimationFrame(animation);animation=0;
      $('pose-play').dataset.icon='play';setIcon($('pose-play'),'play');
      $('pose-play').title=tr('预览补间','Play transitions');
      $('pose-play').setAttribute('aria-label',$('pose-play').title);
    }
    function stop(){
      pause();
      sampling=false;
      session.rig.set(working().rotations);
      updateClock(frameTime());showControls();
      $('stop-sample').disabled=true;
    }
    function seek(t){
      const s=session;
      if(!sampling){sampling=true;showControls();}
      $('stop-sample').disabled=false;
      s.rig.set(PoseClip.sample(poses(),t));updateClock(t);
    }
    function play(){
      if(animation){pause();return;}
      const error=validation();
      if(error){toast(error,true);return;}
      const total=PoseClip.duration(poses());
      const start=performance.now()-(sampling&&clock<total?clock:0)*1000;
      $('pose-play').dataset.icon='pause';setIcon($('pose-play'),'pause');
      $('pose-play').title=tr('暂停','Pause');
      $('pose-play').setAttribute('aria-label',$('pose-play').title);
      const tick=now=>{
        const time=Math.max(0,Math.min((now-start)/1000,total));
        seek(time);
        if(time<total)animation=requestAnimationFrame(tick);
        else if(session.review){
          pause();
        }else stop();
      };
      animation=requestAnimationFrame(tick);
    }
    function review(){
      const error=validation();
      if(error){toast(error,true);return;}
      session.review=true;stop();fitShots();
      $('pose-edit').hidden=true;$('pose-finish').hidden=false;
      $('pose-work').parentElement.scrollTop=0;
      if(matchMedia('(max-width:720px)').matches)$('preview').scrollIntoView({block:'start'});
      film();hint();play();
    }
    function checkSource(rig,saved) {
      if(!saved?.frames?.length||saved.frames.length>limits||!Array.isArray(saved.boneNames)||
        saved.boneNames.length!==rig.boneNames.length||saved.boneNames.some((n,i)=>rig.boneNames[i]!==n)||
        saved.frames.some(f=>f.rotations?.length!==4*rig.boneNames.length||!f.rotations.every(Number.isFinite)||
          !/^data:image\/jpeg;base64,/.test(f.front)||!/^data:image\/jpeg;base64,/.test(f.side))){
        throw Error(tr('已记录的数据与当前骨架不匹配，请重新制作。','Pose data does not match this rig. Start a new sequence.'));
      }
    }
    async function open(source){
      if(active()||!ready||needsIdle())return;
      const state=getState(),id=++generation;
      if(!state)return;
      opening=true;enabled(ready,clipReady);
      let rig;
      try{
        player.pause();
        const key=draftId(state);
        let saved=null;
        if(source==='local')saved=await draft(key).catch(()=>null);
        if(source==='task'){
          const data=await MotionTasks.request('/tasks/'+state.task.id+'/poses');
          if(data.templateId!==state.templateId||data.key!==state.key)throw Error(tr('任务已切换','Task changed'));
          saved={...data.poses,prompt:state.task.prompt};
        }
        if(id!==generation)return;
        rig=await player.editPose({idleUrl:state.idleUrl,idleParams:state.idleParams,en:window.i18n.getCurrentLocale()==='en-US',
          onError:msg=>toast(msg,true),onChange:changed,onSelect:selectJoint});
        if(id!==generation){rig.dispose();return;}
        if(saved)checkSource(rig,saved);
        const idle=state.key==='idle';
        if(!idle&&!rig.idle){
          idleFailed();
          throw Error(tr('无法读取待机，请检查待机动作。','Unable to load idle. Check the idle clip.'));
        }
        const start=source==='preview'?rig.current:rig.idle||rig.rest;
        if(!start)throw Error(tr('无法提取当前帧。','No preview frame available.'));
        session={rig,key,source:saved?'saved':source,idle,history:[],future:[],joint:'',options:saved?.options||defaultOptions(),frames:saved?.frames||[],
          index:Math.max(0,Math.min(saved?.index||0,(saved?.frames.length||1)-1)),review:false};
        document.body.classList.add('posing');
        $('pose-intro').hidden=true;
        $('pose-views').hidden=$('pose-work').hidden=$('pose-strip').hidden=$('pose-bar').hidden=false;
        $('pose-work').parentElement.scrollTop=0;
        $('float-message').hidden=true;
        $('stage').style.visibility='visible';
        $('pose-prompt').value=saved?.prompt||'';
        for(const [field,el] of Object.entries(options))$(el).checked=session.options[field];
        if(!saved){
          rig.set(start);
          session.frames=[screenshot(initial(rig.read()))];
        }
        $('points').checked=true;
        jointList();
        const names=rig.boneNames;
        const chest=idle&&names.find(n=>/(?:Spine2|Chest)$/i.test(n));
        const main=chest||rig.weapon?.boneName||names.find(n=>/(?:right|R_)hand$/i.test(n))||names[0];
        rig.select(main);selectJoint(main);
        edit(session.index);rig.resetCamera();
        if(matchMedia('(max-width:720px)').matches)$('preview').scrollIntoView({block:'start'});
        persist();
        if(saved)toast(tr('已载入 ','Loaded ')+saved.frames.length+tr(' 帧，点缩略图继续调整。',' poses. Select one to continue.'));
        if(source==='preview')toast(tr('已提取预览姿势作为第 1 帧。','Preview saved as your first pose.'));
      }catch(e){
        if(id!==generation)return;
        if(session)close();
        else rig?.dispose();
        if(e.name!=='AbortError')toast(e.message,true);
      }finally{
        if(id===generation){opening=false;enabled(ready,clipReady);}
      }
    }
    function fresh(source) {
      if(!hasLocal)return open(source);
      confirmAction(tr('替换本机的关键帧？','Replace local poses?'),
        tr('这会替换当前角色这个动作的本机编辑记录。已提交的任务和版本不会改变。','This replaces the local poses for this motion. Submitted tasks and versions stay intact.'),
        tr('替换并继续','Replace and continue'),()=>open(source));
    }
    function submitPoses(){
      const error=validation();
      if(error){toast(error,true);return;}
      const state=getState(),s=session;
      if(s.key!==draftId(state)){toast(tr('角色模型已变更，请返回预览。','The character changed. Exit the editor first.'),true);return;}
      if(needsIdle()){toast(tr('待机已失效，请返回预览并先采用待机。本机编辑记录会保留。','Idle is no longer available. Exit and select an idle. Your local poses are kept.'),true);return;}
      const prompt=$('pose-prompt').value.trim()||(s.idle?
        tr('按记录的站姿和时间合成待机，保持双脚站稳、呼吸自然，首尾平滑衔接。','Compose a seamless idle from the recorded stance and timing. Keep the feet planted and breathing subtle.'):
        tr('按所记录的关键姿势和时间合成完整动作。','Compose the recorded poses with the specified timing.'));
      const description=poses();
      const token=generation;
      MotionTasks.sendPoses(state,label(),prompt,description,result=>{
        if(token!==generation)return;
        close(false);submit(result);
      },busy=>{
        $('pose-copy').disabled=busy;
        document.querySelector('main>.left').inert=busy;
        $('pose-work').inert=busy;
        $('pose-strip').inert=busy;
        $('pose-copy').querySelector('span').textContent=busy?tr('正在保存关键帧…','Saving poses…'):tr('复制合成任务给 AI','Copy task for AI');
      });
    }
    async function download(){
      try{
        const error=validation();
        if(error)throw Error(error);
        const clip=PoseClip.clip(poses());
        const blob=await MotionEngine.animationGLB(clip,session.rig.model);
        const link=node('a');link.href=URL.createObjectURL(blob);
        link.download=getState().key+'-poses.glb';
        document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      }catch(e){toast(e.message,true);}
    }
    function bind(){
      setupAxes();
      for(const option of $('pose-views').children){
        option.onclick=()=>{
          session.rig.viewAngle(option.dataset.angle);
          if(session.review||sampling)fitShots();
        };
      }
      $('pose-mode').onclick=()=>mode(true);$('text-mode').onclick=()=>mode(false);
      $('start-posing').onclick=()=>open('local');
      $('take-current').onclick=()=>fresh('preview');
      $('fresh-poses').onclick=()=>fresh('idle');
      $('restore-task').onclick=()=>fresh('task');
      $('exit-editor').onclick=()=>close();
      $('lower-arms').onclick=()=>{stop();setPose(session.rig.relaxedPose());};
      $('add-breath').onclick=breathe;
      $('pose-next').onclick=$('duplicate').onclick=()=>insert(session.index);
      $('earlier').onclick=()=>reorder(-1);
      $('later').onclick=()=>reorder(1);
      $('remove-frame').onclick=()=>reorder(0);
      $('pose-undo').onclick=()=>stepHistory(true);
      $('pose-redo').onclick=()=>stepHistory(false);
      $('pose-review').onclick=review;
      $('back-edit').onclick=()=>edit(session.index);
      $('pose-joint').onchange=e=>{stop();session.rig.select(e.target.value);};
      $('joint-reset').onclick=()=>{
        const s=session,i=s.rig.boneNames.indexOf(s.joint);
        if(i<0)return;
        const before=s.frames[s.index-1]?.rotations||s.rig.idle||s.rig.rest;
        const updated=working().rotations.slice();
        updated.splice(i*4,4,...before.slice(i*4,i*4+4));setPose(updated);
      };
      $('pose-origin').onchange=e=>{
        const value=e.target.value;e.target.value='';
        if(value)setPose(value==='previous'?session.frames[session.index-1]?.rotations:session.rig[value]);
      };
      $('frame-time').onchange=e=>{
        stop();
        const n=Number(e.target.value);
        if(!Number.isFinite(n)||n<.05||n>10){e.target.value=working().duration;toast(tr('每段时长范围为 0.05 至 10 秒。','Use 0.05 to 10 seconds per transition.'),true);return;}
        patch({duration:Math.round(n*1000)/1000});
      };
      $('frame-curve').onchange=e=>{stop();patch({curve:e.target.value});};
      $('frame-note').oninput=e=>patch({note:e.target.value},false);
      $('pose-prompt').oninput=persist;
      for(const [key,id] of Object.entries(options)){
        $(id).onchange=()=>{
          session.options={...session.options,[key]:$(id).checked};
          if(key==='returnToStart'){stop();fitShots();film();play();}
          persist();
        };
      }
      for(const id of ['points','lock-feet','ghost','trail'])$(id).onchange=()=>{stop();showControls();};
      $('pose-play').onclick=play;
      $('pose-scrub').oninput=e=>{pause();seek(Number(e.target.value)*PoseClip.duration(poses()));};
      $('stop-sample').onclick=stop;
      $('save-clip').onclick=download;
      $('pose-copy').onclick=submitPoses;
      window.addEventListener('keydown',e=>{
        if(!session||session.review||$('dialog').open||e.target.matches('input,textarea,select'))return;
        if((e.ctrlKey||e.metaKey)&&['z','y'].includes(e.key.toLowerCase())){
          e.preventDefault();stepHistory(e.key.toLowerCase()==='z'&&!e.shiftKey);
        }
      });
    }
    function localize(){
      enabled(ready,clipReady);
      if(!session)return;
      jointList();film();hint();
    }
    bind();
    return {active,slotChanged,enabled,checkDraft,localize,close};
  }
  return {create};
})();
