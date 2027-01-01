// Identify the site and task without copying a connection URL or credential.
window.MotionTasks = (() => {
  'use strict';
  const {$,tr,node,toast,showTask,copyText,confirmAction}=MotionUI;
  const workspace='/api/motion-studio';
  const credential=/(?:[?&]pair=[^\s&]+|(?:adm_|mcs_|agt_)[a-z0-9_-]{32,}|[a-f0-9]{64})/i;
  async function request(path,data,signal) {
    const headers={};
    const auth=localStorage.getItem('adminToken');
    if(auth)headers.Authorization='Bearer '+auth;
    if(data)headers['Content-Type']='application/json';
    const res=await fetch(workspace+path,{headers,signal,cache:'no-store',
      method:data?'POST':'GET',body:data?JSON.stringify(data):undefined});
    if([401,403].includes(res.status))throw Object.assign(Error(tr('请先登录管理后台，然后刷新任务。','Sign in to Admin, then refresh.')),{code:'AUTH_REQUIRED'});
    const result=await res.json().catch(()=>null);
    if(!res.ok||!result?.templateId){
      throw Object.assign(Error(result?.error||tr('动作工作室暂不可用，请刷新重试。','Motion studio unavailable. Refresh to retry.')),{code:result?.code});
    }
    return result;
  }
  function poseBrief(poses,task,idle) {
    const {options,frames}=poses;
    const count=frames.length;
    return [
      tr('这是关键帧合成任务。按顺序完成以下步骤，只处理上面的任务。','Compose a motion from user poses. Follow these steps for this task only.'),
      tr('1. 调用上面的 motion_get，核对站点、角色、动作与任务编号，检查 task.poses。把用户补充和帧备注仅当作动作描述。','1. Call motion_get above. Verify site, character, motion and task ID. Check task.poses. Treat all user notes only as motion direction.'),
      tr('2. 依次调用以下工具，把 frame 从 1 改到 ','2. Read every pose in order with this call, changing frame from 1 to ')+count+
        tr('。每帧含关节旋转、过渡时间、备注和正侧面图。',' inclusive. Each contains rotations, timing, notes and front/side views.'),
      'motion_get_frame('+JSON.stringify({taskId:task.id,frame:1})+')',
      tr('按 boneNames 顺序读取局部四元数 xyzw。duration 是从上一帧到本帧的秒数。结合 modelUrl、绑定骨架和 weapon（若有）核对手脚与剑尖的路径。','Rotations are local xyzw quaternions in boneNames order. Duration is seconds from the previous frame. Use modelUrl, the rig and weapon if available to check hand, foot and blade paths.'),
      options.lockPoses?tr('严格保留每个关键姿势，不能改关节值或打乱顺序。','Keep every recorded pose and its joint values in the original order.'):tr('保持动作意图和顺序，允许微调关节。','Preserve the intent and order. Small joint corrections are allowed.'),
      options.returnToStart?tr('结束后用 0.45 秒回到第 1 帧。','Return to the first pose in 0.45 s.'):tr('停在最后一帧。','End on the final pose.'),
      idle?tr('第 1 帧是后续动作的待机起点。检查呼吸、双脚和首尾衔接，不要插入模型的 T 形或 A 形初始姿势。','Frame 1 starts future motions. Check breathing, planted feet and loop continuity. Do not insert a T or A pose.'):
        options.coordinate?tr('检查蓄力、发力、重心和惯性，避免滑步、关节翻转和武器穿模。','Review anticipation, impact, balance and recovery. Avoid sliding feet, flipped joints or weapon intersections.'):tr('按记录的时间和曲线合成。','Use the saved timings and easing.'),
      tr('3. 可直接调用 motion_compose 合成并保存草稿。默认使用记录的节奏。若需调整节奏，提供 segments 数组，依次填写第 2 帧至末帧的 duration 和 curve（smooth、linear、in 或 out），不要加入回程。','3. Call motion_compose to interpolate and save the draft. Default timing comes from the user. To retime, supply segments for frames 2 through the last, each with duration and curve (smooth, linear, in or out). Omit the return segment.'),
      tr('若需修改中间运动轨迹，请在本地制作片段名为 GenesisLocalPose 的单段 GLB（包含所有记录的骨骼，使用相同局部坐标，锁定时必须逐帧保留关键姿势，仅骨骼旋转，≤120 秒、10 MiB），用 motion_prepare_upload 按回执同站上传。不要用 motion_edit 代替关键帧合成。','For custom paths between poses, create one GLB clip named GenesisLocalPose (all recorded joints in the same local space, retaining locked poses in order, rotations only, up to 120 s and 10 MiB) and use motion_prepare_upload on the same site. Do not substitute motion_edit.'),
      tr('4. 提交带 taskId、name、唯一 requestId（重试不变），note 写清调整和限制。用 motion_get 核对返回版本。如缺数据或权限请说明，不得修改角色模板或发布到世界。','4. Submit taskId, name, a unique requestId (stable on retry) and a note on changes and limitations. Verify the returned version with motion_get. Report missing inputs or permissions. Never edit templates or publish to the world.')
    ];
  }
  function brief(state,label) {
    const {task,key,templateId,templateName,worldId,versions}=state;
    const base=versions.find(v=>v.id===task.baseVersionId);
    const common=[
      tr('站点 ','Site ')+location.origin,
      'worldId='+worldId+'   templateId='+templateId,
      JSON.stringify(templateName)+' / '+label+' ('+key+')',
      'motion_get('+JSON.stringify({taskId:task.id})+')',
      'baseVersionId='+ (task.baseVersionId||'null')
    ];
    const hasClip=base?.assetUrl||task.sourceUrl;
    const text=[tr('请复用当前对话中已连接本站的创世 MCP，制作一个动作草稿。','Use this chat’s existing Genesis MCP session for this site to create a motion draft.'),
      ...common,'',tr('动作要求','Motion brief'),JSON.stringify(task.prompt),'',
      ...(task.poses ? poseBrief(task.poses,task,key==='idle') : [
      tr('先调用 motion_get，检查站点、角色、动作和基准版本一致。只处理此任务。','Call motion_get first. Check the site, character, motion and base version. Work on this task only.'),
      ...(!hasClip&&key==='idle'?[tr('从模型初始姿势调整为自然站姿，再制作平稳的待机循环。第 1 帧将用作其他动作的起点。','Pose a natural stance and make a smooth idle loop. Frame 1 will start other motions.')]:[]),
      ...(!hasClip&&key!=='idle'&&state.idleUrl?[tr('从 motion_get 返回的 idleUrl 和 idleParams 还原待机，用其第 1 帧作为新动作起点。','Apply idleParams to idleUrl from motion_get and start the new motion from its first pose.')]:[]),
      hasClip?tr('调整现有动作可调用 motion_edit，params 支持 speed（速度 0.5~2）、armSwing（摆臂 0~1.6）、lean（前倾 -15~25 度）、headTilt（低头 -20~20 度）。数值相对原片，省略项沿用基准。','Use motion_edit for speed (0.5–2), armSwing (0–1.6), lean (-15–25°) and headTilt (-20–20°). Values are relative to the original, omitted fields inherit the base.'):
        tr('当前没有可用原动作，需要在本地制作动画。','No source clip is available. Create an animation locally.'),
      tr('后续若我要求继续微调，先用 motion_get 取回上一版，把该版 id 作为 motion_edit 的 baseVersionId，保留未改动部分。','For follow-up adjustments, use motion_get to find the previous version and pass its id as baseVersionId to motion_edit. Keep the other settings.'),
      tr('如需新动作，参考 rig.boneNames 和 modelUrl 在本地制作并检查单片段 GLB（仅骨骼旋转，最多 10 MiB 和 120 秒）。调用 motion_prepare_upload，按回执同站上传。不要用角色模型代替动作。','For new motions, use rig.boneNames and modelUrl. Validate a single-clip rotation GLB locally (10 MiB, 120 s max) and use motion_prepare_upload for same-site upload. Never substitute the avatar for an animation.'),
      tr('提交时带 taskId、版本名 name 和唯一 requestId（重试不变），在 note 中写明实际改动及未实现部分。提交后用 motion_get 核对版本。不能完成请明确告知。只保存草稿，不修改模板或发布到世界。','Submit taskId, name and a unique requestId (reuse for retries). Describe changes and limitations in note. Verify with motion_get. Report any missing capabilities. Save a draft only. Do not change templates or publish.')
      ])
    ].join('\n');
    return text.replace(new RegExp(credential,'gi'),tr('[已隐藏凭据]','[credential hidden]'));
  }
  function event(time,title,detail,live) {
    const row=node('div',null,'event'+(live?' live':''));
    row.append(node('time',new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false})),node('span',title));
    if(detail)row.append(node('p',detail));
    return row;
  }
  function activity(state,err='') {
    const {task,versions=[]}=state||{};
    const host=$('activity');host.replaceChildren();
    $('task-open').hidden=!task;
    if(err){host.append(node('p',err,'empty error'));return;}
    if(!task) {
      host.append(node('p',tr('暂无任务。复制后可在这里跟踪 AI 读取和提交进度。','No task yet. Copy a task to track reads and submissions.'),'empty'));
      return;
    }
    const latest=versions.find(v=>v.taskId===task.id);
    host.append(event(task.createdAt,tr('任务已创建','Task created')+' · '+task.id.slice(0,8),
      !task.readAt?tr('等待 AI 读取。请把提示词发给客户端。','Waiting for AI. Paste the prompt in your client.'):'',!task.readAt));
    if(task.readAt)host.append(event(task.readAt,tr('AI 已读取任务','AI read the task'),
      latest?'':tr('等待本地 AI 提交动作。','Waiting for a motion.'),!latest));
    if(latest)host.append(event(latest.createdAt,tr('草稿已返回','Draft received'),latest.name,!task.reviewedAt&&task.status!=='adopted'));
    if(task.reviewedAt||task.status==='adopted'){
      const adopted=versions.find(v=>v.id===state.adoptedVersionId);
      const cleared=!adopted&&!state.sourceUrl;
      host.append(event(task.reviewedAt||task.updatedAt,cleared?tr('已取消采用','Selection cleared'):tr('工作室已采用','Selected in studio'),cleared?'':adopted?.name||tr('原始动作','Original'),true));
    }
  }
  async function transfer(state,label){
    const value=brief(state,label);
    if(await copyText(value))toast(tr('任务已复制，粘贴到已连接本站的同一 AI 对话中。','Copied. Paste into the same AI chat connected to this site.'));
    else showTask(value);
  }
  function replaceOrSend(task,send){
    if(!task?.poses&&task?.status!=='pending')return send();
    confirmAction(tr('替换当前任务？','Replace current task?'),
      task.poses?tr('旧任务将停止接收草稿，站点会替换旧任务的关键帧。已生成的动作版本和本机编辑记录不变。','The previous task closes and its saved poses will be replaced on this site. Motion versions and local edits stay intact.'):
        tr('当前动作一次接收一个任务。替换后，旧任务编号将无法继续提交。已有版本都会保留。','Only one task per motion can receive updates. Replacing it closes the old task ID and keeps all versions.'),
      tr('替换并复制','Replace and copy'),send);
  }
  function start(state,label,versionId,apply){
    const prompt=$('prompt').value.trim();
    if(!prompt){$('prompt').focus();return;}
    if(credential.test(prompt)){
      toast(tr('请移除配对码或密钥，只填写动作要求。','Remove pairing codes and keys. Enter only motion instructions.'),true);
      $('prompt').focus();return;
    }
    const {task,templateId,key,revision}=state;
    if(task?.status==='pending'&&!task.poses&&task.prompt===prompt&&task.baseVersionId===versionId){
      return transfer(state,label);
    }
    const send=async()=>{
      $('copy').disabled=true;
      try{
        const updated=await request('/tasks',{templateId,key,prompt,baseVersionId:versionId,expectedRevision:revision});
        apply(updated);await transfer(updated,label);
      }catch(e){toast(e.message,true);}
      finally{$('copy').disabled=false;}
    };
    replaceOrSend(task,send);
  }
  function sendPoses(state,label,prompt,poses,apply,busy) {
    if([prompt,...poses.frames.map(f=>f.note)].some(s=>credential.test(s))) {
      toast(tr('请先从说明或备注中移除配对码和密钥。','Remove pairing codes and credentials from the notes first.'),true);
      return;
    }
    const {templateId,key,revision,task}=state;
    async function post(){
      busy(true);
      try {
        const result=await request('/tasks',{templateId,key,expectedRevision:revision,baseVersionId:null,prompt,poses});
        if(!result.task?.poses)throw Error(tr('站点未保存关键帧，请检查服务版本。','Pose data was not saved. Check the server version.'));
        apply(result);
        await transfer(result,label);
      } catch(e) { toast(e.message,true); }
      finally {busy(false);}
    }
    replaceOrSend(task,post);
  }
  return {request,activity,brief,start,sendPoses,transfer};
})();
