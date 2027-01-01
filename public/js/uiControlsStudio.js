// 独立 UI 控件管理器。试按区只产生本地反馈，不挂接主世界业务。
window.UIControlsStudio = (() => {
  'use strict';
  const theme = window.UIButtonTheme;
  const {svg} = theme;
  const t = (zh,en) => window.i18n?.getCurrentLocale?.()==='en-US' ? en : zh;
  const esc = s => String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
  const state = {panel:'theme', mode:'edit', backdrop:'day', heat:false, zoom:1, search:'', filter:'all', collapsed:new Set()};
  const id = s=>document.getElementById(s);
  const action = (key,label,icon,active=false) => `<button type="button" class="u-tool" data-action="${key}" title="${label}" aria-label="${label}" aria-pressed="${active}">${icon?svg(icon):''}<span>${label}</span></button>`;
  function list(ui,box) {
    const controls=ui.getFilteredControls();
    const previous=box.querySelector('.u-items')?.scrollTop || 0;
    const filters=[['all',t('全部','All')],['show',t('可见','Visible')],['hide',t('隐藏','Hidden')],['dirty',t('已修改','Changed')]];
    box.innerHTML=`<div class="u-lhead"><div><b>${t('控件列表','Controls')}</b><small>${controls.length}</small></div>
      <label>${svg('search')}<input type="search" aria-label="${t('搜索控件','Find a control')}" placeholder="${t('搜索名称或 ID','Search by name or ID')}" value="${esc(state.search)}"></label>
      <div class="u-seg">${filters.map(([k,label])=>action(k,label,'',state.filter===k)).join('')}</div></div><div class="u-items"></div>`;
    const target=box.querySelector('.u-items');
    const cats={general:t('通用控件','Shared'),desktop:t('桌面专用','Desktop'),mobile:t('手机专用','Mobile'),vr:t('VR 专用','VR only')};
    function draw(){
      const matched=controls.filter(c=>[ucControlName(c),c.control_name,c.control_id].join(' ').toLowerCase().includes(state.search.trim().toLowerCase())
        && (state.filter==='all' || (state.filter==='dirty' ? ui.isDirty(c.control_id) : !!c.is_visible===(state.filter==='show'))));
      target.innerHTML=[ui.previewMode,'general'].map(cat=>{
        const rows=matched.filter(c=>c.category===cat);
        if(!rows.length) return '';
        return `<details data-cat="${cat}" ${state.collapsed.has(cat)&&!state.search?'':'open'}><summary>${cats[cat]} · ${rows.length}</summary>`+
          rows.map(c=>{
            const key=c.control_id, selected=ui.currentControl?.control_id===key;
            const eye=c.is_visible?t('隐藏','Hide'):t('显示','Show');
            return `<div class="u-item ${selected?'is-selected':''} ${!c.is_visible?'is-off':''}" data-control-id="${esc(key)}">
              <button type="button" class="u-select" aria-pressed="${selected}" title="${esc(ucControlName(c))} · ${esc(key)}">${svg(theme.resolve(c).icon)}
                <span>${esc(ucControlName(c))}</span></button>
              ${ui.isDirty(key)?`<i title="${t('未保存','Unsaved')}"></i>`:''}
              <button type="button" class="u-eye" title="${eye}" aria-label="${eye} ${esc(ucControlName(c))}">${svg(c.is_visible?'eye':'hidden')}</button></div>`;
          }).join('')+'</details>';
      }).join('')||`<div class="ui-editor-placeholder">${t('没有匹配的控件','No matching controls')}</div>`;
      target.querySelectorAll('details').forEach(d=>d.ontoggle=()=>{
        if(!state.search&&d.isConnected) state.collapsed[d.open?'delete':'add'](d.dataset.cat);
      });
    }
    draw();
    target.scrollTop=previous;
    box.querySelector('input').oninput=e=>{state.search=e.target.value;draw()};
    box.querySelector('.u-seg').onclick=e=>{
      const btn=e.target.closest('button');
      if(!btn)return;
      state.filter=btn.dataset.action;
      box.querySelectorAll('.u-tool').forEach(b=>b.setAttribute('aria-pressed',String(b===btn)));
      draw();
    };
    target.onclick=e=>{
      const row=e.target.closest('.u-item');
      if(!row || ui.busy)return;
      const c=controls.find(item=>item.control_id===row.dataset.controlId);
      if(e.target.closest('.u-eye')){
        c.is_visible=!c.is_visible;
        ui.markUnsaved(true);
        if(ui.currentControl===c)ui.renderEditor();
        ui.updatePreview();
      } else ui.selectControl(c.control_id);
    };
  }

  function buttonFace(c){
    const el=document.createElement('div');
    el.className='u-face';
    const key=c.control_id;
    const text={portal_btn:t('世界传送门','World Portal'), federation_portal_btn:t('联邦传送','Federation'), wi_fab:t('玩法 (T)','Activities (T)')};
    const legacy={portal_btn:'🌀', federation_portal_btn:'🌍', wi_fab:'🎮',btn_profile:'👤',btn_language:'🌐',btn_inventory:'🎒',skill_voice_btn:'🎤',mobile_jump_btn:'⬆️',mobile_sprint_btn:'⚡',mobile_camera_toggle_btn:'📷',mobile_turn_left_btn:'↶',mobile_turn_right_btn:'↷'};
    el.dataset.button=key;
    theme.apply(el,c);
    if(el.classList.contains('g-btn')) el.textContent=text[key]||'';
    else {
      el.classList.add('u-legacy');
      el.textContent=[legacy[key]||'●',text[key]].filter(Boolean).join(' ');
      for(const [k,v] of Object.entries(theme.config(c))) {
        if(/^(background(Color)?|color|border(Color|Width|Radius)?|boxShadow|fontSize)$/.test(k))el.style[k]=v;
      }
    }
    return el;
  }
  function setStyle(c,options){
    const config={...theme.config(c)};
    delete config.buttonTheme;
    if (Object.keys(options).length || theme.options({style_config:config}).preset==='legacy') config.buttonTheme=options;
    c.style_config=config;
  }
  function updateFace(ui,c){
    const specimen=id('u-sample');
    if(specimen) specimen.replaceChildren(buttonFace(c));
    const el=Array.from(document.querySelectorAll('#ui-preview-screen .ui-preview-control')).find(item=>item.dataset.controlId===c.control_id);
    el?.querySelector('.u-face')?.replaceWith(buttonFace(c));
    inspect(ui);
  }

  function appearance(ui,container,c){
    const s=theme.resolve(c);
    const labels={auto:t('默认','Default'),glass:t('深色玻璃','Glass'),accent:t('强调色','Accent'),legacy:t('原有','Classic')};
    const fields=[['fill',t('底色','Fill')],['symbol',t('图标色','Icon')],['edge',t('描边色','Outline')]];
    if(s.isText)fields.push(['ink',t('文字色','Text')]);
    const sliders=[['alpha',t('底色不透明度','Opacity'),100,'%'],['radius',t('圆角','Radius'),50,'px'],['line',t('描边','Outline'),4,'px']];
    const names=[t('个人资料','Profile'),t('物品','Bag'),t('语言','Language'),t('传送门','Portal'),t('联邦','Federation'),t('玩法','Activities'),t('语音','Voice'),t('跳跃','Jump'),t('视角','Camera'),t('冲刺','Sprint'),t('左转','Turn left'),t('右转','Turn right')];
    container.innerHTML=`<div id="u-sample" class="${s.isText?'labeled':''}"></div>
      <p class="u-note">${c.category==='general'?t('外观在各端共用，位置和大小单独调整。','Shared across platforms. Layout is separate.'):t('当前控件的外观','Style for this control')}</p>
      <div class="u-hd">${t('样式预设','Preset')}</div>
      <div class="u-seg u-presets">${Object.entries(labels).map(([k,v])=>action(k,v,'',s.preset===k)).join('')}</div>
      ${s.preset==='legacy'?`<p class="u-note">${t('使用原有按钮外观。选择其他预设可继续自定义。','Select a different preset to customize.')}</p>`:`
        <div class="u-hd">${t('图标','Icon')}</div>
        <div class="u-icons">${theme.icons.map((icon,i)=>action(icon,names[i],icon,s.icon===icon)).join('')}</div>
        <div class="u-colors">${fields.map(([k,label])=>`<label><input type="color" data-style="${k}" value="${s[k]}">${label}</label>`).join('')}</div>
        ${sliders.map(([k,label,max,unit])=>`<label class="u-slider"><span>${label}</span><input type="range" min="0" max="${max}" data-style="${k}" value="${s[k]}" data-unit="${unit}"><output>${s[k]}${unit}</output></label>`).join('')}
        <label class="u-check"><input type="checkbox" data-style="shadow" ${s.shadow?'checked':''}>${t('投影','Shadow')}</label>`}
      <div class="u-copybar"><button type="button" id="u-copy" class="btn btn-secondary">${svg('copy')}${t('复制到…','Copy to…')}</button>
        <button type="button" id="u-clear" class="btn btn-secondary">${svg('undo')}${t('恢复默认外观','Reset look')}</button></div>`;
    id('u-sample').append(buttonFace(c));
    container.querySelector('.u-presets').onclick=e=>{
      const b=e.target.closest('button'); if(!b)return;
      const preset=b.dataset.action;
      const icon=theme.options(c).icon;
      const opts=preset==='auto'?{}:{preset};
      if(icon)opts.icon=icon;
      setStyle(c,opts);
      ui.markUnsaved(true);
      appearance(ui,container,c);
      ui.updatePreview();
    };
    const icons=container.querySelector('.u-icons');
    if(icons) icons.onclick=e=>{
      const b=e.target.closest('button'); if(!b)return;
      const opts={...theme.options(c),icon:b.dataset.action};
      if(opts.icon===theme.resolve({...c,style_config:{}}).icon)delete opts.icon;
      setStyle(c,opts);
      icons.querySelectorAll('button').forEach(a=>a.setAttribute('aria-pressed',String(a===b)));
      ui.markUnsaved(true);
      updateFace(ui,c);
    };
    container.querySelectorAll('[data-style]').forEach(input=>{
      input.oninput=()=>{
        const k=input.dataset.style;
        const opts=theme.options(c);
        opts[k]=input.type==='checkbox'?input.checked:input.type==='range'?Number(input.value):input.value;
        if(input.type==='range')input.nextElementSibling.value=input.value+input.dataset.unit;
        setStyle(c,opts); ui.markUnsaved(); updateFace(ui,c);
      };
    });
    id('u-clear').onclick=()=>{
      setStyle(c,{});ui.markUnsaved(true);appearance(ui,container,c);ui.updatePreview();
    };
    id('u-copy').disabled=s.preset==='legacy';
    id('u-copy').onclick=()=>copyDialog(ui,c);
  }

  function copyDialog(ui,c){
    const targets=ui.controls.filter(x=>x!==c&&theme.supported(x));
    const dlg=document.createElement('dialog');
    dlg.className='u-dialog';
    dlg.innerHTML=`<form method="dialog">
      <h3>${t('复制按钮外观','Copy appearance')}</h3>
      <p class="u-note">${t('保留目标的图标、文字和布局。复制后需保存全部。','Keep icons, labels and layouts. Save all to apply changes.')}</p>
      <div>${targets.map((item,i)=>`<label class="u-check"><input type="checkbox" value="${i}">${esc(ucControlName(item))} <small>${esc(ui.categories.find(cat=>cat.value===item.category)?.label)}</small></label>`).join('')}</div>
      <footer><button class="btn" value="cancel">${t('取消','Cancel')}</button><button class="btn" value="copy" disabled>${t('复制外观','Copy')}</button></footer>
      </form>`;
    document.body.appendChild(dlg);
    const checked=()=>Array.from(dlg.querySelectorAll('input:checked'));
    dlg.onchange=()=>dlg.querySelector('[value=copy]').disabled=!checked().length;
    dlg.onclose=()=>{
      if(dlg.returnValue==='copy'){
        const {icon,isText,...opts}=theme.resolve(c);
        // 复制实际显示的颜色，避免“默认”在跳跃键和工具键上解析成不同颜色。
        if(opts.preset==='auto')opts.preset=c.control_id==='mobile_jump_btn'?'accent':'glass';
        for (const input of checked()){
          const dest=targets[Number(input.value)];
          setStyle(dest,{...opts,icon:theme.resolve(dest).icon});
        }
        ui.markUnsaved(true);ui.updatePreview();
        ui.showSuccess(t('已复制到草稿，请保存全部','Copied to drafts. Save all to apply.'));
      }
      dlg.remove();
    };
    dlg.showModal();
  }

  function editor(ui,box){
    if(!box)return;
    const c=ui.currentControl;
    if(!c){box.innerHTML=`<div class="ui-editor-placeholder">${t('请选择一个控件进行编辑','Select a control to edit')}</div>`;return}
    const supported=theme.supported(c);
    const value=key=>esc(ui.getFieldValue(c,key));
    const row=(title,key,field,cls='')=>`<div class="ui-form-row ${cls}"><label id="ui-edit-${key}-label" for="ui-edit-${key}">${title}</label>${field}</div>`;
    const input=(title,key,v)=>row(title,key,`<input type="text" id="ui-edit-${key}" value="${v}">`);
    const select=(title,key,v,items)=>row(title,key,`<select id="ui-edit-${key}">${items.map(([val,label])=>`<option value="${val}" ${val===v?'selected':''}>${esc(label)}</option>`).join('')}</select>`);
    const current=ui.previewMode==='mobile'?(ui.mobileOrientation==='landscape'?t('手机横屏','Landscape'):t('手机竖屏','Portrait')):t('桌面与 VR','Desktop and VR');
    box.innerHTML=`<div class="u-ins-head"><div><h3>${esc(ucControlName(c))}</h3><code>${esc(c.control_id)}</code></div>
      <label class="u-check"><input id="ui-edit-visible" type="checkbox" ${c.is_visible?'checked':''}>${t('可见','Visible')}</label></div>
      ${supported?`<div class="u-seg u-tabs">${action('theme',t('外观','Appearance'),'') }${action('layout',t('布局','Layout'),'')}</div>`:''}
      <div class="u-scroll">
        <div id="u-theme" hidden></div>
        <div id="u-layout">
          <div class="u-hd">${current} · ${t('位置与大小','Position and size')}</div>
          <div class="u-pairs">
          ${input('X','pos-x',value('position_x'))}${input('Y','pos-y',value('position_y'))}
          ${input(t('宽度','Width'),'width',value('width'))}${input(t('高度','Height'),'height',value('height'))}
          ${select(t('水平对齐','Horizontal'),'h-align',c.h_align||'left',[['left',t('左对齐','Left')],['right',t('右对齐','Right')]])}
          ${select(t('垂直对齐','Vertical'),'v-align',c.v_align||'top',[['top',t('顶部对齐','Top')],['bottom',t('底部对齐','Bottom')]])}
          ${select(t('定位方式','Position'),'position-type',c.position_type,[['fixed','Fixed'],['absolute','Absolute']])}
          ${row(t('层级','Z-index'),'z-index',`<input id="ui-edit-z-index" type="number" min="0" max="9999" value="${esc(c.z_index)}">`)}
          </div><p class="u-note">${t('对齐方向和可见性各端共用。尺寸可用 px 或 %。','Alignment and visibility are shared. Use px or %.')}</p>
          <details><summary>${t('基本设置','Properties')}</summary>
            ${input(t('控件名称','Name'),'name',esc(c.control_name))}
            ${select(t('控件类型','Type'),'type',c.control_type,ui.controlTypes.map(k=>[k.value,k.label]))}
            ${select(t('分类','Category'),'category',c.category,ui.categories.map(k=>[k.value,k.label]))}
            ${input(t('关联模块','Module'),'module',esc(c.related_module))}
            ${row(t('描述','Description'),'description',`<textarea id="ui-edit-description" rows="3">${esc(c.description)}</textarea>`)}
          </details>
          <details><summary>${t('更多操作','More actions')}</summary>
            <div class="u-copybar"><button id="ui-reset-btn" class="btn">${t('重置各端布局','Reset layouts')}</button>
              <button id="ui-delete-btn" class="btn btn-danger">${t('删除控件','Delete')}</button></div>
          </details>
        </div>
      </div>
      <div class="u-foot"><button class="btn" id="ui-discard-btn">${t('放弃修改','Discard')}</button>
      <button class="btn" id="ui-save-btn">${svg('save')}${t('保存当前','Save current')}</button></div>`;
    function switchTab(tab){
      id('u-theme').hidden=tab!=='theme';
      id('u-layout').hidden=tab==='theme';
      box.querySelectorAll('.u-tabs button').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.action===tab)));
      box.querySelector('.u-scroll').scrollTop=0;
    }
    if(supported){
      appearance(ui,id('u-theme'),c);
      box.querySelector('.u-tabs').onclick=e=>{
        const b=e.target.closest('button'); if(!b)return;
        state.panel=b.dataset.action;switchTab(state.panel);
      };
    }
    switchTab(supported?state.panel:'layout');
    box.querySelectorAll('[id^=ui-edit-]:is(input,select,textarea)').forEach(field=>{
      const change=()=>{
        ui.updatePreviewFromEditor(field);
        if(field.id==='ui-edit-name')box.querySelector('h3').textContent=ucControlName(c);
      };
      field.addEventListener('input',change);
      field.addEventListener('change',()=>{
        change();
        if(field.id==='ui-edit-z-index')field.value=c.z_index;
      });
    });
    id('ui-save-btn').onclick=()=>ui.saveCurrentControl();
    id('ui-discard-btn').onclick=()=>ui.discardCurrentControl();
    id('ui-reset-btn').onclick=()=>ui.resetCurrentControl();
    id('ui-delete-btn').onclick=()=>ui.deleteControl();
    ui.updatePositionLabels();
    ui.showUnsavedIndicator();
  }

  let observer;
  function canvas(ui,box){
    if(!box)return;
    const mobile=ui.previewMode==='mobile', vr=ui.previewMode==='vr';
    const [width,height]=mobile?(ui.mobileOrientation==='landscape'?[667,375]:[375,667]):vr?[800,450]:[1920,1080];
    const platform=mobile?t('手机','Mobile'):vr?'VR':t('桌面','Desktop');
    const platformKey=width+'x'+height;
    if(state.platformKey!==platformKey) state.zoom=1;
    state.platformKey=platformKey;
    const tools=[
      ['grid',t('网格','Grid'),'grid'],['day',t('日景','Day'),'sun'],['night',t('夜景','Night'),'moon']
    ];
    box.innerHTML=`<div class="u-bar">
      <div class="u-seg">${action('edit',t('编辑','Edit'),'edit') }${action('try',t('试按','Try'),'play')}</div>
      <div class="u-seg u-backdrops">${tools.map(a=>action(...a)).join('')}</div>
      ${action('heat',t('热区','Hit areas'),'target')}
    </div>
    <div class="u-stage"><div class="ui-preview-frame">
      <div id="ui-preview-screen" class="ui-preview-screen" style="width:${width}px;height:${height}px"></div>
    </div></div>
    <div class="u-strip"><span>${platform} · ${width} × ${height}</span>
      <button type="button" id="u-issues" hidden></button>
      <div class="u-zoom"><button data-action="minus" aria-label="${t('缩小','Zoom out')}">−</button><output></output><button data-action="plus" aria-label="${t('放大','Zoom in')}">+</button>
      ${action('fit',t('适应窗口','Fit'),'fit')}</div>
    </div><div class="u-caption" role="status"></div>`;
    const stage=box.querySelector('.u-stage');
    const frame=box.querySelector('.ui-preview-frame');
    const center=()=>{stage.scrollLeft=(stage.scrollWidth-stage.clientWidth)/2;stage.scrollTop=(stage.scrollHeight-stage.clientHeight)/2};
    function sync(){
      box.querySelectorAll('.u-bar button').forEach(btn=>btn.setAttribute('aria-pressed',String([state.mode,state.backdrop,state.heat?'heat':null].includes(btn.dataset.action))));
      frame.dataset.bg=state.backdrop;
      box.classList.toggle('u-testing',state.mode==='try');
      box.classList.toggle('u-heat',state.heat);
      caption();
    }
    function command(e){
      const cmd=e.target.closest('[data-action]')?.dataset.action;
      if(!cmd)return;
      if(cmd==='edit'||cmd==='try'){state.mode=cmd;ui.updatePreview()}
      if(tools.some(([key])=>key===cmd))state.backdrop=cmd;
      if(cmd==='heat')state.heat=!state.heat;
      if(['fit','plus','minus'].includes(cmd)){
        state.zoom=cmd==='fit'?1:Math.min(4,Math.max(.5,state.zoom+(cmd==='plus'?.25:-.25)));
        fit(ui);center();
      }
      sync();
    }
    box.querySelector('.u-bar').onclick=command;
    box.querySelector('.u-zoom').onclick=command;
    observer?.disconnect();
    observer=new ResizeObserver(()=>fit(ui));
    observer.observe(stage);
    sync();fit(ui);ui.updatePreview();
  }
  function fit(ui){
    const screen=id('ui-preview-screen'), stage=screen?.closest('.u-stage');
    if(!stage||!stage.clientWidth)return;
    const width=parseFloat(screen.style.width),height=parseFloat(screen.style.height);
    const ratio=Math.min((stage.clientWidth-28)/width,(stage.clientHeight-28)/height,1.2);
    ui.previewScale=Math.max(.04,ratio*state.zoom);
    const frame=screen.parentElement;
    frame.style.width=width*ui.previewScale+'px';frame.style.height=height*ui.previewScale+'px';
    screen.style.transform='scale('+ui.previewScale+')';
    screen.style.setProperty('--u-handle',12/ui.previewScale+'px');
    const box=stage.parentElement;
    box.querySelector('output').textContent=Math.round(ui.previewScale*100)+'%';
    box.querySelector('[data-action=minus]').disabled=state.zoom<=.5;
    box.querySelector('[data-action=plus]').disabled=state.zoom>=4;
  }
  function caption(text){
    const el=document.querySelector('.u-caption');
    if(el) el.textContent=text || (state.mode==='edit'?t('选中控件后拖动位置，拖动右下角调整大小','Select to move. Drag the corner to resize.'):t('仅试按，不会触发传送或开启麦克风','Preview only. No teleport or microphone access.'));
  }
  function inspect(ui){
    const screen=id('ui-preview-screen'),button=id('u-issues');
    if(!screen||!button)return;
    const items=[...screen.children].filter(n=>n.dataset.controlId);
    const issues=[];
    const rects=items.map(el=>el.getBoundingClientRect());
    const s=screen.getBoundingClientRect();
    const name=el=>ucControlName(ui.controls.find(c=>c.control_id===el.dataset.controlId));
    items.forEach((el,i)=>{
      const r=rects[i];
      if(r.left<s.left-1||r.top<s.top-1||r.bottom>s.bottom+1||r.right>s.right+1)issues.push([el,name(el)+t(' 超出画布',' out of bounds')]);
      for(let j=0;j<i;j++){
        const b=rects[j];
        if(Math.min(r.right,b.right)-Math.max(r.left,b.left)>1 && Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>1)
          issues.push([el,name(el)+' × '+name(items[j])]);
      }
    });
    button.hidden=!issues.length;
    button.textContent=t('布局提醒 ','Check ')+issues.length;
    button.title=issues.map(i=>i[1]).join('\n');
    let cursor=0;
    button.onclick=()=>{
      const [el,message]=issues[cursor++%issues.length];
      caption(message);
      if(state.mode==='edit')ui.selectControl(el.dataset.controlId);
      el.scrollIntoView({block:'nearest',inline:'nearest'});
    };
  }
  function tryButton(el,c){
    el.tabIndex=0;
    el.setAttribute('role','button');el.setAttribute('aria-label',ucControlName(c));
    const pad=el.querySelector('.g-dpad canvas');
    let pressed=false,dir=null,sprint=false;
    function feedback(e){
      if(!pressed)return;
      if(!pad)return;
      const r=el.getBoundingClientRect();
      const scale=r.width/el.offsetWidth;
      const radius=Math.min(pad.parentElement.clientWidth,pad.parentElement.clientHeight)/2-2;
      const x=(e.clientX-r.left-r.width/2)/scale,y=(e.clientY-r.top-r.height/2)/scale;
      if(dir===null)dir=Math.hypot(x,y)<=MobileDpad.DEAD_ZONE*radius?0:Math.abs(x)>Math.abs(y)?(x<0?3:4):(y<0?1:2);
      sprint=dir===1&&y<=-MobileDpad.SPRINT_LINE*radius+(sprint?6:0);
      window.MobileDpad?.draw(pad,{dir,sprint});
      caption(sprint?t('加速','Sprint'):['',t('前进','Forward'),t('后退','Backward'),t('左转','Left'),t('右转','Right')][dir]);
    }
    function start(e){
      const face=el.querySelector('.u-face');
      pressed=true;
      face?.classList.add('g-pressed');
      if(c.control_id==='skill_voice_btn')face?.classList.add('listening');
      caption(t('试按 · ','Preview · ')+(c.control_id==='skill_voice_btn'?t('说话中','Speaking'):ucControlName(c)));
      if(e.pointerId!==undefined){el.setPointerCapture(e.pointerId);feedback(e)}
    }
    function end(){
      if(!pressed)return;
      pressed=false;dir=null;sprint=false;el.querySelector('.u-face')?.classList.remove('g-pressed','listening');
      if(pad)window.MobileDpad?.draw(pad);
      caption();
    }
    el.addEventListener('pointerdown',start);
    el.addEventListener('pointermove',feedback);
    el.addEventListener('lostpointercapture',end);
    el.addEventListener('blur',end);
    el.onkeydown=e=>{if([' ','Enter'].includes(e.key)){e.preventDefault();start(e)}};
    el.onkeyup=end;
  }
  function drawPads(ui){
    const screen=id('ui-preview-screen');
    if(!screen)return;
    screen.querySelectorAll('.g-dpad canvas').forEach(c=>window.MobileDpad?.draw(c));
    if(state.mode==='try'){
      const map=new Map([...screen.children].map(el=>[el.dataset.controlId,el]));
      theme.protectTouchTargets(key=>map.get(key),screen.getBoundingClientRect(),ui.previewScale);
    }
    inspect(ui);
  }
  return {list,editor,canvas,fit,buttonFace,drawPads,tryButton,state};
})();

