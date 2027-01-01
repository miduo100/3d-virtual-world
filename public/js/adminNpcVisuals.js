/* 定制 NPC 编辑器。角色只从本地 NpcStudio 目录创建。 */
(function (window) {
  'use strict';

  const english = {
    guide: ['Linghe', 'Travel guide'], sage: ['Qinglan', 'Elder'],
    bot: ['Fuguang', 'Service bot'], smith: ['Chitao', 'Blacksmith'],
    keeper: ['Juanjuan', 'Librarian'], guard: ['Xingling', 'Gate guard']
  };
  const angles = {guide: -.22, sage: .18, bot: -.24, smith: -.30, keeper: .17, guard: .22};
  const translate = lang => (zh, en) => lang === 'en' ? en : zh;
  const labels = (entry, lang) => lang === 'en' && english[entry.id] || [entry.name, entry.role];
  const findShape = id => window.NpcStudio.list.find(entry => entry.id === id) || window.NpcStudio.list[0];
  const pixelRatio = () => Math.min(2, window.devicePixelRatio || 1);

  function mount(host, className, markup) {
    const root = document.createElement('div');
    root.className = className;
    root.innerHTML = markup;
    host.replaceChildren(root);
    return root;
  }

  // 预览和缩略图共用一个 WebGL 上下文，输出到各自的 2D 画布。
  let renderer, users = 0;
  const thumbnails = new Map();
  function acquireRenderer() {
    if (!renderer) {
      const T = window.THREE;
      renderer = new T.WebGLRenderer({alpha: true, antialias: true});
      renderer.setClearColor(0, 0);
      renderer.outputColorSpace = T.SRGBColorSpace;
    }
    users++;
  }
  function releaseRenderer() {
    if (--users > 0) return;
    renderer.dispose();
    renderer.forceContextLoss();
    renderer = null;
  }

  function makeActor(id) {
    const T = window.THREE, actor = window.NpcStudio.create(T, id);
    const scene = new T.Scene(), pivot = new T.Group();
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 20);
    actor.animate(.43, 0, 0);
    pivot.add(actor.root);
    scene.add(pivot, new T.HemisphereLight(0xfff9f0, 0xffdfda, 1.72));
    const height = new T.Box3().setFromObject(actor.root, true).max.y;
    for (const [hex, power, x, y, z] of [
      [0xfff3e1, 2.19, -3, 5, 3.8], [0xc8ddff, .77, 4, 1.25, 2], [0xfff8df, 2.32, 1.8, 4, -4]
    ]) {
      const light = new T.DirectionalLight(hex, power);
      light.position.set(x, y, z);
      scene.add(light);
    }
    return {
      draw(canvas, yaw, time, gesture, speech, thumbnail = false) {
        const w = canvas.width, h = canvas.height;
        if (!w || !h) return;
        if (renderer.domElement.width !== w || renderer.domElement.height !== h) renderer.setSize(w, h, false);
        const half = Math.max(height * (thumbnail ? .548 : .616), h / w * .90);
        const aim = height * (thumbnail ? .50 : .45);
        camera.position.set(0, aim + 1.63, 8.7);
        camera.lookAt(0, aim, 0);
        camera.left = -half * w / h;
        camera.right = -camera.left;
        camera.top = half;
        camera.bottom = -half;
        camera.updateProjectionMatrix();
        pivot.rotation.y = yaw;
        actor.animate(time, gesture, speech);
        renderer.render(scene, camera);
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(renderer.domElement, 0, 0);
      },
      dispose() {
        const assets = new Set();
        actor.root.traverse(node => {
          if (node.geometry) assets.add(node.geometry);
          if (node.material) assets.add(node.material);
        });
        assets.forEach(asset => asset.dispose());
      }
    };
  }

  function mountPreview(host, {shapeId, lang}) {
    const t = translate(lang);
    const rotate = t('拖动旋转', 'Drag to rotate');
    const root = mount(host, 'nvis-preview', `
      <canvas tabindex="0" title="${rotate}"></canvas>
      <span class="nvis-hint"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7c-3 1-5 3-5 5 0 3.5 4 6 10 6s10-2.5 10-6c0-2-2-4-5-5M8 14l4 4-4 4"/></svg>${rotate}</span>
      <button type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.6 13 4 6.7c-.9-1.7 1.5-3 2.5-1.4L10 11 6.6 4.5c-.9-1.8 1.6-3.1 2.6-1.3l3.5 6.5-2.5-5c-.9-1.7 1.7-3.2 2.6-1.5l3.2 6-1.1-2.8c-.6-1.6 1.7-2.5 2.6-.9l3 6.8c2.8 7.2-6.6 13.1-12 7.9l-5.6-6c-1-1.3.5-3.2 2-2l3.3 2.3M20 2l2 3M6 22l-4-4"/></svg>${t('招手', 'Wave')}</button>`);
    const canvas = root.querySelector('canvas');
    try {
      acquireRenderer();
    } catch {
      root.classList.add('nvis-no-gl');
      root.textContent = t('无法显示 3D 预览，请开启浏览器硬件加速。', 'Enable hardware acceleration to preview this model.');
      return {setShape() {}, greet() {}, talk() {}, dispose: () => root.remove()};
    }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let actor, yaw, drag, frame, previous = 0, dirty = true, disposed = false;
    let greeting = -10, speaking = -10;

    function redraw() {
      dirty = true;
      if (!frame && !disposed) frame = requestAnimationFrame(animate);
    }
    function animate(now) {
      frame = 0;
      const time = now / 1000;
      const wave = (time - greeting) / 2.4;
      const voice = time - speaking;
      const moving = wave < 1 || voice < 2.5;
      if (dirty || now - previous >= 32 || reduced && !moving) {
        const mouth = voice >= 0 && voice < 2.5 ? .55 - .31 * Math.cos(time * 18) - .14 * Math.cos(time * 27) : 0;
        actor.draw(canvas, yaw, reduced ? .43 : time, wave > 0 && wave < 1 ? wave : 0, mouth);
        previous = now;
        dirty = false;
      }
      if (!reduced || moving) frame = requestAnimationFrame(animate);
    }
    function setShape(id) {
      if (disposed) return;
      const entry = findShape(id);
      actor?.dispose();
      actor = makeActor(entry.id);
      canvas.setAttribute('aria-label', labels(entry, lang).join(' · ') + ' · ' + rotate);
      root.style.setProperty('--nvis-tint', entry.tint);
      drag = null;
      yaw = angles[entry.id] || 0;
      greeting = speaking = -10;
      redraw();
    }
    function greet() {
      greeting = performance.now() / 1000;
      redraw();
    }
    function talk() {
      speaking = performance.now() / 1000;
      redraw();
    }
    function resize() {
      canvas.width = Math.round(canvas.clientWidth * pixelRatio());
      canvas.height = Math.round(canvas.clientHeight * pixelRatio());
      redraw();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    root.querySelector('button').onclick = greet;
    canvas.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      drag = {x: event.clientX, yaw};
      canvas.setPointerCapture(event.pointerId);
    };
    canvas.onpointermove = event => {
      if (!drag || !event.isPrimary) return;
      yaw = drag.yaw + (event.clientX - drag.x) * Math.PI * 1.7 / canvas.clientWidth;
      redraw();
    };
    canvas.onlostpointercapture = canvas.onpointercancel = () => { drag = null; };
    canvas.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      yaw += event.key === 'ArrowLeft' ? -.25 : .25;
      redraw();
    };
    setShape(shapeId);
    resize();
    return {
      setShape, greet, talk,
      dispose() {
        if (disposed) return;
        disposed = true;
        cancelAnimationFrame(frame);
        observer.disconnect();
        actor.dispose();
        releaseRenderer();
        root.remove();
      }
    };
  }

  // 列表和选择器可能同时使用同一个造型。每帧绘制一种，缓存像素，不保留节点。
  const requests = new Map(), latestShape = new WeakMap();
  let thumbnailFrame;
  function renderThumbnail() {
    const [id, targets] = requests.entries().next().value;
    requests.delete(id);
    let actor;
    try {
      actor = makeActor(id);
      const copy = document.createElement('canvas');
      copy.width = copy.height = 192;
      actor.draw(copy, angles[id] || 0, .43, 0, 0, true);
      thumbnails.set(id, copy);
      for (const canvas of targets) {
        if (latestShape.get(canvas) === id) canvas.getContext('2d').drawImage(copy, 0, 0);
      }
    } finally {
      actor?.dispose();
      if (requests.size) thumbnailFrame = requestAnimationFrame(renderThumbnail);
      else releaseRenderer();
    }
  }
  function paintThumb(canvas, shapeId) {
    const {id} = findShape(shapeId);
    latestShape.set(canvas, id);
    canvas.hidden = false;
    canvas.width = canvas.height = 192;
    if (thumbnails.has(id)) {
      canvas.getContext('2d').drawImage(thumbnails.get(id), 0, 0);
      return;
    }
    if (!requests.size) {
      try {
        acquireRenderer();
      } catch {
        canvas.hidden = true;
        canvas.closest('.nvis-picker')?.classList.add('nvis-text-only');
        return;
      }
      thumbnailFrame = requestAnimationFrame(renderThumbnail);
    }
    if (!requests.has(id)) requests.set(id, new Set());
    const targets = requests.get(id);
    targets.add(canvas);
    return () => {
      if (!targets.delete(canvas) || targets.size || requests.get(id) !== targets) return;
      requests.delete(id);
      if (!requests.size) {
        cancelAnimationFrame(thumbnailFrame);
        releaseRenderer();
      }
    };
  }

  function mountPicker(host, {shapeId, lang, onChange}) {
    const root = mount(host, 'nvis-picker', '<div class="nvis-cards"></div>');
    root.lang = lang;
    const group = root.firstChild, chosen = findShape(shapeId).id;
    const cancel = [];
    for (const entry of window.NpcStudio.list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.dataset.shapeId = entry.id;
      card.setAttribute('aria-pressed', String(entry.id === chosen));
      card.style.setProperty('--nvis-tint', entry.tint);
      card.innerHTML = '<canvas width="192" height="192" aria-hidden="true"></canvas><span><b></b><small></small></span>';
      const [name, role] = labels(entry, lang);
      card.querySelector('b').textContent = name;
      card.querySelector('small').textContent = role;
      card.onclick = () => {
        for (const item of group.children) item.setAttribute('aria-pressed', String(item === card));
        onChange(entry.id);
      };
      group.append(card);
      cancel.push(paintThumb(card.firstChild, entry.id));
    }
    return {
      dispose() {
        cancel.forEach(stop => stop?.());
        root.remove();
      }
    };
  }

  function mountMap(host, {position, autoGround = true, npcs = [], lang, onChange}) {
    const t = translate(lang), axes = ['x', 'y', 'z'];
    const limit = 1000000;
    const inBounds = n => Number.isFinite(n) && Math.abs(n) <= limit;
    const clamp = n => Math.min(limit, Math.max(-limit, n));
    const valid = p => inBounds(p?.x) && inBounds(p?.z);
    let placed = valid(position);
    const published = npcs.filter(n => n.status === 'published' && valid(n.position));
    const root = mount(host, 'nvis-map', `
      <div class="nvis-tools">
        <span>${t('点击选点 · 拖动平移', 'Click to place · Drag to pan')}</span>
        <button type="button" hidden data-view="spawn">${t('放到出生点旁', 'Beside spawn')}</button>
        <button type="button" data-view="fit">${t('全图', 'Fit all')}</button>
        <button type="button" data-view="center">${t('居中', 'Center')}</button>
        <button type="button" data-view="in" aria-label="${t('放大', 'Zoom in')}">＋</button>
        <button type="button" data-view="out" aria-label="${t('缩小', 'Zoom out')}">−</button>
      </div>
      <canvas tabindex="0" aria-label="${t('主世界坐标图，方向键微调位置', 'World map. Use arrow keys to adjust position.')}"></canvas>
      <div class="nvis-legend">
        <span>${t('当前角色', 'Current NPC')}</span>
        <span>${t('已发布', 'Published')}</span>
        <span hidden>${t('出生点', 'Spawn point')}</span>
        <b>X →　Z ↓</b>
      </div>
      <div class="nvis-coordinates">
        ${axes.map(axis => `<label>${axis.toUpperCase()}<input type="number" name="${axis}" step="any" min="-${limit}" max="${limit}" autocomplete="off"></label>`).join('')}
      </div>
      <label class="nvis-ground"><input type="checkbox">${t('自动贴地', 'Snap to ground')}</label>
      <div class="nvis-conflict" role="status" hidden></div>`);
    const canvas = root.querySelector('canvas'), ctx = canvas.getContext('2d');
    const ground = root.querySelector('input[type=checkbox]'), warning = root.querySelector('.nvis-conflict');
    const coords = Object.fromEntries(axes.map(axis => [axis, root.querySelector(`input[name=${axis}]`)]));
    const focusButton = root.querySelector('[data-view=center]');
    const selected = placed ? {x: position.x, y: clamp(Number(position.y) || 0), z: position.z} : {x: 0, y: 0, z: 0};
    let center = {...selected}, span = 12, spawn = null, touched = false;
    let width, height, drag, moved;
    const scale = () => height / (2 * span);
    const round = n => Math.round(n * 10) / 10;
    const project = p => [width / 2 + (p.x - center.x) * scale(), height / 2 + (p.z - center.z) * scale()];
    function unproject(event) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: center.x + (event.clientX - rect.left - width / 2) / scale(),
        z: center.z + (event.clientY - rect.top - height / 2) / scale()
      };
    }
    function draw() {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);
      ctx.font = '10px system-ui, sans-serif';
      const base = 10 ** Math.floor(Math.log10(54 / scale()));
      const tick = [1, 2, 5, 10].map(step => step * base).find(n => n * scale() >= 38);
      for (const axis of ['x', 'z']) {
        const isX = axis === 'x', length = isX ? width : height;
        const start = Math.ceil((center[axis] - length / 2 / scale()) / tick);
        const count = Math.ceil(length / (tick * scale()));
        for (let i = 0; i < count; i++) {
          const value = (start + i) * tick;
          const offset = Math.round(length / 2 + (value - center[axis]) * scale());
          ctx.fillStyle = value === 0 ? '#405972' : '#223347';
          if (isX) ctx.fillRect(offset, 0, 1, height);
          else ctx.fillRect(0, offset, width, 1);
          ctx.fillStyle = '#8198ae';
          if (isX && offset > 22) ctx.fillText(round(value), offset + 3, height - 6);
          if (!isX && offset < height - 22) ctx.fillText(round(value), 5, offset - 4);
        }
      }
      function dot(point, color, size, outline) {
        const [x, z] = project(point);
        if (x < -15 || x > width + 15 || z < -15 || z > height + 15) return;
        ctx.beginPath();
        ctx.arc(x, z, size, 0, 2 * Math.PI);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = outline;
        ctx.stroke();
      }
      if (spawn) {
        // 对应主世界半径两米的出生平台。
        dot(spawn, '#76aeff26', 2 * scale(), '#77aeff88');
        dot(spawn, '#76aeff', 4, '#0c1827');
      }
      for (const npc of published) dot(npc.position, '#f9b477', 4.5, '#0c1827');
      if (placed) {
        dot(selected, '#55dfb421', 13, '#55dfb4c9');
        dot(selected, '#55dfb4', 6, '#103427');
      } else {
        ctx.fillStyle = '#55dfb4';
        ctx.fillRect(width / 2 - 8, height / 2, 17, 1);
        ctx.fillRect(width / 2, height / 2 - 8, 1, 17);
      }
    }
    function resize() {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * pixelRatio());
      canvas.height = Math.round(height * pixelRatio());
      ctx.setTransform(pixelRatio(), 0, 0, pixelRatio(), 0, 0);
      draw();
    }
    function update(notify = true) {
      if (notify) placed = true;
      focusButton.textContent = placed ? t('居中', 'Center') : t('选定中心', 'Place here');
      root.classList.toggle('nvis-unplaced', !placed);
      for (const axis of axes) {
        const field = coords[axis];
        if (field.valueAsNumber !== selected[axis]) field.value = selected[axis];
      }
      if (ground.checked && spawn && Math.hypot(selected.x - spawn.x, selected.z - spawn.z) <= 2) {
        selected.y = round(Number(spawn.y) || 0);
        coords.y.value = selected.y;
      }
      coords.y.disabled = ground.checked;
      const nearby = placed && published.find(({position: p}) => Math.hypot(p.x - selected.x, p.z - selected.z) < 1);
      warning.hidden = !nearby;
      warning.textContent = nearby
        ? t(`与「${nearby.name}」水平间距不足 1 米，可能重叠。`, `Less than 1 m from ${nearby.name} on the map. The two NPCs may overlap.`)
        : '';
      draw();
      if (notify) {
        touched = true;
        onChange({position: {...selected}, autoGround: ground.checked});
      }
    }
    function viewChanged() {
      if (placed) return draw();
      selected.x = round(center.x);
      selected.z = round(center.z);
      update(false);
    }
    function zoom(factor) {
      span = Math.max(1, Math.min(2000000, span * factor));
    }
    root.querySelector('.nvis-tools').onclick = event => {
      const action = event.target.closest('button')?.dataset.view;
      if (!action) return;
      touched = true;
      if (action === 'spawn' && spawn) {
        const choices = Array.from({length: 8}, (_, i) => {
          const angle = Math.PI / 4 + i * Math.PI / 4;
          return { x: round(spawn.x + 1.65 * Math.cos(angle)), z: round(spawn.z + 1.65 * Math.sin(angle)) };
        });
        const spot = choices.find(p => published.every(n => Math.hypot(p.x - n.position.x, p.z - n.position.z) >= 1)) || choices[0];
        Object.assign(selected, spot, {y: round(Number(spawn.y) || 0)});
        center = {...spawn};
        span = 5;
        ground.checked = true;
        return update();
      } else if (action === 'center') {
        if (!placed) return update();
        center = {...selected};
        span = 12;
      } else if (action === 'fit') {
        let x0 = selected.x, x1 = x0, z0 = selected.z, z1 = z0;
        for (const p of [...published.map(n => n.position), spawn]) {
          if (!p) continue;
          x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
          z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
        }
        center = {x: (x0 + x1) / 2, z: (z0 + z1) / 2};
        span = Math.max(5, (z1 - z0) * .63, (x1 - x0) * .63 * height / width);
      } else zoom(action === 'in' ? .5 : 2);
      viewChanged();
    };
    canvas.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      moved = false;
      drag = {x: event.clientX, y: event.clientY, center};
      canvas.setPointerCapture(event.pointerId);
    };
    canvas.onpointermove = event => {
      if (!event.isPrimary) return;
      if (!drag) {
        const p = unproject(event);
        const npc = published.find(n => Math.hypot(p.x - n.position.x, p.z - n.position.z) * scale() < 8);
        canvas.title = npc?.name || `X ${round(p.x)} · Z ${round(p.z)}`;
        return;
      }
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = touched = true;
      center = {x: clamp(drag.center.x - dx / scale()), z: clamp(drag.center.z - dy / scale())};
      viewChanged();
    };
    canvas.onlostpointercapture = canvas.onpointercancel = () => { drag = null; };
    canvas.onclick = event => {
      if (moved) return;
      const p = unproject(event);
      selected.x = clamp(round(p.x));
      selected.z = clamp(round(p.z));
      update();
    };
    canvas.onkeydown = event => {
      const delta = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
      if (!delta) return;
      event.preventDefault();
      const step = event.shiftKey ? 1 : .1;
      selected.x = clamp(round(selected.x + delta[0] * step));
      selected.z = clamp(round(selected.z + delta[1] * step));
      center = {...selected};
      update();
    };
    ground.checked = autoGround;
    ground.onchange = () => update(placed);
    for (const field of Object.values(coords)) {
      field.oninput = () => {
        if (!inBounds(field.valueAsNumber)) return;
        selected[field.name] = field.valueAsNumber;
        center = {...selected};
        update();
      };
      field.onblur = () => { field.value = selected[field.name]; };
    }
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    update(false);

    // 出生点仅作为参考，加载完成时不能覆盖用户的操作。
    const controller = new AbortController();
    fetch('/api/world/spawn-point', {signal: controller.signal})
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (controller.signal.aborted || !valid(data?.spawnPoint?.position)) return;
        spawn = data.spawnPoint.position;
        if (!touched && !placed) center = {...spawn};
        root.querySelector('[data-view=spawn]').hidden = false;
        root.querySelector('.nvis-legend [hidden]').hidden = false;
        viewChanged();
      })
      .catch(() => { /* 出生点暂不可用时仍可选点。 */ });
    return {
      resize,
      dispose() {
        controller.abort();
        observer.disconnect();
        root.remove();
      }
    };
  }

  window.AdminNpcVisuals = {mountPreview, mountPicker, mountMap, paintThumb};
})(window);
