(function monsterForm(){
  'use strict';
  const {t,esc,icon,shapes,label,modes,pal,picture,data}=MonsterAdmin;
  const num=(key,title,min=0,max=1000000,step=1)=>`<label>${title}<input id="m-${key}" type="number" required min="${min}" max="${max}" step="${step}"></label>`;
  const loc=(k)=>num(k,k.toUpperCase(),-1000000,1000000,'any');
  const options=obj=>Object.entries(obj).map(([key,value])=>`<option value="${key}">${esc(value)}</option>`).join('');
  const help=content=>`<div class="ma-help">${content}</div>`;
  const sections=()=>[t('基本外形','Appearance'),t('位置与巡逻','Movement'),t('出现时间','Schedule'),t('战斗属性','Combat'),t('奖励掉落','Rewards')];
  const heading=(title,aside='')=>`<div class="ma-heading"><h3>${title}</h3>${aside}</div>`;
  function template(title){
    return `<form novalidate>
      <header class="ma-dialog-head"><h2 id="monster-modal-title">${title}</h2>
        <label class="ma-enable"><input type="checkbox" id="m-enabled"><i></i><span id="ma-enabled-label"></span></label>
        <button type="button" data-do="cancel" aria-label="${t('关闭','Close')}">${icon('close')}</button>
      </header>
      <div class="ma-dialog-body">
        <aside class="ma-preview">
          <div id="ma-hero"><canvas width="360" height="360" aria-hidden="true"></canvas></div>
          <div class="ma-caption"><strong id="ma-name"></strong><small id="ma-sub"></small></div>
          <dl id="ma-summary"></dl>
        </aside>
        <div class="ma-main">
          <nav id="ma-tabs" aria-label="${t('编辑分区','Sections')}">${sections().map((v,i)=>`<button type="button" data-pane="${i}">${v}</button>`).join('')}</nav>
          <div class="ma-panes">
          <section data-section="0">
            <div class="ma-fields ma-2"><label>${t('怪物名称','Monster name')}<input id="m-type" required maxlength="50" autocomplete="off" placeholder="${t('例如，林地守卫','e.g. Forest Guard')}"></label>${num('level',t('等级','Level'),1,999)}</div>
            ${heading(t('怪物外形','Appearance'),`<label class="ma-color">${t('主色','Color')}<input type="color" id="m-color"><output id="ma-hex"></output><button type="button" class="ma-link" data-do="palette">${t('默认色','Default')}</button></label>`)}
            <select id="m-geometry-type" aria-label="${sections()[0]}">${options(Object.fromEntries(shapes.map(k=>[k,label(k)])))}</select>
            <div id="m-looks">${shapes.map(k=>`<button type="button" data-shape-btn="${k}" style="--tint:${pal(k)}">${picture(k,pal(k),164)}<span>${esc(label(k))}</span>${icon('check')}</button>`).join('')}</div>
          </section>
          <section data-section="1" hidden>
            <div class="ma-fields ma-3"><label>${t('移动方式','Movement')}<select id="m-patrol-mode">${options(modes())}</select></label>
              ${num('move-range',t('活动半径（米）','Radius (m)'),0,10000,'any')}${num('speed',t('速度（米/秒）','Speed (m/s)'),0,100,'any')}</div>
            ${heading(t('出生坐标','Spawn coordinates'),`<button type="button" class="ma-link" data-do="random">${icon('refresh')}${t('随机空位','Random position')}</button>`)}
            <div class="ma-fields ma-3 ma-xyz">${loc('x')}${loc('y')}${loc('z')}</div>
            <div class="ma-mapbar"><small>X →　Z ↓</small>
              <button type="button" data-do="place">${icon('pin')}${t('点选出生点','Place spawn')}</button>
              <button type="button" data-do="waypoint">${icon('plus')}${t('点选巡逻点','Plot route')}</button>
            </div>
            <div id="ma-pick-map"></div><small id="ma-collision"></small>
            <div id="patrol-path-editor" hidden>
              ${heading(t('循环巡逻路线','Loop route'),`<button class="ma-link" type="button" data-do="add">${icon('plus')}${t('添加巡逻点','Add point')}</button>`)}
              <div id="patrol-points"></div>
              ${help(t('在圆内设置 2 至 64 个不同的巡逻点。按编号依次到达后，返回第一个点。','Choose 2–64 distinct points inside the circle. After the last point the route loops back to the first.'))}
            </div>
          </section>
          <section data-section="2" hidden>
            ${heading(t('出现规则','Availability'))}
            <div class="ma-segments">${[['always',t('常驻','Always')],['window',t('指定时段','Time window')],['daily',t('每天重复','Every day')]].map(([k,v])=>`<label><input type="radio" name="ma-schedule" value="${k}"><span>${v}</span></label>`).join('')}</div>
            <div id="ma-window" hidden>
              <div class="ma-fields ma-2"><label>${t('开始时间','Starts')}<input required id="m-starts" type="datetime-local"></label>
              <label>${t('结束时间','Ends')}<input required id="m-ends" type="datetime-local"></label></div>
              <small>${t('按浏览器所在时区填写','Browser time zone')} · ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</small>
            </div>
            <div id="ma-daily" hidden>
              <div class="ma-fields ma-2"><label>${t('每天开始','From')}<input required id="m-daily-start" type="time"></label>
              <label>${t('每天结束','To')}<input required id="m-daily-end" type="time"></label></div>
              <small>${t('按服务器时区运行，可跨午夜','Server time zone, overnight supported')} · ${esc(data.zone||'')}</small>
            </div>
            <div id="ma-timeline"></div>
            ${heading(t('死亡后重生','After defeat'))}
            <div class="ma-fields ma-2">${num('respawn',t('等待时间（秒）','Delay (seconds)'),0,31536000)}
            <div class="ma-quick">${[0,60,300].map(n=>`<button type="button" data-respawn="${n}">${n?n+'s':t('不重生','Off')}</button>`).join('')}</div></div>
            ${help(t('设为 0 时，本场死亡后不再出现。到达结束时间立即退场，不算击杀。每日活动在下一场开始时满血出现。','Set zero to disable respawns within the current session. Expiry never counts as a kill. Daily sessions start at full HP.'))}
          </section>
          <section data-section="3" hidden>
            ${heading(t('生命与防御','Health and defence'))}
            <div class="ma-fields ma-2">${num('health',t('最大生命值','Maximum HP'),1,2147483647)}${num('def',t('防御力','Defence'))}</div>
            ${help(t('调整上限不会回满当前血量。降低上限后，当前血量最多保留至新上限。','Changing the cap will not heal a monster. Current HP is capped at the new maximum.'))}
            ${heading(t('攻击参数','Attack settings'))}
            <div class="ma-fields ma-3">${num('atk',t('攻击力','Attack'))}${num('aggro',t('警戒范围（米）','Alert radius (m)'),0,10000,'any')}${num('attack-range',t('攻击距离（米）','Reach (m)'),0,10000,'any')}</div>
            ${help(t('当前为玩家发起战斗。攻击参数会保存，怪物不会主动追击或伤害路人。','Combat is player-initiated. Attack parameters are stored. Monsters do not chase or damage passersby.'))}
            ${heading(t('击杀奖励','Defeat bonus'))}
            <div class="ma-fields ma-2">${num('exp',t('经验值','XP'))}</div>
          </section>
          <section data-section="4" hidden>
            ${heading(t('绑定奖励池','Reward pool'))}
            <label><select id="m-drop-pool" aria-label="${t('奖励池','Reward pool')}"></select></label>
            <div id="ma-stock"></div>
            <fieldset id="ma-reward-fields"><div class="ma-fields ma-2">
              ${num('drop-rate',t('掉落概率（%）','Drop chance (%)'),0,100)}
              ${num('drop-max',t('每人最多获得（次）','Per user limit'))}
              ${num('drop-expire',t('掉落保留时间（秒）','Drop expiry (seconds)'),1,604800)}
            </div></fieldset>
            ${help(t('击杀时按概率掉落，击杀者自动拾取。限领次数为 0 表示不限，概率为 0 或未绑定奖池时不掉落。掉落保留时间与怪物重生时间相互独立。','Drops are automatically collected by the victor. A limit of zero means unlimited. No drops without a pool or with zero chance. Drop expiry is separate from respawn time.'))}
          </section>
          </div>
        </div>
      </div>
      <footer class="ma-dialog-foot"><span role="alert" id="ma-error"></span>
        <button type="button" data-do="cancel">${t('取消','Cancel')}</button>
        <button type="submit" class="ma-primary" id="ma-save">${icon('check')}${t('保存怪物','Save monster')}</button>
      </footer>
    </form>`;
  }
  window.monsterEditorTemplate=template;
})();

