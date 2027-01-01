/**
 * Warm the exact scene/instancing shader variant, without rendering the whole
 * scene from a second camera. Late code-block materials and nearby diffuse maps
 * share the same idle budget as the batches.
 */
(function (win) {
  'use strict';
  if (win.PreloadSweeper || !win.WorldFrameBudget) return;
  const budget = win.WorldFrameBudget;
  const batches = new Set(), programs = new Set(), done = new WeakSet();
  const nearby = new Map(), checked = new WeakMap();
  let extraBytes = 0;
  const extraLimit = 96 * 1024 * 1024;
  const stats = { prepared: 0, reflected: 0, errors: 0, backoffs: 0, maxMs: 0, lastRenderMs: 0 };
  let raf = 0, wake = 0, until = 0, cooldown = 150, common = null;
  // Streamed village roofs use unlit maps, paths use double-sided PBR.
  // Prepare both instanced variants with the actual world lights.
  // The proxy never joins the world or allocates a GPU texture.
  function prepareCommon(world) {
    const T = win.THREE, r = world.renderer;
    if (common || !(budget.loading() || budget.fastWarm?.()) || !T || !r.compile) return;
    const mats = [new T.MeshStandardMaterial({ map: new T.Texture(), side: T.DoubleSide }),
      new T.MeshBasicMaterial({ map: new T.Texture() })];
    const geometry = new T.BoxGeometry();
    const im = new T.InstancedMesh(geometry, mats, 1);
    try {
      r.compile(im, world.camera, world.scene);
      for (const mat of mats) collectMaterial(r, mat);
      common = mats;
    } finally {
      im.dispose();
      geometry.dispose();
      if (!common) for (const mat of mats) { mat.map.dispose(); mat.dispose(); }
    }
  }
  function request() {
    if (!raf && !wake && (batches.size || programs.size || nearby.size)) raf = requestAnimationFrame(step);
  }
  function sleep(ms) {
    if (wake) return;
    wake = setTimeout(() => { wake = 0; request(); }, ms);
  }
  function time(fn, cost) {
    const t = performance.now();
    try { fn(); } catch (_) { stats.errors++; }
    const dt = performance.now() - t;
    stats.lastRenderMs = Math.round(dt);
    stats.maxMs = Math.max(stats.maxMs, stats.lastRenderMs);
    budget?.spent(dt, cost);
    if (dt > 12 && !budget?.loading()) {
      cooldown = Math.min(6000, Math.max(cooldown * 2, dt * 2));
      until = performance.now() + cooldown;
      stats.backoffs++;
    } else cooldown = Math.max(150, cooldown * .75);
  }
  function collectMaterial(r, material, target = programs) {
    // r185 compiles both faces of transparent double-sided surfaces, but
    // currentProgram only points to the last one. Include shared variants.
    const props = r.properties.get(material);
    const variants = props.programs?.values?.() || [props.currentProgram];
    for (const pr of variants) if (pr?.getUniforms && !done.has(pr)) target.add(pr);
  }
  function warmOne(program) {
    if (!program || done.has(program)) return true;
    if (program.isReady && !program.isReady()) return false;
    programs.delete(program);
    program.getUniforms();
    done.add(program);
    stats.reflected++;
    return true;
  }
  function consider(entry, player) {
    const root = entry.model;
    if (!root?.parent || root.userData?.__pendingReveal || !player || nearby.has(root) || nearby.size >= 96) return;
    const block = entry.isThreejsGenerated;
    if (!block && (extraBytes >= extraLimit || !/\.gltf(?:$|\?)/i.test(entry.data?.model_path || ''))) return;
    const p = root.position;
    const d2 = (p.x-player.x)**2 + (p.z-player.z)**2;
    if (d2 > (block ? 200*200 : 125*125) || checked.get(root) === root.children.length) return;
    // Let code blocks finish their initial asynchronous material setup.
    if (block && performance.now() - (root.userData?.__addedAt || 0) < 1200) return;
    nearby.set(root, { block, stack:[root], maps: new Set() });
    request();
  }
  function prepareNearby(world, r) {
    const player = win.player?.position;
    const [root, job] = nearby.entries().next().value;
    const p = root.position;
    if (!player || !root.parent || (p.x-player.x)**2 + (p.z-player.z)**2 > (job.block ? 200*200 : 125*125)) {
      nearby.delete(root); return;
    }
    const holder = new win.THREE.Group();
    // Retain a cursor for wide groups instead of copying their child lists.
    for (let i=0; i<32 && job.stack.length; i++) {
      const node = job.stack.pop();
      if (node.list && !node.isObject3D) {
        const child = node.list[node.next++];
        if (node.next < node.list.length) job.stack.push(node);
        if (child?.parent) job.stack.push(child);
        continue;
      }
      if (node.children.length) job.stack.push({list:node.children,next:0});
      if (!node.isMesh) continue;
      if (job.block) holder.children.push(node.children.length ? Object.assign(Object.create(node), {children:[]}) : node);
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const mat of mats) {
        if (!mat) continue;
        if (mat.map) job.maps.add(mat.map);
        if (job.block && mat.normalMap) job.maps.add(mat.normalMap);
        if (job.block && mat.roughnessMap) job.maps.add(mat.roughnessMap);
      }
    }
    if (holder.children.length) {
      for (const mat of r.compile(holder,world.camera,world.scene)) collectMaterial(r,mat);
      return;
    }
    for (const tex of job.maps) {
      job.maps.delete(tex);
      if (!tex?.isTexture || tex.isVideoTexture || tex.isRenderTargetTexture || !tex.version ||
          !tex.image?.width || !tex.image.height || r.properties.get(tex).__version === tex.version) continue;
      const bytes = Math.ceil(tex.image.width * tex.image.height * 4 * 4 / 3);
      if (bytes > (job.block ? 24 : 6)*1024*1024 || extraBytes + bytes > extraLimit) continue;
      if (budget.admitTexture && !budget.admitTexture(tex)) { job.maps.add(tex); return; }
      r.initTexture(tex);
      extraBytes += bytes;
      return;
    }
    if (!job.stack.length) { nearby.delete(root); checked.set(root, root.children.length); }
  }
  function step() {
    raf = 0;
    if (!batches.size && !programs.size && !nearby.size) return;
    const world = win.gameWorld;
    if (!world || document.hidden || world._paused || world.buildingManager?.adminMode ||
        world.buildingManager?.isAdminMode || (!budget.loading() && !budget.idle() && !budget.fastWarm?.())) return sleep(125);
    const delay = until - performance.now();
    if (delay > 0) return sleep(delay);
    const r = world.renderer;
    if (!r || !world.scene || !world.camera) return sleep(200);
    if (!budget.take('batch', 1)) return sleep(50);
    time(() => {
      if (!common && (budget.loading() || budget.fastWarm?.())) { prepareCommon(world); return; }
      // Dropped by Three.js on material disposal or context restore.
      for (const program of programs) {
        if (!r.info.programs.includes(program)) { programs.delete(program); continue; }
        try { if (warmOne(program)) return; }
        catch (err) { programs.delete(program); throw err; }
      }
      if (!batches.size) {
        if (nearby.size) {
          const root = nearby.keys().next().value;
          try { prepareNearby(world, r); } catch (e) { nearby.delete(root); checked.set(root,root.children.length); throw e; }
        }
        return;
      }
      const holder = new win.THREE.Group();
      for (const im of batches) {
        batches.delete(im);
        if (im.parent && im.count) holder.children.push(im);
        if (holder.children.length >= 16) break;
      }
      if (!holder.children.length) return;
      // compileAsync polls the same currentProgram. Poll it ourselves so that
      // disposing a material while it is compiling cannot leave a poll behind.
      const mats = r.compile(holder, world.camera, world.scene);
      for (const mat of mats) collectMaterial(r, mat);
      stats.prepared += holder.children.length;
    }, 1);
    request();
  }
  function cancel(mesh) {
    nearby.delete(mesh);
    batches.delete(mesh);
    if (mesh.material && !Array.isArray(mesh.material)) {
      const props = win.gameWorld?.renderer?.properties;
      if (props?.has?.(mesh.material)) programs.delete(props.get(mesh.material).currentProgram);
    }
  }
  function clear() {
    if (wake) clearTimeout(wake);
    if (raf) cancelAnimationFrame(raf);
    wake = raf = 0;
    programs.clear(); batches.clear(); nearby.clear(); extraBytes = 0;
    if (common) for (const mat of common) { mat.map.dispose(); mat.dispose(); }
    common = null;
  }
  win.PreloadSweeper = {
    enqueue(im) { if (im) { batches.add(im); request(); } },
    cancel, clear, warmOne, collectMaterial, consider,
    sweepAll() {
      const group = win.gameWorld?.scene?.getObjectByName('__geometryBatchRoot__');
      for (const m of group?.children || []) batches.add(m);
      request();
      return { queued: batches.size };
    },
    stats: () => ({ ...stats, active: !!(raf || wake), batches: batches.size, programs: programs.size, nearby: nearby.size, extraBytes })
  };
})(window);
