/**
 * 济宁米多信息科技有限公司 版权所有
 * MCP 草稿的独立只读视图。沿用管理页的 Three r185，按需加载，画面静止时不占用渲染循环。
 */
(function () {
  'use strict';

  const colors = { create: '#00876a', modify: '#a96b00', delete: '#c23a55', context: '#637486' };
  const views = { get free() { return adminText("自由", "Free"); }, get top() { return adminText("俯视", "Top"); }, get entry() { return adminText("入口", "Entry"); }, get player() { return adminText("玩家", "Player"); } };
  const number = (value, fallback = 0) => Number.isFinite(+value) ? +value : fallback;
  const nameOf = o => o.name || o.groupName || ((adminText("对象", "Object") + ' ') + o.id);

  // 仅接受本站模型目录中的静态 glTF。拒绝内嵌文件的跨站引用和对接口地址的访问。
  function modelURL(path) {
    if (!path) return null;
    try {
      const url = new URL(path, location.origin + '/');
      return url.origin === location.origin && !url.username && !url.password &&
        /^\/(?:models|uploads)\/.+\.gl(?:b|tf)$/i.test(url.pathname) ? url.href : null;
    } catch (_) { return null; }
  }

  function extent(items) {
    const changes = items.filter(o => o.kind !== 'context');
    const points = changes.length ? changes : items;
    const mid = k => (Math.min(...points.map(o => o[k])) + Math.max(...points.map(o => o[k]))) / 2;
    const x = mid('x'), z = mid('z');
    const y = points.map(o => o.y).sort((a, b) => a - b)[Math.floor(points.length / 2)];
    const span = Math.max(5, ...points.map(o => Math.hypot(o.x - x, o.y - y, o.z - z) + 2));
    const entry = points.find(o => /入口|大门|门楼|牌坊|entrance/i.test(nameOf(o))) || points[0];
    return { x, y, z, span, entry };
  }

  // 显卡不可用时仍能按坐标核对布局和定位对象。
  function plan(host, items, bounds, onPick) {
    const canvas = document.createElement('canvas');
    host.replaceChildren(canvas);
    const ctx = canvas.getContext('2d');
    let selected = null, points = [];
    function draw() {
      const w = host.clientWidth, h = host.clientHeight;
      canvas.width = w * 2; canvas.height = h * 2;
      ctx.scale(2, 2);
      ctx.fillStyle = '#dee8e4'; ctx.fillRect(0, 0, w, h);
      const scale = Math.min(w, h) / (bounds.span * 2.2);
      const step = scale * Math.pow(10, Math.ceil(Math.log10(16 / scale)));
      ctx.strokeStyle = '#c3d2cd';
      ctx.beginPath();
      for (let x = (w / 2) % step; x <= w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = (h / 2) % step; y <= h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
      points = items.map(o => ({ o, x: w / 2 + (o.x - bounds.x) * scale, y: h / 2 + (o.z - bounds.z) * scale }));
      for (const p of points) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, 2 * Math.PI);
        ctx.fillStyle = colors[p.o.kind] || colors.context; ctx.fill();
      }
      const p = points.find(p => p.o === selected);
      if (!p) return;
      ctx.beginPath(); ctx.arc(p.x, p.y, 10, 0, 2 * Math.PI);
      ctx.strokeStyle = '#152f49'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#152f49'; ctx.font = 'bold 13px sans-serif';
      ctx.fillText(nameOf(p.o), Math.max(4, Math.min(w - 135, p.x + 14)), p.y - 12, 130);
    }
    const observer = new ResizeObserver(draw);
    observer.observe(host);
    canvas.onclick = e => {
      const p = points.find(p => Math.hypot(p.x - e.offsetX, p.y - e.offsetY) < 12);
      if (p) { selected = p.o; draw(); onPick(selected); }
    };
    draw();
    return {
      focus(o) { selected = o; draw(); },
      setView() { selected = null; draw(); },
      destroy() { observer.disconnect(); canvas.remove(); },
    };
  }

  // 模型克隆共享几何体和贴图，释放时按资源去重。
  function release(tree) {
    const resources = new Set();
    tree.traverse(node => {
      if (node.geometry) resources.add(node.geometry);
      for (const mat of [].concat(node.material || [])) {
        resources.add(mat);
        for (const value of Object.values(mat)) if (value && value.isTexture) resources.add(value);
      }
    });
    resources.forEach(r => { if (r.image && r.image.close) r.image.close(); r.dispose(); });
  }

  function scene3D(T, renderer, host, items, bounds, onPick, notice) {
    const { x, y, z, span, entry } = bounds;
    const scene = new T.Scene();
    scene.background = new T.Color(0xd6e8ef);
    scene.fog = new T.Fog(0xd6e8ef, span * 3, span * 10);
    const camera = new T.PerspectiveCamera(47, 1, .06, Math.max(500, span * 20));
    const canvas = renderer.domElement;
    renderer.setPixelRatio(Math.min(1.6, window.devicePixelRatio || 1));
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;
    host.replaceChildren(canvas);
    const controls = new T.OrbitControls(camera, canvas);
    controls.maxPolarAngle = Math.PI / 2 - .006;
    controls.maxDistance = Math.max(100, span * 10);
    controls.minDistance = .3;
    const sun = new T.DirectionalLight(0xffefce, 2.2);
    sun.position.set(6, 10, 5);
    scene.add(new T.HemisphereLight(0xfffdf3, 0xb5c3c4, 2.1), sun);
    const floorY = Math.min(y, ...items.map(o => o.y)) - .05;
    const size = Math.max(100, Math.ceil(span * 16 / 10) * 10);
    const floor = new T.Mesh(new T.PlaneGeometry(size, size), new T.MeshStandardMaterial({ color: 0x91ab93 }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(x, floorY, z);
    const grid = new T.GridHelper(size, Math.min(200, size), 0x4e7367, 0x698679);
    grid.position.set(x, floorY + .01, z);
    grid.material.transparent = true; grid.material.opacity = .3;
    scene.add(floor, grid);
    let dead = false, frame = 0, mode = 'free', selected = null, moved = false;
    const groups = new Map(), pickTargets = [], owner = new Map();
    const selection = new T.Box3Helper(new T.Box3(), 0x1243de);
    selection.visible = false; selection.material.depthTest = false; selection.renderOrder = 10;
    scene.add(selection);
    function paint() {
      if (!dead && !frame) frame = requestAnimationFrame(() => {
        frame = 0;
        if (!dead) renderer.render(scene, camera);
      });
    }
    controls.addEventListener('change', paint);
    controls.addEventListener('start', () => { moved = true; });

    function view(key) {
      mode = key; moved = false;
      const r = span / Math.sin(T.MathUtils.degToRad(camera.fov / 2)) * Math.max(1, 1 / camera.aspect);
      const target = new T.Vector3(x, y + 1, z);
      if (key === 'top') {
        camera.position.set(x, y + r + 2, z + .01);
      } else if (key === 'entry' || key === 'player') {
        const dir = new T.Vector3(x - entry.x, 0, z - entry.z);
        if (dir.lengthSq() < .01) dir.set(0, 0, 1);
        dir.normalize();
        const player = key === 'player';
        const distance = player ? Math.min(6, Math.max(3, (entry.radius || 2) + 1.25)) : Math.max(7, span * .48);
        camera.position.set(entry.x, entry.y + (player ? 1.65 : Math.max(3.7, span * .19)), entry.z);
        camera.position.addScaledVector(dir, -distance);
        target.set(entry.x, entry.y + (player ? 1.65 : 1), entry.z).addScaledVector(dir, player ? 8 : span * .45);
      } else {
        const approach = new T.Vector3(entry.x - x, 0, entry.z - z);
        if (approach.lengthSq() < .01) approach.set(0, 0, 1);
        approach.normalize().applyAxisAngle(new T.Vector3(0, 1, 0), -.54);
        approach.y = .84;
        camera.position.copy(target).addScaledVector(approach.normalize(), r * .92);
      }
      controls.target.copy(target); controls.update(); paint();
    }
    function highlight() {
      const record = groups.get(selected);
      selection.visible = !!record;
      if (!record) return;
      selection.box.setFromObject(record.body);
      if (selected.seq != null) {
        for (const [member, group] of groups) if (member.seq === selected.seq && member !== selected) {
          selection.box.expandByObject(group.body);
        }
      }
      selection.box.expandByScalar(.08);
    }
    function focus(o, zoom = true) {
      selected = o; highlight();
      if (zoom && selection.visible) {
        const sphere = selection.box.getBoundingSphere(new T.Sphere());
        const offset = camera.position.clone().sub(controls.target).normalize();
        camera.position.copy(sphere.center).addScaledVector(offset, Math.max(4, 3.3 * sphere.radius));
        controls.target.copy(sphere.center); moved = true; controls.update();
      }
      paint();
    }
    function resize() {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix();
      if (!moved) view(mode); else paint();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    let origin;
    canvas.addEventListener('pointerdown', e => { origin = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointerup', e => {
      if (!origin || Math.hypot(origin.x - e.clientX, origin.y - e.clientY) > 4) return;
      const box = canvas.getBoundingClientRect(), ray = new T.Raycaster();
      ray.setFromCamera(new T.Vector2((e.clientX - box.left) * 2 / box.width - 1, 1 - (e.clientY - box.top) * 2 / box.height), camera);
      const hit = ray.intersectObjects(pickTargets, false)[0];
      if (hit) { const o = owner.get(hit.object); focus(o, false); onPick(o); }
    });
    canvas.addEventListener('webglcontextlost', () => { if (!dead) notice(adminText("显卡资源已释放，请刷新预览。", "GPU resources released. Refresh the preview."), true); });
    const markerShape = new T.BoxGeometry(1, 1.5, 1);
    const ringShape = new T.RingGeometry(.88, 1, 36);
    const jobs = new Map();
    for (const o of items) {
      const color = colors[o.kind] || colors.context;
      const marker = new T.Mesh(markerShape, new T.MeshStandardMaterial({ color, transparent: true, opacity: .62 }));
      marker.position.set(o.x, o.y + .75, o.z);
      const ring = new T.Mesh(ringShape, new T.MeshBasicMaterial({ color, side: T.DoubleSide }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(o.x, o.y + .035, o.z);
      ring.scale.setScalar(.7);
      scene.add(marker, ring);
      owner.set(marker, o); pickTargets.push(marker);
      groups.set(o, { body: marker, ring });
      const url = modelURL(o.model_path);
      // 保留外围坐标标记。限制不同模型的请求数量，优先加载草稿中的模型。
      if (url && (jobs.has(url) || jobs.size < 64)) {
        if (!jobs.has(url)) jobs.set(url, []);
        jobs.get(url).push(o);
      }
    }
    resize();
    const manager = new T.LoadingManager();
    manager.setURLModifier(path => {
      if (/^blob:/.test(path) || /^data:(?:image\/(?:jpeg|png|webp|avif)|application\/(?:octet-stream|gltf-buffer));base64,/i.test(path)) return path;
      const url = new URL(path, location.origin);
      if (url.origin === location.origin && /^\/(?:models|uploads)\/.+\.(?:bin|png|jpe?g|webp|avif|glb|gltf)$/i.test(url.pathname)) return url.href;
      throw new Error(adminText("预览仅加载本站模型资源", "Preview supports local models only."));
    });
    const loader = new T.GLTFLoader(manager);
    const draco = new T.DRACOLoader().setDecoderPath('/js/libs/draco/');
    loader.setDRACOLoader(draco);
    const queue = Array.from(jobs);
    let loaded = 0, finished = 0;
    function attach(template, o) {
      const { ring, body } = groups.get(o);
      const object = template.clone(true);
      object.position.set(o.x, o.y, o.z);
      object.rotation.set(number(o.rx), number(o.ry), number(o.rz));
      object.scale.set(number(o.sx, 1), number(o.sy, 1), number(o.sz, 1));
      object.traverse(node => {
        if (node.isLight) node.visible = false;
        if (!node.isMesh) return;
        owner.set(node, o); pickTargets.push(node);
        if (o.kind === 'delete') {
          node.material = new T.MeshBasicMaterial({ color: colors.delete, transparent: true, opacity: .42, depthWrite: false });
        }
      });
      scene.remove(body); owner.delete(body); pickTargets.splice(pickTargets.indexOf(body), 1);
      body.material.dispose();
      groups.get(o).body = object;
      scene.add(object);
      const box = new T.Box3().setFromObject(object);
      ring.scale.setScalar(Math.min(7, Math.max(.45, box.getSize(new T.Vector3()).length() * .24)));
      if (o === selected || (o.seq != null && o.seq === selected?.seq)) highlight();
    }
    async function worker() {
      while (!dead && queue.length) {
        const [url, rows] = queue.shift();
        try {
          const model = (await loader.loadAsync(url)).scene;
          if (dead) { release(model); return; }
          for (const row of rows) attach(model, row);
          loaded += rows.length; paint();
        } catch (_) { /* 失败时仍展示位置标记 */ }
        if (!dead) notice((adminText("正在加载模型", "Loading model") + ' ') + (++finished) + ' / ' + jobs.size);
      }
    }
    async function load() {
      if (queue.length) {
        try {
          const { MeshoptDecoder } = await import('/js/libs/meshopt/meshopt_decoder.module.js');
          loader.setMeshoptDecoder(MeshoptDecoder);
        } catch (_) { /* 压缩资产保留位置标记 */ }
        await Promise.all([worker(), worker(), worker()]);
      }
      if (!dead) {
        const rest = items.length - loaded;
        notice((adminText("模型", "Models") + ' ') + loaded + ' / ' + items.length + (rest ? ' · ' + rest + (' ' + adminText("个仅标示位置", " markers only")) : ''), !!rest);
      }
    }
    load();
    return {
      focus, setView(key) { focus(null); view(key); },
      destroy() {
        dead = true; observer.disconnect(); cancelAnimationFrame(frame); controls.dispose();
        release(scene); markerShape.dispose(); draco.dispose(); renderer.dispose(); canvas.remove();
      },
    };
  }

  async function mount(host, input, options) {
    const items = input.filter(o => [o.x, o.y, o.z].every(v => v != null && Number.isFinite(+v)))
      .map(o => ({ ...o, x: +o.x, y: +o.y, z: +o.z }));
    const { notice, onPick, signal } = options;
    if (!items.length) { notice(adminText("本次操作没有可展示的空间坐标。", "No coordinates to preview."), true); return; }
    const bounds = extent(items);
    let viewer;
    try {
      if (!window.THREE?.GLTFLoader) await window.loadThreeJS();
      if (signal.aborted) return;
      const renderer = new window.THREE.WebGLRenderer({ antialias: true, alpha: false });
      viewer = scene3D(window.THREE, renderer, host, items, bounds, onPick, notice);
    } catch (_) {
      if (signal.aborted) return;
      viewer = plan(host, items, bounds, onPick);
      options.fallback();
      notice(adminText("3D 不可用，已切换为俯视位置图。", "3D unavailable. Showing a top view."), true);
    }
    signal.addEventListener('abort', () => viewer.destroy(), { once: true });
    return { setView: viewer.setView, focus: seq => viewer.focus(items.find(o => o.seq != null && String(o.seq) === String(seq))) };
  }

  window.AdminMcpDraftViewer = { mount, views };
})();