(function adminMonsterEditor(){
  'use strict';
  const {t,esc,icon,mode,modes,pal,safeColor,request,paint,label,shapes,round,pt,data,load,endpoint,reset}=window.MonsterAdmin;
  const $=id=>document.getElementById(id);
  const dialog=$('monsterModal'), input=k=>$('m-'+k),val=k=>input(k).value,num=k=>Number(val(k));
  const values=['x','y','z'];
  const position=()=>Object.fromEntries(values.map(k=>[k,num(k)]));
  const activeMode=()=>val('patrol-mode');
  const schedule=()=>dialog.querySelector('[name="ma-schedule"]:checked').value;
  const dateText=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  const instant=k=>val(k)?new Date(val(k)).toISOString():null;
  let editing,initial,customTint,routeMode,map,busy,loadingPools;
  const error=msg=>{$('ma-error').textContent=msg};
  function randomFree(){
    let p;
    for(let i=0;i<48;i++){
      p={x:Math.round(Math.random()*160-80),y:1,z:Math.round(Math.random()*160-80)};
      if(!data.rows.some(m=>Math.hypot(m.spawn_position.x-p.x,m.spawn_position.z-p.z)<4))break;
    }
    return p;
  }
  function pane(n){
    for(const btn of dialog.querySelectorAll('[data-pane]'))btn.setAttribute('aria-pressed',String(+btn.dataset.pane===n));
    for(const el of dialog.querySelectorAll('[data-section]'))el.hidden=+el.dataset.section!==n;
    dialog.querySelector('.ma-panes').scrollTop=0;
    const tab=dialog.querySelector(`[data-pane="${n}"]`);
    tab.parentNode.scrollLeft=tab.offsetLeft-(tab.parentNode.offsetWidth-tab.offsetWidth)/2;
    if(n===1)updatePlot(true);
  }
  function readPoints(){
    return [...$('patrol-points').children].map(row=>Object.fromEntries(values.map((k,i)=>[k,+row.querySelectorAll('input')[i].value])));
  }
  function setPoints(points){
    $('patrol-points').innerHTML=points.map((p,i)=>`<div class="ma-point"><b>${i+1}</b>
      ${values.map(k=>`<label>${k.toUpperCase()}<input type="number" step="any" required min="-1000000" max="1000000" value="${esc(p[k])}"></label>`).join('')}
      <button type="button" data-up="${i}" ${i===0?'disabled':''} aria-label="${t('向前移动','Move up')}">↑</button>
      <button type="button" data-del="${i}" aria-label="${t('删除此点','Remove point')}">${icon('close')}</button></div>`).join('');
  }
  function place(p){
    const old=position();
    if($('patrol-points').children.length)setPoints(readPoints().map(q=>({x:round(q.x+p.x-old.x),y:q.y,z:round(q.z+p.z-old.z)})));
    for(const axis of values)input(axis).value=p[axis]??old[axis];
  }
  function addPoint(p){
    const points=readPoints();
    if(points.length===64)return error(t('最多设置 64 个点','Up to 64 points'));
    points.push({...p,y:num('y')});setPoints(points);update();
  }
  function updatePlot(focus){
    const home=position(),radius=activeMode()==='fixed'?0:num('move-range');
    const points=data.rows.filter(m=>m.id!==editing);
    map?.update({home,radius:Math.max(0,radius),points,path:activeMode()==='patrol'?readPoints():[]},focus);
    const count=points.filter(m=>pt(m.spawn_position)===pt(home)).length;
    $('ma-collision').textContent=count?t(`此位置已有 ${count} 只怪物，建议更换出生点。`,`${count} other monsters share this point.`):
      t('青色为出生点，橙色为其他怪物。Y 设为 1 时自动贴地。','Mint marks spawn, amber marks others. Y = 1 follows terrain.');
    $('ma-collision').classList.toggle('ma-warn',count>0);
  }
  function updatePreview(){
    const k=val('geometry-type'),tint=val('color');
    $('ma-hex').textContent=tint.toUpperCase();
    const hero=$('ma-hero');
    hero.style.setProperty('--tint',tint);
    Object.assign(hero.firstChild.dataset,{shape:k,tint});
    for(const btn of $('m-looks').children){
      const s=btn.dataset.shapeBtn,active=s===k;
      const color=active?tint:pal(s);
      btn.setAttribute('aria-pressed',String(active));
      btn.style.setProperty('--tint',color);
      btn.firstChild.dataset.tint=color;
    }
    paint(dialog);
  }
  function update(focus=false){
    const k=val('geometry-type'), movement=activeMode(), timing=schedule();
    const fixed=movement==='fixed',path=movement==='patrol';
    input('move-range').disabled=input('speed').disabled=fixed;
    $('patrol-path-editor').hidden=!path;
    const pin=dialog.querySelector('[data-do=place]'), trail=dialog.querySelector('[data-do=waypoint]');
    trail.hidden=!path;
    pin.setAttribute('aria-pressed',String(!routeMode||!path));trail.setAttribute('aria-pressed',String(path&&routeMode));
    $('ma-window').hidden=timing!=='window';$('ma-daily').hidden=timing!=='daily';
    const enabled=input('enabled').checked;
    $('ma-enabled-label').textContent=enabled?t('已启用','Enabled'):t('已暂停','Paused');
    const scheduleText=timing==='always'?t('常驻','Always'):timing==='window'?t('指定时段','Timed'):t('每日','Daily');
    let timeTip=t('启用后持续在场，死亡后按下方规则重生。','While enabled, the respawn setting applies at all times.');
    if(timing==='window'){
      const minutes=Math.round((Date.parse(val('ends'))-Date.parse(val('starts')))/60000);
      timeTip=minutes>0?t(`本场持续 ${minutes.toLocaleString()} 分钟`,`${minutes.toLocaleString()} min session`):t('结束时间必须晚于开始时间','End must follow start');
    }else if(timing==='daily'){
      const a=val('daily-start'),b=val('daily-end');
      timeTip=`${a} – ${b<a?t('次日 ','next day '):''}${b}`;
    }
    $('ma-timeline').innerHTML=icon('timer')+esc(timeTip);
    const pool=input('drop-pool').selectedOptions[0],bound=!!pool?.value;
    $('ma-reward-fields').disabled=!bound;
    const stock=pool?.dataset.remaining;
    $('ma-stock').classList.toggle('ma-warn',bound&&stock==='0');
    $('ma-stock').textContent=bound?(stock==='0'?t('奖池已空，请在经济系统中补充库存。','Pool empty. Restock in Economy.'):stock!=null?t(`可用库存 ${stock} 张`,`${stock} available`):t('库存未知','Unknown stock')):t('仅发放击杀经验','XP only');
    $('ma-name').textContent=val('type').trim()||label(k);
    $('ma-sub').textContent=`Lv.${num('level')} · ${label(k)}`;
    $('ma-summary').innerHTML=[
      [t('出生点 X, Z','Spawn X, Z'),pt(position())],
      [t('活动方式','Movement'),modes()[movement]+(fixed?'':` · ${num('move-range')} m`)],
      [t('出现时间','Schedule'),scheduleText],
      [t('最大生命值','Max HP'),num('health').toLocaleString()],
      [t('掉落概率','Drop chance'),bound?`${num('drop-rate')}%`:t('无奖池','No pool')]
    ].map(([key,v])=>`<div><dt>${key}</dt><dd>${esc(v)}</dd></div>`).join('');
    updatePlot(focus);
  }
  function read(){
    const timing=schedule(), movement=activeMode();
    return {
      monsterType:val('type').trim(),level:num('level'),geometryType:val('geometry-type'),geometryColor:val('color'),
      enabled:input('enabled').checked,maxHealth:num('health'),attackPower:num('atk'),defense:num('def'),rewardExp:num('exp'),
      aggroRange:num('aggro'),attackRange:num('attack-range'),moveSpeed:num('speed'),moveRange:num('move-range'),
      motionEnabled:movement!=='fixed',patrolMode:movement,patrolPath:movement==='patrol'?readPoints():null,
      spawnPosition:position(),scheduleMode:timing,respawnSeconds:num('respawn'),
      startsAt:timing==='window'?instant('starts'):null,endsAt:timing==='window'?instant('ends'):null,
      dailyStart:timing==='daily'?val('daily-start'):null,dailyEnd:timing==='daily'?val('daily-end'):null,
      dropPoolId:val('drop-pool')||null,dropMaxPerUser:num('drop-max'),dropRate:num('drop-rate')/100,dropExpireSeconds:num('drop-expire')
    };
  }
  function payload(){
    const body=read();
    if(!editing)return body;
    const diff=Object.fromEntries(Object.entries(body).filter(([key,v])=>JSON.stringify(v)!==JSON.stringify(initial[key])));
    // 存量怪物的旧 patrol_mode 可能与静止状态不一致，切换时须连同路径一并提交。
    if('patrolMode' in diff || 'motionEnabled' in diff){
      for(const key of ['patrolMode','motionEnabled','patrolPath'])diff[key]=body[key];
    }
    return diff;
  }
  function validate(){
    if(!val('type').trim()){pane(0);input('type').focus();return t('请填写怪物名称','Name is required')}
    for(const field of dialog.querySelectorAll('input:invalid')){
      if(field.closest('#ma-window[hidden],#ma-daily[hidden],#patrol-path-editor[hidden]'))continue;
      pane(+field.closest('[data-section]').dataset.section);
      field.focus();return field.validationMessage;
    }
    const body=read();
    if(body.patrolMode!=='fixed'&&(!body.moveSpeed||!body.moveRange)){
      pane(1);return t('移动时半径和速度必须大于 0','Movement needs positive radius and speed');
    }
    if(body.patrolPath){
      const path=body.patrolPath, home=body.spawnPosition;
      if(new Set(path.map(p=>p.x+','+p.z)).size<2){pane(1);return t('至少设置两个不同的巡逻点','Choose at least two different points')}
      const i=path.findIndex(p=>Math.hypot(p.x-home.x,p.z-home.z)>body.moveRange+.000001);
      if(i>=0){pane(1);return t(`巡逻点 ${i+1} 超出活动半径`,`Point ${i+1} lies outside the radius`)}
    }
    if(body.scheduleMode==='window'&&body.endsAt<=body.startsAt){pane(2);return t('结束时间必须晚于开始时间','End must follow start')}
    if(body.scheduleMode==='daily'&&body.dailyStart===body.dailyEnd){pane(2);return t('每日起止时间不能相同','Start and end must differ')}
  }
  async function save(e){
    e.preventDefault();if(busy)return;
    const message=validate();if(message)return error(message);
    const changes=payload();
    if(!Object.keys(changes).length)return close();
    busy=true;$('ma-save').disabled=true;
    try{
      const saved=await request(endpoint+(editing?encodeURIComponent(editing):'spawn'),editing?'PUT':'POST',changes);
      dialog.close();if(!editing)reset(saved.monsterId);
      showToast(editing?t('怪物已更新','Monster updated'):t('怪物已创建','Monster created'));await load();
    }catch(err){error(err.message)}finally{busy=false;$('ma-save').disabled=false}
  }
  function close(){
    if(!busy)dialog.close();
  }
  function init(m,copy){
    const p=copy||!m?randomFree():m.spawn_position;
    const k=shapes.includes(m?.geometry_type)?m.geometry_type:'slime';
    const now=Date.now()+data.offset;
    const fields={
      type:(m?.monster_type||'')+(copy?t(' 副本',' copy'):''),level:m?.level??1,'geometry-type':k,color:safeColor(m?.geometry_color,k),
      health:m?.max_health??50,atk:m?.attack_power??8,def:m?.defense??0,exp:m?.reward_exp??10,
      speed:m?.move_speed??2,aggro:m?.aggro_range??10,'attack-range':m?.attack_range??1.5,'move-range':m?.move_range??10,
      'patrol-mode':m?mode(m):'random',respawn:m?.respawn_seconds??60,
      'drop-max':m?.drop_max_per_user??1,'drop-rate':Math.round((m?.drop_rate??.3)*100),'drop-expire':m?.drop_expire_seconds??120,
      starts:dateText(new Date(m?.starts_at||now+60000)),ends:dateText(new Date(m?.ends_at||now+16*60000)),
      'daily-start':m?.daily_start||'20:00','daily-end':m?.daily_end||'20:15',
      x:p.x,y:p.y,z:p.z
    };
    for(const [key,v] of Object.entries(fields))input(key).value=v;
    input('enabled').checked=copy?false:m?.enabled!==false;
    const timing=m?.schedule_mode||'always';
    dialog.querySelector(`input[value="${timing}"]`).checked=true;
    const points=Array.isArray(m?.patrol_path)?m.patrol_path:[];
    setPoints(copy?points.map(q=>({...q,x:q.x+p.x-m.spawn_position.x,z:q.z+p.z-m.spawn_position.z})):points);
    const sel=input('drop-pool');sel.add(new Option(t('不绑定奖池','No reward pool'),''));
    if(m?.drop_pool_id)sel.add(new Option(window.i18n.content('rewardPool',m.pool_name)||t('原奖池','Current pool'),m.drop_pool_id,true,true));
    sel.disabled=true;
    loadingPools=request('/api/inventory/pools').then(res=>{
      if(!sel.isConnected)return;
      for(const pool of res.pools||[]){
        let opt=Array.from(sel.options).find(o=>o.value===pool.id);
        if(!opt){opt=new Option(window.i18n.content('rewardPool',pool.pool_name),pool.id);sel.add(opt)}
        opt.dataset.remaining=pool.available_codes??0;
      }
      update();
    }).catch(()=>{if(sel.isConnected)$('ma-stock').textContent=t('奖池加载失败，保留原配置','Pool list unavailable. Existing selection kept.')})
      .finally(()=>{sel.disabled=false});
  }
  function choose(k){
    input('geometry-type').value=k;
    if(!customTint)input('color').value=pal(k);
    updatePreview();update();
  }
  function open(m=null,copy=false){
    editing=copy?null:m?.id;
    customTint=!!m&&m.geometry_color!==pal(m.geometry_type);
    const title=editing?t('编辑怪物','Edit monster'):copy?t('复制新建','Duplicate monster'):t('新建怪物','New monster');
    dialog.innerHTML=monsterEditorTemplate(title);
    init(m,copy);
    routeMode=activeMode()==='patrol';
    initial=read();
    dialog.showModal();
    map=MonsterMap.attach($('ma-pick-map'),p=>{
      error('');
      if(routeMode&&activeMode()==='patrol')addPoint(p);
      else{place(p);update(true)}
    });
    pane(0);updatePreview();update(true);
    if(!m)input('type').focus();
  }
  dialog.onclose=()=>{map?.dispose();map=null};
  dialog.oncancel=e=>{e.preventDefault();close()};
  dialog.onsubmit=save;
  dialog.oninput=e=>{
    error('');
    const id=e.target.id;
    if(id==='m-geometry-type')return choose(val('geometry-type'));
    if(id==='m-patrol-mode')routeMode=activeMode()==='patrol';
    if(id==='m-color'){customTint=true;updatePreview()}
    update(['m-move-range','m-patrol-mode','m-x','m-z'].includes(id));
  };
  dialog.onclick=e=>{
    const btn=e.target.closest('button');if(!btn||btn.type==='submit')return;
    const {do:op,pane:index,shapeBtn,up,del,respawn}=btn.dataset;
    if(op==='cancel')return close();
    if(index!=null)return pane(+index);
    error('');
    if(shapeBtn)return choose(shapeBtn);
    if(op==='palette'){customTint=false;return choose(val('geometry-type'))}
    if(op==='place'||op==='waypoint')routeMode=op==='waypoint';
    if(op==='random')place(randomFree());
    if(respawn!=null)input('respawn').value=respawn;
    if(op==='add'){
      const angle=readPoints().length*2.4,r=num('move-range')*.65;
      addPoint({x:round(num('x')+r*Math.cos(angle)),z:round(num('z')+r*Math.sin(angle))});
      $('patrol-points').lastElementChild?.scrollIntoView({block:'nearest'});return;
    }
    if(del!=null||up!=null){
      const points=readPoints();
      if(del!=null)points.splice(+del,1);
      else points.splice(up-1,0,points.splice(+up,1)[0]);
      setPoints(points);
    }
    update(op==='random');
  };
  window.MonsterEditor={open};
  window.closeMonsterModal=close;
  window.monsterSavePayload=payload;
})();
