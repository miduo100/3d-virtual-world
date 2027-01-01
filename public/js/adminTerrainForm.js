/**
 * adminTerrainForm —— 地形「新建 / 编辑」弹窗（位置与范围 + 参数 + 俯视预览 + 预估）
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * ★ 概念：「地形 = 地块」。一块地形 = 位置(中心 X/Z) + 面积(宽×深) + 基准高度 Y + 生成参数。
 *   后台「3D资产 → 🗺️ 地形」与 world_editor 的「🗺️ 地形设置」写的是同一份数据。
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const API = '/api/terrain';

  const FIELDS = [
    // 地形形状
    { g: 'shape', k: 'heightScale', get label() { return adminText("起伏高度 (m)", "Height variation (m)"); }, min: 0, max: 300, step: 1, get hint() { return adminText("0 = 纯平", "0 = flat"); } },
    { g: 'shape', k: 'roughness', get label() { return adminText("起伏粗糙度", "Roughness"); }, min: 0, max: 1, step: 0.05 },
    { g: 'shape', k: 'ridge', get label() { return adminText("山脊强度", "Ridge strength"); }, min: 0, max: 1, step: 0.05 },
    { g: 'shape', k: 'flatRadius', get label() { return adminText("中心压平半径 (m)", "Flat center radius (m)"); }, min: 0, max: 500, step: 10, get hint() { return adminText("0 = 不压平", "0 = no flattening"); } },
    // 生态
    { g: 'eco', k: 'waterLevel', get label() { return adminText("水面高度 (m)", "Water level (m)"); }, min: -50, max: 50, step: 0.5 },
    { g: 'eco', k: 'snowLine', get label() { return adminText("雪线 (m)", "Snowline (m)"); }, min: 0, max: 400, step: 5 },
    { g: 'eco', k: 'treeLine', get label() { return adminText("树线 (m)", "Treeline (m)"); }, min: 0, max: 400, step: 5 },
    { g: 'eco', k: 'forestScale', get label() { return adminText("森林斑块尺度 (m)", "Forest patch size (m)"); }, min: 40, max: 800, step: 10 },
    { g: 'eco', k: 'forestCover', get label() { return adminText("森林覆盖率", "Forest cover"); }, min: 0, max: 1, step: 0.01 },
    { g: 'eco', k: 'slopeTreeMax', get label() { return adminText("长树最大坡度 (°)", "Maximum tree slope (°)"); }, min: 5, max: 80, step: 1 },
    { g: 'eco', k: 'slopeRockMin', get label() { return adminText("露岩最小坡度 (°)", "Minimum rock slope (°)"); }, min: 5, max: 89, step: 1 },
    { g: 'eco', k: 'grassDensity', get label() { return adminText("草密度 (株/m²)", "Grass density (per m²)"); }, min: 0, max: 3, step: 0.05 },
    // 性能
    { g: 'perf', k: 'chunkSize', get label() { return adminText("瓦片边长 (m)", "Tile size (m)"); }, enum: [[32, '32'], [48, '48'], [64, '64'], [96, '96'], [128, '128'], [192, '192'], [256, '256']] },
    { g: 'perf', k: 'viewDistance', get label() { return adminText("地形视距 (m)", "View distance (m)"); }, min: 96, max: 1024, step: 8, get hint() { return adminText("越大看得越远，也越吃性能", "Higher visibility costs more resources."); } },
    { g: 'perf', k: 'cullDistance', get label() { return adminText("渲染距离 (m)", "Render distance (m)"); }, min: 64, max: 4000, step: 16, get hint() { return adminText("离这块地形边缘超过它 → 整块不渲染（0 资源）", "Beyond this boundary distance, the terrain is skipped."); } },
    { g: 'perf', k: 'grassRadius', get label() { return adminText("草生成半径 (m)", "Grass radius (m)"); }, min: 0, max: 120, step: 4 },
    { g: 'perf', k: 'treeRadius', get label() { return adminText("树生成半径 (m)", "Tree radius (m)"); }, min: 0, max: 600, step: 10 }
  ];

  const LOD_PRESETS = { low: [24, 12, 6, 4], mid: [48, 24, 12, 6], high: [64, 32, 16, 8] };
  const state = { opts: null, params: null, area: null, seed: 1, cb: null, timer: null };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function numOr(id, dflt) {
    const el = $(id);
    const n = el ? Number(el.value) : NaN;
    return Number.isFinite(n) ? n : dflt;
  }

  function loadScript(src, cb) {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => cb(null);
    s.onerror = () => cb(new Error('load fail ' + src));
    document.head.appendChild(s);
  }
  function ensureLibs(cb) {
    if (window.TerrainHeight && window.TerrainNoise) return cb();
    loadScript('js/terrain/terrainNoise.js?v=2', (e1) => {
      if (e1) return cb(e1);
      loadScript('js/terrain/terrainHeight.js?v=4', (e2) => cb(e2));
    });
  }

  function fieldHtml(f, val) {
    const id = 'atf-' + f.k;
    let input;
    if (f.enum) {
      input = '<select id="' + id + '" data-k="' + f.k + '" style="width:100%;padding:6px 8px;">' +
        f.enum.map((o) => '<option value="' + esc(o[0]) + '"' + (String(val) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') +
        '</select>';
    } else {
      input = '<input type="number" id="' + id + '" data-k="' + f.k + '" value="' + esc(val) + '"' +
        ' min="' + (f.min == null ? '' : f.min) + '" max="' + (f.max == null ? '' : f.max) + '"' +
        ' step="' + (f.step == null ? 'any' : f.step) + '" style="width:100%;padding:6px 8px;">';
    }
    return '<div style="margin-bottom:8px;">' +
      '<label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:3px;">' +
      esc(f.label) + (f.hint ? ' <span style="opacity:.7;">（' + esc(f.hint) + '）</span>' : '') + '</label>' +
      input + '</div>';
  }

  function groupHtml(title, open, fields, params) {
    return '<details ' + (open ? 'open' : '') + ' style="margin:10px 0;border:1px solid var(--border);border-radius:8px;padding:10px 12px;">' +
      '<summary style="cursor:pointer;font-weight:600;font-size:13px;">' + title + '</summary>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0 14px;margin-top:10px;">' +
      fields.map((f) => fieldHtml(f, params[f.k])).join('') +
      '</div></details>';
  }

  /** 位置与范围（= 编辑器的「地块」） */
  function areaHtml(a) {
    const v = a || {};
    const row = (id, label, val, step, hint) =>
      '<div style="margin-bottom:8px;"><label style="display:block;font-size:12px;color:var(--text-secondary);">' +
      label + (hint ? ' <span style="opacity:.7;">（' + hint + '）</span>' : '') + '</label>' +
      '<input id="' + id + '" type="number" step="' + step + '" value="' + esc(val) + '" style="width:100%;padding:6px 8px;"></div>';
    return '<details open style="margin:10px 0;border:1px solid var(--border);border-radius:8px;padding:10px 12px;">' +
      ('<summary style="cursor:pointer;font-weight:600;font-size:13px;">📍 ' + adminLabel("位置与范围（这块地形放在世界哪里）", "Location and size") + '</summary>') +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0 14px;margin-top:10px;">' +
        row('atf-area-x', adminText("中心 X (m)", "Center X (m)"), v.x == null ? 0 : v.x, 10) +
        row('atf-area-z', adminText("中心 Z (m)", "Center Z (m)"), v.z == null ? 0 : v.z, 10) +
        row('atf-area-width', adminText("宽度 (m)", "Width (m)"), v.width == null ? 2000 : v.width, 100) +
        row('atf-area-depth', adminText("深度 (m)", "Depth (m)"), v.depth == null ? 2000 : v.depth, 100) +
        row('atf-area-baseY', adminText("基准高度 Y (m)", "Base Y (m)"), v.baseY == null ? 0 : v.baseY, 10, adminText("0 = 地面；10000 = 一万米高的浮空地形", "0 = ground, 10000 = floating 10 km above")) +
        row('atf-area-priority', adminText("优先级", "Priority"), v.priority == null ? 0 : v.priority, 1, adminText("重叠时数字大的生效", "Highest wins overlaps")) +
        row('atf-area-grid', adminText("网格数量", "Grid count"), v.gridSize == null ? 100 : v.gridSize, 10, adminText("仅编辑器显示用的参考网格", "Editor reference only")) +
        ('<div style="margin-bottom:8px;"><label style="display:block;font-size:12px;color:var(--text-secondary);">' + adminLabel("地块颜色", "Ground color") + '</label>') +
          '<input id="atf-area-color" type="color" value="' + esc(v.color || '#2d5016') + '" style="width:100%;height:34px;padding:2px;"></div>' +
      '</div>' +
      '<div id="atf-area-range" style="font-size:12px;color:var(--text-secondary);margin-top:4px;"></div>' +
      '<div style="font-size:11px;color:var(--text-secondary);margin-top:6px;line-height:1.7;">' +
        ('· ' + adminText("地形之间是", "Terrain uses ") + '<b>' + adminLabel("硬接", "hard boundaries") + '</b>' + adminText("，边界直接切换。", " with direct transitions.") + '<br>') +
        ('· ' + adminText("地形范围之外没有地面：玩家走过去会按 -Y 一直下落。", "No ground outside terrain. Players fall continuously.") + '</div>') +
    '</details>';
  }

  function collectArea() {
    const base = state.area || {};
    return {
      x: numOr('atf-area-x', base.x || 0),
      z: numOr('atf-area-z', base.z || 0),
      width: Math.max(100, numOr('atf-area-width', base.width || 2000)),
      depth: Math.max(100, numOr('atf-area-depth', base.depth || 2000)),
      baseY: numOr('atf-area-baseY', base.baseY || 0),
      priority: numOr('atf-area-priority', base.priority || 0),
      gridSize: Math.max(1, numOr('atf-area-grid', base.gridSize || 100)),
      color: ($('atf-area-color') || {}).value || '#2d5016'
    };
  }

  function collectParams() {
    const p = Object.assign({}, state.params);
    FIELDS.forEach((f) => {
      const el = $('atf-' + f.k);
      if (!el) return;
      p[f.k] = f.enum ? el.value : (el.value === '' ? p[f.k] : Number(el.value));
    });
    if (p.chunkSize != null && !isNaN(Number(p.chunkSize))) p.chunkSize = Number(p.chunkSize);
    return p;
  }

  function updateAreaRange() {
    const el = $('atf-area-range');
    if (!el) return;
    const a = collectArea();
    el.innerHTML = (adminText("覆盖范围：X", "Bounds: X") + ' <b>') + (a.x - a.width / 2).toFixed(0) + '</b> ~ <b>' + (a.x + a.width / 2).toFixed(0) + '</b>' +
      ' ｜ Z <b>' + (a.z - a.depth / 2).toFixed(0) + '</b> ~ <b>' + (a.z + a.depth / 2).toFixed(0) + '</b>' +
      (' ' + adminText("｜ 基准 Y", " / Base Y") + ' <b>') + a.baseY + '</b>';
  }

  function open(opts, cb) {
    state.opts = opts || { mode: 'create' };
    state.cb = cb || function () {};
    const t = state.opts.terrain;
    const base = (window.adminTerrain && window.adminTerrain.defaults) || {};
    state.params = Object.assign({}, base, t ? t.params : {});
    state.area = (t && t.area) ? Object.assign({}, t.area)
      : { x: 0, z: 0, width: 2000, depth: 2000, baseY: 0, priority: 0, color: '#2d5016', gridSize: 100 };
    state.seed = t ? t.seed : Math.floor(Math.random() * 2000000000) + 1;

    ensureLibs((err) => {
      if (err) { alert(adminText("地形预览脚本加载失败：", "Could not load preview: ") + err.message); return; }
      renderDialog();
    });
  }

  function closeDialog() {
    const m = $('atf-mask');
    if (m) m.remove();
  }

  function renderDialog() {
    closeDialog();
    const isEdit = state.opts.mode === 'edit';
    const view = document.createElement('div');
    view.id = 'atf-mask';
    view.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.62);z-index:99999;overflow:auto;padding:24px;';
    view.innerHTML =
      '<div style="max-width:1060px;margin:0 auto;background:var(--card-bg,#1b1f27);border:1px solid var(--border);border-radius:12px;padding:18px;">' +
        '<div style="display:flex;align-items:center;gap:10px;">' +
          '<strong style="font-size:16px;">' + (isEdit ? adminText("编辑地形", "Edit terrain") : adminText("新建地形", "New terrain")) + '</strong>' +
          ('<span style="font-size:12px;color:var(--text-secondary);">' + adminLabel("与 world_editor 的「🗺️ 地形设置」是同一份数据", "Shared with Terrain in the world editor") + '</span>') +
          '<span style="flex:1"></span>' +
          '<button class="btn btn-sm" id="atf-x">✕</button>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 320px;gap:18px;margin-top:14px;">' +
          '<div>' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0 14px;">' +
              ('<div style="margin-bottom:8px;"><label style="display:block;font-size:12px;color:var(--text-secondary);">' + adminLabel("名称 *", "Name *") + '</label>') +
                '<input id="atf-name" type="text" maxlength="80" value="' + esc(state.opts.terrain ? state.opts.terrain.name : '') + '" style="width:100%;padding:6px 8px;"></div>' +
              ('<div style="margin-bottom:8px;"><label style="display:block;font-size:12px;color:var(--text-secondary);">' + adminLabel("备注", "Notes") + '</label>') +
                '<input id="atf-note" type="text" maxlength="200" value="' + esc(state.opts.terrain ? state.opts.terrain.note : '') + '" style="width:100%;padding:6px 8px;"></div>' +
            '</div>' +
            areaHtml(state.area) +
            (isEdit ? '' :
              '<div style="margin-bottom:8px;display:grid;grid-template-columns:1fr 1fr;gap:0 14px;">' +
                ('<div><label style="display:block;font-size:12px;color:var(--text-secondary);">' + adminLabel("模板来源（复制参数）", "Copy settings from") + '</label>') +
                  ('<select id="atf-from" style="width:100%;padding:6px 8px;"><option value="default">' + adminText("默认地形（平地）", "Default flat terrain") + '</option>') +
                  ((window.adminTerrain && window.adminTerrain.terrains) || []).filter((x) => !x.builtin)
                    .map((x) => '<option value="' + x.id + '">' + esc(x.name) + '</option>').join('') +
                  '</select></div>' +
                ('<div><label style="display:block;font-size:12px;color:var(--text-secondary);">' + adminLabel("画质预设（LOD 分段）", "LOD preset") + '</label>') +
                  ('<select id="atf-preset" style="width:100%;padding:6px 8px;"><option value="mid">' + adminText("中（48/24/12/6）", "Medium (48/24/12/6)") + '</option>') +
                  ('<option value="low">' + adminText("低（24/12/6/4）", "Low (24/12/6/4)") + '</option><option value="high">' + adminText("高（64/32/16/8）", "High (64/32/16/8)") + '</option></select></div>') +
              '</div>') +
            '<div style="margin-bottom:8px;">' +
              ('<label style="display:block;font-size:12px;color:var(--text-secondary);">' + adminLabel("世界种子 seed（同 seed = 同一地形，可分享）", "World seed (same seed, same terrain)") + '</label>') +
              '<div style="display:flex;gap:8px;">' +
                '<input id="atf-seed" type="number" min="1" max="2147483647" value="' + esc(state.seed) + '" style="flex:1;padding:6px 8px;">' +
                ('<button class="btn btn-sm" id="atf-roll">🎲 ' + adminLabel("随机", "Random") + '</button>') +
              '</div></div>' +
            groupHtml(adminText("② 地形形状", "② Shape"), true, FIELDS.filter((f) => f.g === 'shape'), state.params) +
            groupHtml(adminText("③ 生态与植被", "③ Vegetation"), false, FIELDS.filter((f) => f.g === 'eco'), state.params) +
            groupHtml(adminText("④ 性能", "④ Performance"), false, FIELDS.filter((f) => f.g === 'perf'), state.params) +
          '</div>' +
          '<div>' +
            ('<div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;">' + adminLabel("俯视预览（整块地形范围）", "Top view") + '</div>') +
            '<canvas id="atf-preview" width="300" height="300" style="width:100%;border-radius:8px;border:1px solid var(--border);background:#111;"></canvas>' +
            '<div id="atf-legend" style="font-size:11px;color:var(--text-secondary);margin-top:6px;line-height:1.7;"></div>' +
            '<div id="atf-est" style="font-size:12px;color:var(--text-secondary);margin-top:10px;line-height:1.9;background:rgba(255,255,255,.03);padding:8px;border-radius:8px;"></div>' +
          '</div>' +
        '</div>' +
        '<div id="atf-msg" style="margin-top:10px;font-size:13px;"></div>' +
        '<div style="margin-top:14px;display:flex;gap:8px;justify-content:flex-end;">' +
          ('<button class="btn" id="atf-cancel">' + adminLabel("取消", "Cancel") + '</button>') +
          ('<button class="btn" id="atf-save">' + adminLabel("仅保存", "Save only") + '</button>') +
          ('<button class="btn btn-primary" id="atf-save-act">' + adminLabel("保存并启用", "Save and activate") + '</button>') +
        '</div>' +
      '</div>';
    document.body.appendChild(view);

    $('atf-x').onclick = closeDialog;
    $('atf-cancel').onclick = closeDialog;
    $('atf-roll').onclick = () => { $('atf-seed').value = Math.floor(Math.random() * 2000000000) + 1; schedulePreview(); };
    $('atf-save').onclick = () => submit(false);
    $('atf-save-act').onclick = () => submit(true);
    const preset = $('atf-preset');
    if (preset) preset.onchange = () => { state.params.lodSegments = LOD_PRESETS[preset.value].slice(); schedulePreview(); };

    view.addEventListener('input', (e) => {
      const id = (e.target && e.target.id) || '';
      if (id.indexOf('atf-area') === 0) { updateAreaRange(); return; }
      if (id === 'atf-seed') schedulePreview();
      else if (e.target && e.target.getAttribute && e.target.getAttribute('data-k')) schedulePreview();
    });
    view.addEventListener('change', (e) => {
      const id = (e.target && e.target.id) || '';
      if (id.indexOf('atf-area') === 0) { updateAreaRange(); schedulePreview(); return; }
      if (e.target && e.target.getAttribute && e.target.getAttribute('data-k')) schedulePreview();
    });

    updateAreaRange();
    drawPreview();
  }

  function schedulePreview() {
    clearTimeout(state.timer);
    state.timer = setTimeout(drawPreview, 220);
  }

  /** 俯视预览：与世界内同一套高度函数，按地块范围采样 */
  function drawPreview() {
    const canvas = $('atf-preview');
    if (!canvas || !window.TerrainHeight) return;
    const p = collectParams();
    const a = collectArea();
    const seed = Math.max(1, Number($('atf-seed').value) || 1);
    state.params = Object.assign({}, p);
    state.area = Object.assign({}, a);
    state.seed = seed;

    const sampler = window.TerrainHeight.createSampler(p, seed);
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const img = ctx.createImageData(W, H);

    const spanX = Math.max(100, a.width) * 1.05;
    const spanZ = Math.max(100, a.depth) * 1.05;
    const stepX = spanX / W, stepZ = spanZ / H;
    const x0 = a.x - spanX / 2, z0 = a.z - spanZ / 2;

    const hs = new Float32Array(W * H);
    for (let j = 0; j < H; j++) {
      const z = z0 + j * stepZ;
      for (let i = 0; i < W; i++) hs[j * W + i] = sampler.heightAt(x0 + i * stepX, z);
    }

    const water = Number(p.waterLevel || -1.5);
    const snow = Number(p.snowLine || 95);
    const treeLine = Number(p.treeLine || 80);
    const rockSlope = Number(p.slopeRockMin || 45);
    const forestCover = Number(p.forestCover || 0.52);
    const amp = Number(p.heightScale || 0);

    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const idx = j * W + i;
        const h = hs[idx];
        const hL = hs[idx - 1], hR = hs[idx + 1], hD = hs[idx - W], hU = hs[idx + W];
        const grad = Math.hypot(
          (Number.isFinite(hL) && Number.isFinite(hR) ? hR - hL : 0),
          (Number.isFinite(hD) && Number.isFinite(hU) ? hU - hD : 0)
        ) / (2 * Math.max(stepX, stepZ));
        const slope = Math.atan(grad) * 180 / Math.PI;

        let r, g, b;
        if (h <= water) { r = 26; g = 58; b = 82; }
        else if (h <= water + Math.max(1.2, Number(p.shoreWidth || 2))) { r = 196; g = 180; b = 124; }
        else if (h >= snow) { r = 235; g = 240; b = 246; }
        else if (slope >= rockSlope || h >= treeLine + 40) { r = 132; g = 128; b = 122; }
        else {
          const n = window.TerrainNoise.fbm2(i * 0.12, j * 0.12, seed + 55, 4, 2.0, 0.5);
          const forest = amp > 0 && n > (1 - forestCover * 2);
          if (forest) { r = 34; g = 74; b = 40; } else { r = 84; g = 120; b = 58; }
        }
        const o = idx * 4;
        img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    const legend = $('atf-legend');
    if (legend) {
      legend.innerHTML = Math.round(spanX) + '×' + Math.round(spanZ) + 'm ｜ ' +
        ('<span style="color:#1a3a52;">■</span>' + adminText("水", "Water") + ' <span style="color:#54783a;">■</span>' + adminText("草", "Grass") + ' ') +
        ('<span style="color:#224a28;">■</span>' + adminText("林", "Forest") + ' <span style="color:#84807a;">■</span>' + adminText("岩", "Rock") + ' ') +
        ('<span style="color:#ebf0f6;">■</span>' + adminText("雪", "Snow"));
    }
    updateEstimate(p, a);
  }

  function updateEstimate(p, a) {
    const chunk = Math.max(16, Number(p.chunkSize) || 64);
    const vd = Math.max(64, Number(p.viewDistance) || 256);
    const segs = Array.isArray(p.lodSegments) ? p.lodSegments : [64, 32, 16, 8];
    const areaVisible = Math.min(vd * 2, Math.max(a.width, a.depth));
    const tiles = Math.ceil(Math.PI * (areaVisible / chunk) * (areaVisible / chunk) * 0.5);
    const avgSeg = (Number(segs[0]) * 1 + Number(segs[1]) * 3 + Number(segs[2]) * 6 + Number(segs[3]) * 10) / 20;
    const tris = Math.round(tiles * avgSeg * avgSeg * 2);
    const est = $('atf-est');
    if (!est) return;
    const over = tris > 150000;
    est.innerHTML = ('<b>' + adminLabel("预估（粗略）", "Estimate") + '</b><br>') +
      adminText("位置 (", "Position (") + a.x + ', ' + a.z + (adminText(") · 面积", ") · Area ") + ' ') + a.width + '×' + a.depth + (adminText("m · 基准 Y", "m · Base Y") + ' ') + a.baseY + '<br>' +
      (adminText("瓦片 ≈", "Tiles ≈") + ' ') + tiles + (' ' + adminText("块 · 三角 ≈", " · Triangles ≈") + ' ') + (tris / 1000).toFixed(0) + 'k<br>' +
      (over ? ('<span style="color:#f87171;">' + adminLabel("三角偏高，建议降低视距或画质预设", "High triangle count. Reduce distance or quality.") + '</span>') : ('<span style="color:var(--green);">' + adminLabel("在预算内", "Within budget") + '</span>'));
  }

  function validate(p, name, a) {
    if (!name) return adminText("名称不能为空", "Enter a name.");
    if (!(a.width >= 100) || !(a.depth >= 100)) return adminText("宽度/深度至少 100m", "Minimum width and depth: 100 m");
    if (Number(p.treeLine) > Number(p.snowLine)) return adminText("树线不能高于雪线", "Treeline cannot exceed snowline.");
    return null;
  }

  async function submit(activate) {
    const name = (($('atf-name') || {}).value || '').trim();
    const p = collectParams();
    const a = collectArea();
    const err = validate(p, name, a);
    const msgEl = $('atf-msg');
    if (err) { if (msgEl) { msgEl.textContent = err; msgEl.style.color = '#f87171'; } return; }

    const btn = $('atf-save-act');
    if (btn) btn.disabled = true;
    try {
      const body = {
        name: name,
        note: ($('atf-note') || {}).value || '',
        seed: Number($('atf-seed').value) || 1,
        params: p,
        area: a
      };
      let terrain;
      if (state.opts.mode === 'edit') {
        const r = await jreq('PUT', API + '/' + state.opts.terrain.id, body);
        terrain = r.terrain;
      } else {
        const from = $('atf-from');
        if (from && from.value) body.from = from.value;
        const r = await jreq('POST', API, body);
        terrain = r.terrain;
      }
      if (activate) await jreq('POST', API + '/' + terrain.id + '/activate');
      closeDialog();
      state.cb(terrain, !!activate);
    } catch (e) {
      if (msgEl) { msgEl.textContent = adminText("保存失败：", "Save failed: ") + e.message; msgEl.style.color = '#f87171'; }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function jreq(method, url, body) {
    const tk = localStorage.getItem('adminToken');
    const res = await fetch(url, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, tk ? { Authorization: 'Bearer ' + tk } : {}),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let j = null; try { j = await res.json(); } catch (e) { j = {}; }
    if (!res.ok || j.success === false) throw new Error(j.error || ('HTTP ' + res.status));
    return j;
  }

  window.adminTerrainForm = { open: open, close: closeDialog, _fields: FIELDS };
})();
