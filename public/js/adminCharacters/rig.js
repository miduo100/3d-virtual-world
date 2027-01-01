// 角色模板的骨骼、贴地与武器挂点。跟随编辑器的模板会话，三个分区共用同一个静态场景。
let _boneEditor = null;
let _currentBoneMap = {};
let calibrationConfig;
let weaponSocketConfig;

window.RoleRig = (() => {
  'use strict';
  const { $, tr, request, obj } = RoleUI;
  const text = key => _tchT('adminCharacters.' + key);
  const copy = value => JSON.parse(JSON.stringify(value));
  const axes = ['x', 'y', 'z'];
  const vec = (v, z = 0) => ({ x: Number(v?.x) || 0, y: Number(v?.y) || 0, z: Number(v?.z ?? z) || 0 });
  const roles = {
    root: /hips?$|pelvis|root/i,
    rightHand: /righthand$|hand_r$|r_hand$|handright|right.*hand$/i,
    camera: /camera$|cam$|head$|neck$/i
  };
  let source, view, selectedBone;
  let hasCenter, hasGround, socketDirty;

  function readPart(part, t) {
    if (part === 'bones') _currentBoneMap = copy(obj(t.bone_map));
    if (part === 'calibration') {
      const c = copy(obj(t.calibration_config));
      hasCenter = !!c.centerPoint;
      hasGround = Number.isFinite(c.groundHeight);
      calibrationConfig = {
        ...c, centerPoint: vec(c.centerPoint), groundHeight: Number(c.groundHeight) || 0,
        footContactPoints: Array.isArray(c.footContactPoints) ? c.footContactPoints : [],
        isCalibrated: !!(c.isCalibrated ?? t.is_calibrated)
      };
    }
    if (part === 'weapon') {
      socketDirty = false;
      weaponSocketConfig = copy(obj(t.weapon_socket_config));
      const hand = weaponSocketConfig.rightHand || {};
      weaponSocketConfig.rightHand = {
        boneName: '', confirmed: false, weaponType: 'lightsaber', ...hand,
        position: vec(hand.position), rotation: vec(hand.rotation, 90)
      };
    }
  }

  function refreshBoneStatus() {
    for (const role of Object.keys(roles)) {
      const name = _currentBoneMap[role];
      $('bone-dot-' + role).textContent = name ? '✓' : '○';
      $('bone-label-' + role).textContent = name || text('boneUnmarked');
    }
  }

  function showBones(s) {
    refreshBoneStatus();
    buildSuggestions(s.allBones);
    const panel = $('bone-list-panel');
    panel.replaceChildren();
    if (!s.allBones.length) panel.textContent = text('boneNoBones');
    for (const bone of s.allBones) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'role-bone-item';
      btn.textContent = bone.name;
      btn.onclick = () => openBonePopup(bone, 12, 12);
      panel.append(btn);
    }
  }

  function buildSuggestions(bones) {
    if (!view?.ready || view.tab !== 'bones') return;
    const list = $('bone-auto-suggestions');
    list.replaceChildren();
    const used = new Set(Object.values(_currentBoneMap));
    for (const [role, pattern] of Object.entries(roles)) {
      if (_currentBoneMap[role]) continue;
      const bone = bones.find(b => pattern.test(b.name) && !used.has(b.name));
      if (!bone) continue;
      const row = document.createElement('div');
      row.className = 'role-bone-suggestion';
      const label = document.createElement('span');
      label.textContent = text('boneRole' + role[0].toUpperCase() + role.slice(1)) + ' · ' + bone.name;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text('boneAutoApply');
      btn.onclick = () => { selectedBone = bone; assignBone(role); };
      row.append(label, btn);
      list.append(row);
    }
    if (!list.childElementCount) {
      list.textContent = !bones.length ? text('boneAutoNoBone') :
        Object.keys(roles).every(k => _currentBoneMap[k]) ? tr('已完成标记', 'All assigned') : text('boneAutoNone');
    }
  }

  function closeBonePopup() {
    selectedBone = null;
    if ($('bone-popup')) $('bone-popup').style.display = 'none';
    render(view);
  }

  function openBonePopup(bone, x, y) {
    const popup = $('bone-popup'), wrap = $('bone-canvas-wrap');
    selectedBone = bone;
    $('bone-popup-name').textContent = bone.name;
    popup.style.display = 'block';
    popup.style.left = Math.max(0, Math.min(wrap.clientWidth - popup.offsetWidth - 4, x + 10)) + 'px';
    popup.style.top = Math.max(0, Math.min(wrap.clientHeight - popup.offsetHeight - 4, y + 10)) + 'px';
    render(view);
  }

  function assignBone(role) {
    if (!selectedBone || view?.tab !== 'bones' || !view.ready) return;
    if (role === null) {
      for (const key of Object.keys(roles)) if (_currentBoneMap[key] === selectedBone.name) delete _currentBoneMap[key];
    } else {
      _currentBoneMap[role] = selectedBone.name;
    }
    closeBonePopup();
    refreshBoneStatus();
    buildSuggestions(view.allBones);
    window.RoleEditor.mark('bones');
  }

  function updateCalibrationUI() {
    const cfg = calibrationConfig;
    const count = cfg.footContactPoints.length;
    $('center-point-value').textContent = axes.map(axis => cfg.centerPoint[axis].toFixed(2)).join(', ');
    $('ground-height-value').textContent = cfg.groundHeight.toFixed(2);
    $('calibration-status').textContent = text(cfg.isCalibrated ? 'calibStatusCalibrated' : 'calibStatusNotCalibrated');
    $('foot-contact-status').textContent = count
      ? _tchTp('adminCharacters.calibFootMarkedCount', { count }) : text('calibFootUnmarked');
  }

  function markCalibration() {
    calibrationConfig.isCalibrated = false;
    updateCalibrationUI();
    window.RoleEditor.mark('calibration');
  }

  function readPosition(s) {
    const p = s.model.position;
    calibrationConfig.centerPoint = {
      x: -p.x / s.scale, y: calibrationConfig.centerPoint.y, z: -p.z / s.scale
    };
    calibrationConfig.groundHeight = -p.y / s.scale;
    hasCenter = hasGround = true;
  }

  function setCenterLocked(locked) {
    const control = view?.gizmo;
    if (control) {
      control.enabled = !locked;
      (control.getHelper?.() || control).visible = !locked;
    }
    document.querySelectorAll('#tmpl-sub-calibration [data-step="3"] button span').forEach(label => {
      label.textContent = locked ? tr('解锁中心点', 'Unlock center') : tr('锁定中心点', 'Lock center');
    });
    render(view);
  }

  function lockCenterPoint() {
    if (view?.tab !== 'calibration' || !view.ready) return;
    if (view.gizmo?.enabled === false) { setCenterLocked(false); return; }
    readPosition(view);
    setCenterLocked(true);
    markCalibration();
    showToast(text('calibCenterLocked'));
  }

  function moveContacts(s) {
    calibrationConfig.footContactPoints.forEach((point, i) => {
      s.contacts[i].position.copy(point).multiplyScalar(s.scale).add(s.model.position);
    });
  }

  function showContacts(s) {
    s.contacts = calibrationConfig.footContactPoints.map(() => {
      const marker = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 8),
        new THREE.MeshBasicMaterial({ color: 0xff4d4d, transparent: true, depthTest: false, depthWrite: false }));
      marker.renderOrder = 3;
      s.scene.add(marker);
      return marker;
    });
    moveContacts(s);
  }

  function refreshContacts(s) {
    for (const m of s.contacts) releaseTree(m);
    const points = calibrationConfig.footContactPoints;
    hasGround = !!points.length;
    calibrationConfig.groundHeight = points.length ? Math.min(...points.map(p => p.y)) : s.bounds.min.y;
    positionModel(s);
    showContacts(s);
    markCalibration();
    render(s);
  }

  function clearAllContactPoints() {
    if (!view?.ready || view.tab !== 'calibration') return;
    calibrationConfig.footContactPoints = [];
    refreshContacts(view);
  }

  function pickContact(s, ray) {
    const contact = ray.intersectObjects(s.contacts, false)[0];
    if (contact) {
      calibrationConfig.footContactPoints.splice(s.contacts.indexOf(contact.object), 1);
    } else {
      const hit = s.skin ? ray.intersectObject(s.model, true)[0] : ray.intersectObjects(s.markers, false)[0];
      if (!hit) return;
      const point = s.skin ? hit.point : hit.object.position;
      let closest = '', distance = Infinity;
      for (const marker of s.markers) {
        const d = marker.position.distanceToSquared(point);
        if (d < distance) { closest = marker.userData.bone.name; distance = d; }
      }
      const local = point.clone().sub(s.model.position).divideScalar(s.scale);
      calibrationConfig.footContactPoints.push({ ...vec(local), boneName: closest });
    }
    refreshContacts(s);
  }

  function reset(template = {}) {
    dispose();
    source = template || {};
    for (const part of ['bones', 'calibration', 'weapon']) readPart(part, source);
    clearPanel();
  }

  function revert(part, template = source) {
    readPart(part, template);
    clearPanel();
    if (view?.ready) {
      if (part === 'calibration') positionModel(view);
      setupMode(view);
    }
  }

  function canSave(part) {
    if (part === 'weapon') return true;
    if (part === 'bones') return !!(view?.ready && view.allBones.length);
    return !!(part === 'calibration' && view?.ready);
  }

  // 未操作过挂点时不发送默认值，允许模型不可用时仍单独更换/解绑武器。
  function weaponPatch() {
    return socketDirty ? { weapon_socket_config: copy(weaponSocketConfig) } : {};
  }

  function weaponSaved(patch) {
    if (patch?.weapon_socket_config && JSON.stringify(patch.weapon_socket_config) === JSON.stringify(weaponSocketConfig)) {
      socketDirty = false;
    }
  }

  async function save(part) {
    if (!source?.id || !canSave(part) || !['bones', 'calibration'].includes(part)) {
      throw Error(tr('请先加载角色模型。', 'Load the character model first.'));
    }
    const session = source;
    const bones = part === 'bones';
    const payload = bones
      ? { bone_map: copy(_currentBoneMap) }
      : { calibration_config: { ...copy(calibrationConfig), isCalibrated: true }, is_calibrated: true };
    const endpoint = bones ? '/bone-map' : '/calibration';
    await request('/' + encodeURIComponent(session.id) + endpoint, 'PUT', payload);
    if (!bones && source === session) {
      calibrationConfig.isCalibrated = true;
      updateCalibrationUI();
    }
    return payload;
  }

  function releaseTree(root) {
    if (!root) return;
    const resources = new Set();
    root.traverse(node => {
      if (node.geometry) resources.add(node.geometry);
      if (node.skeleton) resources.add(node.skeleton);
      for (const mat of [].concat(node.material || [])) {
        if (!mat) continue;
        resources.add(mat);
        for (const value of Object.values(mat)) if (value?.isTexture) resources.add(value);
      }
    });
    for (const res of resources) {
      res.dispose?.();
      if (res.isTexture) res.image?.close?.();
    }
    root.removeFromParent();
  }

  function detachGizmo(s) {
    if (!s.gizmo) return;
    s.gizmo.detach();
    (s.gizmo.getHelper?.() || s.gizmo).removeFromParent();
    s.gizmo.dispose();
    s.gizmo = null;
    s.orbit.enabled = true;
  }

  function dispose() {
    const s = view;
    view = _boneEditor = null;
    closeBonePopup();
    if (!s) return;
    s.abort.abort();
    s.weaponAbort?.abort();
    // 清除列表按钮捕获的 Bone 引用，避免关闭后仍持有上个角色的整个场景。
    $('bone-list-panel').replaceChildren();
    $('bone-auto-suggestions').replaceChildren();
    s.observer?.disconnect();
    cancelAnimationFrame(s.frame);
    detachGizmo(s);
    s.orbit?.dispose();
    releaseTree(s.scene);
    if (s.renderer) {
      s.renderer.dispose();
      s.renderer.forceContextLoss();
      s.renderer.domElement.remove();
    }
    s.message?.remove();
  }

  function message(s, label, retry = false) {
    s.message?.remove();
    if (!label) return;
    const box = document.createElement('div');
    box.className = 'role-rig-message';
    box.setAttribute('role', 'status');
    box.textContent = label;
    if (retry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = tr('重新加载', 'Retry');
      btn.onclick = () => { dispose(); show(s.tab); };
      box.append(btn);
    }
    s.host.append(box);
    s.message = box;
  }

  // Canvas 随分区移动。骨骼与校准之间切换不重新解析 GLB，也不保留第二个 WebGL 上下文。
  async function show(tab) {
    const host = tab === 'bones' ? $('bone-canvas-wrap')
      : ['calibration', 'weapon'].includes(tab) ? $('calibration-preview') : null;
    if (!host) { dispose(); return; }

    if (view && !view.failed) {
      const changeAngle = (tab === 'weapon') !== (view.tab === 'weapon');
      view.host = host;
      view.tab = tab;
      if (view.ready) {
        host.append(view.renderer.domElement);
        setupMode(view);
        resize(view);
        if (changeAngle) resetCalibrationView();
      } else if (view.message) host.append(view.message);
      return;
    }
    dispose();
    const s = view = {
      tab, host, abort: new AbortController(), allBones: [], markers: [], contacts: [],
      ready: false, failed: false, skin: true, frame: 0
    };
    clearPanel();
    window.RoleEditor?.refresh?.();
    if (!source?.glb_url) {
      s.failed = true;
      message(s, tr('内置角色没有独立模型，无法调整骨骼和校准。', 'No separate model for this built-in character.'));
      return;
    }
    message(s, text('calibLoading'));
    try {
      const { scene: model } = await RolePreview.gltf(source.glb_url, s.abort.signal);
      if (view !== s) { releaseTree(model); return; }
      s.scene = new THREE.Scene();
      s.model = model;
      s.scene.add(model);
      createScene(s);
      message(s, '');
      s.ready = true;
      setupMode(s);
    } catch (err) {
      if (view !== s) return;
      dispose();
      // 旧场景及事件已销毁，保留一条可重试的模型状态。
      view = { host: s.host, tab: s.tab, failed: true, abort: new AbortController() };
      const status = /^HTTP [45]\d\d$/.test(err.message) ? ' (' + err.message + ')' : '';
      const label = err.message === 'HTTP 404' ? RoleUI.missingModel(source.glb_url) :
        tr('模型加载失败，请检查文件或 3D 支持。', 'Cannot load the model. Check the file and 3D support.') + status;
      message(view, label, true);
      clearPanel();
    }
    window.RoleEditor?.refresh?.();
  }

  // 配置采用 world.js 中的模型原始单位。显示时乘比例并取反，点选或拖动时做逆变换。
  function positionModel(s) {
    const bounds = s.bounds;
    if (!hasCenter) {
      const center = bounds.getCenter(new THREE.Vector3());
      calibrationConfig.centerPoint = { x: center.x, y: 0, z: center.z };
    }
    if (!hasGround) calibrationConfig.groundHeight = bounds.min.y;
    const { centerPoint, groundHeight } = calibrationConfig;
    s.model.position.set(-centerPoint.x, -groundHeight, -centerPoint.z).multiplyScalar(s.scale);
    s.model.updateMatrixWorld(true);
  }

  function createScene(s) {
    const model = s.model;
    const bounds = s.bounds = new THREE.Box3();
    s.skinMaterials = new Set();
    const bones = new Set();
    model.updateMatrixWorld(true);
    model.traverse(node => {
      if (node.isBone) bones.add(node);
      if (!node.isMesh) return;
      for (const mat of [].concat(node.material || [])) if (mat?.visible) s.skinMaterials.add(mat);
      node.skeleton?.bones?.forEach(bone => bones.add(bone));
      const geo = node.geometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      if (!geo.boundingBox) return;
      // 运行时蒙皮几何体用顶点包围盒，不重复计入骨架的缩放。
      bounds.union(node.isSkinnedMesh ? geo.boundingBox : geo.boundingBox.clone().applyMatrix4(node.matrixWorld));
    });
    const dim = bounds.getSize(new THREE.Vector3());
    const span = Math.max(dim.x, dim.y, dim.z);
    if (!Number.isFinite(span) || !span) throw Error('Empty model');
    s.scale = 1.8 / span;
    model.scale.setScalar(s.scale);
    positionModel(s);
    s.size = dim.multiplyScalar(s.scale);
    s.allBones = [...bones].filter(b => b.name);
    s.scene.background = new THREE.Color(0x101922);
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(2, 4, 3);
    s.scene.add(new THREE.HemisphereLight(0xf1f5ff, 0xa6b0c3, 1.9), sun);
    const cross = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.45, 0.001, 0), new THREE.Vector3(0.45, 0.001, 0),
      new THREE.Vector3(0, 0.001, -0.45), new THREE.Vector3(0, 0.001, 0.45)
    ]);
    s.scene.add(new THREE.GridHelper(8, 40, 0x4a6b72, 0x233442),
      new THREE.LineSegments(cross, new THREE.LineBasicMaterial({ color: 0x47e7ac })));
    if (bones.size) {
      s.skeleton = new THREE.SkeletonHelper(model);
      s.scene.add(s.skeleton);
      const geo = new THREE.SphereGeometry(0.021, 10, 8);
      for (const bone of s.allBones) {
        const marker = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
          color: 0xe99743, depthTest: false, depthWrite: false, transparent: true
        }));
        marker.userData.bone = bone;
        marker.renderOrder = 2;
        s.scene.add(marker);
        s.markers.push(marker);
      }
    }
    s.camera = new THREE.PerspectiveCamera(42, 1, 0.005, 150);
    const renderer = s.renderer = new THREE.WebGLRenderer({ antialias: true });
    $('bone-canvas')?.remove();
    const canvas = renderer.domElement;
    canvas.id = 'bone-canvas';
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    s.host.append(canvas);
    s.orbit = new THREE.OrbitControls(s.camera, canvas);
    s.orbit.addEventListener('change', () => render(s));
    s.orbit.minDistance = 0.08;
    s.orbit.maxDistance = 45;
    const { signal } = s.abort;
    canvas.addEventListener('pointerdown', e => {
      s.pointer = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
    }, { signal, capture: true });
    canvas.addEventListener('click', e => {
      if (!s.pointer || Math.hypot(e.clientX - s.pointer.x, e.clientY - s.pointer.y) > 5) return;
      pick(s, e);
      s.pointer = null;
    }, { signal });
    $('tmpl-weapon-id')?.addEventListener('change', refreshWeapon, { signal });
    s.observer = new ResizeObserver(() => resize(s));
    for (const id of ['bone-canvas-wrap','calibration-preview']) if ($(id)) s.observer.observe($(id));
    resize(s);
    resetCalibrationView();
  }

  function resize(s) {
    if (view !== s || !s.renderer) return;
    const { clientWidth: w, clientHeight: h } = s.host;
    if (!w || !h) return;
    s.camera.aspect = w / h;
    s.camera.updateProjectionMatrix();
    s.renderer.setSize(w, h, false);
    render(s);
  }

  function resetCalibrationView() {
    const s = view;
    if (!s?.orbit) return;
    const { size, camera, orbit } = s;
    const half = Math.max(size.x / camera.aspect, size.y, 0.6) * 0.6;
    const distance = half / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) + size.z / 2;
    orbit.target.set(0, size.y * 0.5, 0);
    // 从持剑手一侧观察，避免正面视角下沿 Z 轴的剑身被手掌遮住。
    const angle = s.tab === 'weapon' ? -Math.PI / 4 : 0;
    camera.position.set(distance * Math.sin(angle), orbit.target.y + distance * 0.12, distance * Math.cos(angle));
    orbit.update();
    render(s);
  }

  // 预览是静态姿势。只在拖动、缩放、尺寸或数据改变时安排绘制，不维持常驻动画循环。
  function render(s) {
    if (!s?.renderer || view !== s || s.frame) return;
    s.frame = requestAnimationFrame(() => {
      s.frame = 0;
      if (s !== view) return;
      s.model.updateMatrixWorld(true);
      const mapped = new Set(Object.values(_currentBoneMap));
      for (const marker of s.markers) {
        const bone = marker.userData.bone;
        marker.position.setFromMatrixPosition(bone.matrixWorld);
        marker.material.color.setHex(s.tab !== 'bones' ? 0x65cce7 :
          bone === selectedBone ? 0x598aff : mapped.has(bone.name) ? 0x40da8c : 0xff9d40);
        marker.visible = s.tab === 'bones' || !s.skin;
      }
      if (s.skeleton) s.skeleton.visible = !s.skin;
      s.renderer.render(s.scene, s.camera);
    });
  }

  function showSkin(s, on) {
    // 只隐藏角色皮肤，保留骨骼下挂载的武器与坐标轴。
    s.skin = on;
    for (const material of s.skinMaterials) material.visible = on;
    render(s);
  }

  function toggleSkeleton() {
    if (view?.ready) showSkin(view, !view.skin);
  }

  function gizmo(s, target, changed) {
    detachGizmo(s);
    const control = s.gizmo = new THREE.TransformControls(s.camera, s.renderer.domElement);
    control.setSize(0.72);
    control.attach(target);
    s.scene.add(control.getHelper?.() || control);
    control.addEventListener('change', () => render(s));
    control.addEventListener('objectChange', changed);
    control.addEventListener('dragging-changed', e => {
      s.orbit.enabled = !e.value;
      if (e.value) s.pointer = null;
    });
  }

  function clearPanel() {
    closeBonePopup();
    $('bone-no-glb-tip').hidden = !!source?.glb_url;
    $('bone-editor-wrap').hidden = !source?.glb_url;
    $('bone-list-panel').replaceChildren();
    $('bone-auto-suggestions').textContent = view?.failed ? tr('模型不可用', 'Model unavailable') : text('boneAutoLoading');
    $('right-hand-bone').replaceChildren(new Option(text('calibSelectRightHand'), ''));
    $('bone-from-bind-hint').style.display = 'none';
    $('bone-manual-hint').style.display = '';
    $('right-hand-bone').disabled = true;
    setSocketEnabled(false);
    syncRotation();
    updateCalibrationUI();
    refreshBoneStatus();
    document.querySelectorAll('#tmpl-sub-calibration button').forEach(b => { b.disabled = true; });
  }

  function setupMode(s) {
    closeBonePopup();
    detachGizmo(s);
    clearSocket(s);
    if (s.tab !== 'bones') _boneEditor = null;
    showSkin(s, true);
    s.pointer = null;
    for (const marker of s.contacts) releaseTree(marker);
    s.contacts = [];
    if (s.tab === 'bones') {
      _boneEditor = s;
      showBones(s);
    } else if (s.tab === 'weapon') {
      setupWeapon(s);
    } else {
      document.querySelectorAll('#tmpl-sub-calibration button').forEach(b => { b.disabled = false; });
      updateCalibrationUI();
      showContacts(s);
      gizmo(s, s.model, () => {
        readPosition(s);
        moveContacts(s);
        markCalibration();
      });
      setCenterLocked(false);
    }
    render(s);
  }

  function pick(s, e) {
    if (s.tab === 'weapon') return;
    const rect = s.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(
      2 * (e.clientX - rect.left) / rect.width - 1,
      1 - 2 * (e.clientY - rect.top) / rect.height
    ), s.camera);
    if (s.tab === 'bones') {
      const hit = ray.intersectObjects(s.markers, false)[0];
      if (!hit) { closeBonePopup(); return; }
      openBonePopup(hit.object.userData.bone, e.clientX - rect.left, e.clientY - rect.top);
    } else {
      pickContact(s, ray);
    }
  }

  function setSocketEnabled(on) {
    document.querySelectorAll('#rc-socket [data-step="2"] button, #rc-socket input')
      .forEach(el => { el.disabled = !on; });
  }

  function setupWeapon(s) {
    const select = $('right-hand-bone');
    const named = new Set(s.allBones.map(bone => bone.name));
    const mapped = named.has(_currentBoneMap.rightHand) ? _currentBoneMap.rightHand : null;
    const hand = weaponSocketConfig.rightHand;
    // world.js 优先使用骨骼绑定中的右手。存在绑定时避免用另一套挂点覆盖运行时不会读取的骨骼名。
    select.replaceChildren(new Option(text('calibSelectRightHand'), ''),
      ...[...named].map(name => new Option(name, name)));
    select.value = mapped || hand.boneName || '';
    select.disabled = !!mapped || !named.size;
    $('bone-from-bind-hint').style.display = mapped ? '' : 'none';
    $('bone-manual-hint').style.display = mapped ? 'none' : '';
    $('bone-manual-hint').textContent = !named.size ? text('boneNoBones') :
      tr('选择右手骨骼以调整挂点。', 'Choose a joint to adjust the socket.');
    mountSocket(s);
  }

  function clearSocket(s) {
    if (s.socket) {
      detachGizmo(s);
      releaseTree(s.socket);
      s.socket = null;
    }
    s.weaponAbort?.abort();
    s.weaponAbort = null;
  }

  function sword(group, config) {
    // This editor renders a static pose. releaseTree owns geometry and material disposal.
    const model = window.SaberVisual.create(THREE, config);
    group.add(model.group);
    window.SaberVisual.fitSocket(model.group, group);
    model.update(0, config.glow_intensity ?? 0.8);
  }

  async function mountSocket(s) {
    clearSocket(s);
    const hand = weaponSocketConfig.rightHand;
    const bone = s.allBones.find(b => b.name === $('right-hand-bone').value);
    setSocketEnabled(!!bone);
    syncRotation();
    if (!bone) return;
    const socket = s.socket = new THREE.Group();
    socket.add(new THREE.AxesHelper(0.25));
    // 挂在骨骼的局部坐标系，位置和欧拉角与运行时武器变换一致。
    bone.add(socket);
    socket.position.copy(hand.position);
    socket.rotation.set(...axes.map(a => THREE.MathUtils.degToRad(hand.rotation[a])));
    gizmo(s, socket, () => {
      hand.position = vec(socket.position);
      hand.rotation = Object.fromEntries(axes.map(a => [a, THREE.MathUtils.radToDeg(socket.rotation[a])]));
      markSocket();
      syncRotation();
    });
    setSocketMode('translate');
    const id = $('tmpl-weapon-id').disabled ? source.weapon_id : $('tmpl-weapon-id').value;
    const weapon = typeof _weaponsList !== 'undefined' && _weaponsList.find(w => String(w.id) === id);
    const cfg = weapon ? obj(weapon.config) : id && id === source.weapon_id ? obj(source.weapon_config) : {};
    const url = weapon?.glb_url || cfg.glb_url;
    if (url) {
      const controller = s.weaponAbort = new AbortController();
      try {
        const { scene: model } = await RolePreview.gltf(url, controller.signal);
        if (view !== s || socket !== s.socket) { releaseTree(model); return; }
        model.scale.setScalar(Number(cfg.size) || 1);
        socket.add(model);
      } catch {
        if (view !== s || socket !== s.socket || controller.signal.aborted) return;
        sword(socket, cfg);
        showToast(tr('武器模型加载失败，暂用示意剑预览挂点。', 'Weapon unavailable. Showing a reference blade.'), 'warn');
      }
    } else if (id) {
      sword(socket, cfg);
    }
    render(s);
  }

  function markSocket(confirmed = false) {
    const hand = weaponSocketConfig.rightHand;
    hand.boneName = $('right-hand-bone').value;
    hand.confirmed = confirmed;
    socketDirty = true;
    window.RoleEditor.mark('weapon');
    render(view);
  }

  function refreshWeapon() {
    if (view?.ready && view.tab === 'weapon') mountSocket(view);
  }

  function selectRightHandBone() {
    if (!view?.ready || view.tab !== 'weapon') return;
    markSocket();
    mountSocket(view);
  }

  function setSocketMode(mode) {
    if (!view?.socket) return;
    view.gizmo.setMode(mode);
    for (const name of ['translate', 'rotate']) {
      $('socket-mode-' + name).setAttribute('aria-pressed', mode === name ? 'true' : 'false');
    }
    render(view);
  }

  function syncRotation() {
    for (const a of axes) {
      const id = 'socketRot' + a.toUpperCase();
      const value = Math.round(weaponSocketConfig.rightHand.rotation[a]);
      $(id).value = value;
      $(id + 'V').textContent = value + '°';
    }
  }

  function stepSocketRot(axis, delta) {
    const el = $('socketRot' + axis);
    el.value = Number(el.value) + delta;
    onSocketRotSlider();
  }

  function onSocketRotSlider() {
    if (!view?.socket) return;
    const rot = weaponSocketConfig.rightHand.rotation;
    for (const a of axes) rot[a] = Number($('socketRot' + a.toUpperCase()).value);
    view.socket.rotation.set(...axes.map(a => THREE.MathUtils.degToRad(rot[a])));
    syncRotation();
    markSocket();
  }

  function confirmWeaponSocket() {
    if (!view?.socket) return;
    markSocket(true);
    showToast(tr('插槽已确认，保存武器装配后生效。', 'Socket confirmed. Save the weapon setup to apply.'));
  }

  // 现有内联控件和管理后台语言切换回调。
  Object.assign(window, {
    assignBone, closeBonePopup, resetCalibrationView, toggleSkeleton, lockCenterPoint, clearAllContactPoints,
    selectRightHandBone, setSocketMode, stepSocketRot, onSocketRotSlider, confirmWeaponSocket,
    _buildAutoSuggestions: buildSuggestions, _refreshBoneStatusUI: refreshBoneStatus,
    updateFootContactStatus: updateCalibrationUI
  });
  return { reset, show, dispose, revert, save, canSave, weaponPatch, weaponSaved, refreshWeapon, resetView: resetCalibrationView };
})();
