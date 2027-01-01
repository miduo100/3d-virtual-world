/**
 * 主世界与控件编辑器使用同一份按钮外观定义。位置、尺寸和显隐由布局配置负责。
 */
(() => {
  'use strict';
  const paths = {
    profile: '<circle cx="12" cy="8" r="4"/><path d="M4.5 21v-1.4c0-3 3-5.1 7.5-5.1s7.5 2.1 7.5 5.1V21"/>',
    bag: '<path d="M5 20v-9a7 7 0 0 1 14 0v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM10 4V3a2 1 0 0 1 4 0v1M3 13v5m18-5v5M9 9h6M8 18v-4h8v4"/>',
    lang: '<circle cx="12" cy="12" r="9.2"/><ellipse cx="12" cy="12" rx="4.2" ry="9.2"/><path d="M3 12h18"/>',
    gate: '<path d="M3 21h18M5 18V9a7 7 0 0 1 14 0v9M8.5 18V9a3.5 3.5 0 1 1 7 0v9"/><path d="M12 11v5m-2-2.5h4" stroke-width="1.3"/>',
    fed: '<path d="m10 6-5 9m14 0-5-9M8 18h8"/><circle cx="12" cy="4.5" r="2.6"/><circle cx="5" cy="18" r="2.7"/><circle cx="19" cy="18" r="2.7"/>',
    mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6"/>',
    camera: '<path d="M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/>',
    jump: '<path d="M12 16V3m-6 6 6-6 6 6M4 20h16"/>',
    sprint: '<path d="M13 2 4 14h7l-1 8 10-13h-8Z"/>',
    left: '<path d="M20 16a8.5 7 0 1 0-16-4m0-6v6h6"/>',
    right: '<path d="M4 16a8.5 7 0 1 1 16-4m0-6v6h-6"/>',
    play: '<path d="M8 6h8c3 0 4 2 5 6l1 5q0 4-4 2l-3-3H9l-3 3q-4 2-4-2l1-5q1-6 5-6Zm-3 5h5m-2.5-2.5v5M15 12h.2M18 10h.2"/>',
    chat: '<path d="M21 12c0 4.7-4.1 8-9 8-1.5 0-3-.3-4.2-.8L3 21l1.2-4.8A8 8 0 0 1 3 12c0-4.7 4.1-8 9-8s9 3.3 9 8Z"/><path d="M8 12h.2m3.8 0h.2m3.8 0h.2" stroke-width="2.5"/>',
    panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18m-12 0v11"/>',
    target: '<circle cx="12" cy="12" r="7"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>',
    map: '<path d="M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zm6-2v16m6 2V5"/>',
    heart: '<path d="M12 21 4 13C-3 5 7 0 12 7c5-7 15-2 8 6Z"/>',
    eye: '<path d="M2 12q10-16 20 0-10 16-20 0Z"/><circle cx="12" cy="12" r="3"/>',
    hidden: '<path d="M3 3l18 18M9 5q8-2 13 7l-3 4m-3 2Q8 22 2 12l3-4"/>',
    search: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
    edit: '<path d="m4 16 13-13 4 4-13 13-5 1zm10-10 4 4"/>',
    fit: '<path d="M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6"/><rect x="7" y="8" width="10" height="8" rx="1"/>',
    grid: '<path d="M8 3v18M16 3v18M3 8h18M3 16h18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
    moon: '<path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z"/>',
    copy: '<rect x="8" y="8" width="13" height="13" rx="3"/><path d="M5 16H3V3h13v2"/>',
    undo: '<path d="M4 5v6h6M5 10a8 8 0 1 1 2 8"/>',
    save: '<path d="M3 3h14l4 4v14H3zM7 3v6h9V3M7 21v-8h10v8"/>'
  };
  const defs = {
    btn_profile:'profile', btn_inventory:'bag', btn_language:'lang', portal_btn:'gate',
    federation_portal_btn:'fed', wi_fab:'play', skill_voice_btn:'mic',
    mobile_jump_btn:'jump', mobile_camera_toggle_btn:'camera', mobile_sprint_btn:'sprint',
    mobile_turn_left_btn:'left', mobile_turn_right_btn:'right'
  };
  const icons = Object.values(defs);
  const extras = { mobile_joystick:'target', debug_panel:'target', nearby_chat:'chat', health_bar:'heart', minimap:'map' };
  const supported = c => !!c && Object.hasOwn(defs,c.control_id);
  const svg = name => '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">'+(paths[name] || paths.panel)+'</svg>';
  const masks = Object.fromEntries(icons.map(key=>[key,'url("data:image/svg+xml,'+encodeURIComponent(svg(key))+'")']));
  function config(c) {
    let raw = c?.style_config;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch { return {}; }
    }
    return raw && typeof raw==='object' && !Array.isArray(raw) ? raw : {};
  }
  function options(c) {
    const root = config(c);
    const raw = root.buttonTheme;
    if (!raw || typeof raw !== 'object') {
      // 旧配置中已有定制颜色或描边时优先保留。
      return Object.keys(root).some(key=>/^(background|border|boxShadow|color)/i.test(key)) ? {preset:'legacy'} : {};
    }
    const o = {};
    if (['glass','accent','legacy'].includes(raw.preset)) o.preset = raw.preset;
    if (icons.includes(raw.icon)) o.icon = raw.icon;
    for (const k of ['fill','ink','symbol','edge']) {
      if (typeof raw[k] === 'string' && /^#[0-9a-f]{6}$/i.test(raw[k])) o[k] = raw[k];
    }
    for (const [k,max] of [['alpha',100],['radius',50],['line',4]]) {
      if (Number.isFinite(raw[k])) o[k] = Math.min(max,Math.max(0,Math.round(raw[k])));
    }
    if (typeof raw.shadow === 'boolean') o.shadow = raw.shadow;
    return o;
  }
  function resolve(c) {
    const id = c.control_id;
    const o = options(c);
    const icon = defs[id] || extras[id] || 'panel';
    const isText = ['gate','fed','play'].includes(icon);
    const accent = o.preset ? o.preset==='accent' : icon==='jump';
    const glass = o.preset==='glass';
    const radius = isText ? (icon==='play'?50:13) : ['profile','bag','lang'].includes(icon) ? 15 : 50;
    return {
      icon, isText, preset:'auto', radius, line:1, shadow:true,
      fill:accent?'#83f6d4':glass?'#152e42':'#0b1e2b', alpha:accent?100:glass?65:80,
      ink:accent?'#102932':'#f4fbff', edge:accent?'#ddfff5':glass?'#a4c5d6':'#657b87',
      symbol:accent?'#102932':icon==='gate'?'#83f6d4':icon==='fed'?'#b1d6ff':'#f4fbff',
      ...o
    };
  }
  function apply(el,c) {
    if (!el || !supported(c)) return;
    const s = resolve(c);
    const enabled = s.preset!=='legacy';
    el.classList.toggle('g-btn',enabled);
    el.classList.toggle('g-labeled',enabled && s.isText);
    el.classList.toggle('g-activity',enabled && c.control_id==='wi_fab');
    el.classList.toggle('g-voice',enabled && c.control_id==='skill_voice_btn');
    const vars = {
      mask:masks[s.icon], bg:s.fill + Math.round(s.alpha*2.55).toString(16).padStart(2,'0'),
      fg:s.ink, symbol:s.symbol, edge:s.edge, line:s.line+'px',
      radius:s.radius===50?'999px':s.radius+'px',
      size:(c.control_id==='mobile_jump_btn'?28:s.isText?19:22)+'px',
      shadow:s.shadow?'0 3px 9px #071a263b, inset 0 1px 0 #ffffff18':'none'
    };
    for (const [key,value] of Object.entries(vars)) {
      if (enabled) el.style.setProperty('--gb-'+key,value);
      else el.style.removeProperty('--gb-'+key);
    }
  }
  // 仅在主世界和试按时处理重叠，编辑态保留原始坐标供手动调整。
  function protectTouchTargets(get, viewport, scale=1) {
    const chat=get('nearby_chat'), mic=get('skill_voice_btn'), fab=get('wi_fab');
    const portals=[get('portal_btn'),get('federation_portal_btn')];
    for (const el of [chat,mic,fab,...portals]) {
      if(!el?.classList.contains('g-clear-touch'))continue;
      el.classList.remove('g-clear-touch');
      el.style.removeProperty('--g-safe-x');
      el.style.removeProperty('--g-safe-y');
    }
    if (!viewport.width || !scale) return;
    const gap=8*scale;
    function offset(el,dx,dy) {
      el.style.setProperty('--g-safe-x',(dx/scale)+'px');
      el.style.setProperty('--g-safe-y',(dy/scale)+'px');
      el.classList.add('g-clear-touch');
    }
    // 用百分比定位、像素定高的入口在矮屏上会相撞。保留每套布局的上下顺序。
    if(portals.every(el=>el?.offsetWidth)) {
      const [upper,lower]=portals.map(el=>({el,r:el.getBoundingClientRect()})).sort((a,b)=>a.r.top-b.r.top);
      const a=upper.r, b=lower.r, delta=a.bottom+gap-b.top;
      if(delta>0 && a.left<b.right && b.left<a.right){
        const up=Math.max(0,b.bottom+delta-viewport.bottom);
        if(a.top-up>=viewport.top-.5){
          if(up)offset(upper.el,0,-up);
          offset(lower.el,0,delta-up);
        }
      }
    }
    const pad=get('mobile_joystick'), debug=get('debug_panel');
    // 竖屏时右上角的坐标条若压住工具按钮，收窄为一行坐标和复制键。
    debug?.classList.remove('g-compact-coords');
    if(pad?.offsetWidth && debug?.offsetWidth && debug.style.right && debug.style.right!=='auto'){
      const r=debug.getBoundingClientRect();
      const tools=['btn_profile','btn_inventory','btn_language'].map(get).filter(el=>el?.offsetWidth)
        .map(el=>el.getBoundingClientRect()).filter(b=>b.bottom>r.top && b.top<r.bottom && b.right>r.left && b.left<r.right);
      if(tools.length){
        const width=(r.right-Math.max(...tools.map(b=>b.right))-gap)/scale;
        if(width>=184){
          debug.style.setProperty('--g-coords-width',width+'px');
          debug.classList.add('g-compact-coords');
        }
      }
    }
    if(!pad?.offsetWidth && !fab?.offsetWidth)return;
    const fixed=[pad,get('world_feed_panel'),get('debug_panel'),...Object.keys(defs).filter(k=>k!=='skill_voice_btn'&&k!=='wi_fab').map(get)]
      .filter(el=>el?.offsetWidth).map(el=>el.getBoundingClientRect());
    if(pad?.offsetWidth){
      // 留出向前上拉的手势路径。
      const p=fixed[0];
      fixed.push({left:p.left+p.width*.3,right:p.right-p.width*.3,top:p.top-p.height*.5,bottom:p.top});
    }
    for(const el of [chat,mic,fab]){
      if (!el?.offsetWidth) continue;
      const r=el.getBoundingClientRect();
      const hit=(x,y,g)=>fixed.some(b=>x<b.right+g && x+r.width>b.left-g && y<b.bottom+g && y+r.height>b.top-g);
      if((pad?.offsetWidth||el===fab)&&hit(r.left,r.top,0)){
        const xs=[r.left,...fixed.flatMap(b=>[b.right+gap,b.left-r.width-gap])];
        const ys=[r.top,...fixed.flatMap(b=>[b.bottom+gap,b.top-r.height-gap])];
        let best=Infinity, dx=0, dy=0;
        for(const x of xs) for(const y of ys){
          if(x<viewport.left-.5 || y<viewport.top-.5 || x+r.width>viewport.right+.5 || y+r.height>viewport.bottom+.5)continue;
          const d=(x-r.left)**2+(y-r.top)**2;
          if(d<best&&!hit(x,y,gap-.1)){ best=d;dx=x-r.left;dy=y-r.top; }
        }
        if (best!==Infinity) offset(el,dx,dy);
      }
      fixed.push(el.getBoundingClientRect());
    }
  }
  window.UIButtonTheme = {apply,svg,icons,supported,config,options,resolve,protectTouchTargets};
})();
