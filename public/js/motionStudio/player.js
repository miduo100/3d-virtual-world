// One renderer per workbench. Only the active clip owns an animation mixer.
(function () {
  'use strict';

  function release(root) {
    const resources = new Set();
    root?.traverse(node => {
      if (node.geometry) resources.add(node.geometry);
      if (node.skeleton) resources.add(node.skeleton);
      for (const material of [].concat(node.material || [])) {
        resources.add(material);
        for (const value of Object.values(material)) if (value?.isTexture) resources.add(value);
      }
    });
    for (const item of resources) {
      if (item.isTexture) item.image?.close?.();
      item.dispose();
    }
  }

  async function readAsset(input, signal, tr) {
    let data;
    if (input instanceof Blob) data = await input.arrayBuffer();
    else {
      const response = await fetch(window.fixAssetProtocol?.(input) || input, { signal });
      if (!response.ok || response.headers.get('Content-Type')?.includes('text/html')) {
        throw new Error(tr('找不到模型或动作文件', 'Could not load model or motion') + ' · HTTP ' + response.status);
      }
      data = await response.arrayBuffer();
    }
    signal.throwIfAborted();
    const manager = new THREE.LoadingManager();
    manager.setURLModifier(url => {
      if (/^(blob:|data:)/i.test(url)) return url;
      throw new Error(tr('请使用包含全部资源的 GLB 文件', 'Use a self-contained GLB file'));
    });
    const loader = new THREE.GLTFLoader(manager);
    const draco = new THREE.DRACOLoader().setDecoderPath('/js/libs/draco/');
    loader.setDRACOLoader(draco);
    try {
      if (window.fixGLBTextureURIs) data = await window.fixGLBTextureURIs(data);
      signal.throwIfAborted();
      const asset = await loader.parseAsync(data, '');
      if (signal.aborted) {
        release(asset.scene);
        signal.throwIfAborted();
      }
      return asset;
    } finally {
      draco.dispose();
    }
  }

  function stage(host, tr, onError) {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.02, 100);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    const canvas = renderer.domElement;
    canvas.style.cssText = 'display:block;width:100%;height:100%;background:radial-gradient(ellipse at 50% 42%, #223954, #101c2f 66%, #0a1424);';
    canvas.setAttribute('aria-label', tr('角色预览，拖动旋转，滚轮缩放', 'Character preview. Drag to rotate, scroll to zoom.'));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.replaceChildren(canvas);
    const controls = new THREE.OrbitControls(camera, canvas);
    controls.minDistance = 0.6;
    controls.maxDistance = 16;
    controls.maxPolarAngle = Math.PI * 0.54;
    controls.enablePan = false;
    const pivot = new THREE.Group();
    scene.add(pivot);
    scene.add(new THREE.HemisphereLight(0xdcecff, 0x9caec6, 1.95));
    const key = new THREE.DirectionalLight(0xffefd6, 2.15);
    key.position.set(3, 4, 4);
    const rim = new THREE.DirectionalLight(0x77bbff, 3.1);
    rim.position.set(-3, 2, -3);
    scene.add(key, rim);
    scene.fog = new THREE.Fog(0x172b43, 4, 8);
    const grid = new THREE.GridHelper(12, 36, 0x6684a4, 0x435f80);
    grid.material.transparent = true;
    grid.material.opacity = 0.44;
    grid.material.depthWrite = false;
    scene.add(grid);
    // Soft contact shadow keeps the feet readable with no extra shadow pass.
    const shade = document.createElement('canvas');
    shade.width = shade.height = 128;
    const ctx = shade.getContext('2d');
    const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(0,5,16,.82)');
    gradient.addColorStop(1, 'rgba(0,5,16,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.3),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shade), transparent: true, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.003;
    shadow.visible = false;
    scene.add(shadow);

    let width = 1, depth = 0.4;
    let overlay;
    function draw() {
      if (scene.fog) {
        // Zooming out to see a long weapon must not fade the avatar away.
        scene.fog.near = Math.max(4, controls.target.distanceTo(camera.position) + .35);
        scene.fog.far = scene.fog.near + 4;
      }
      renderer.render(scene, camera);
      overlay?.();
    }
    function resetCamera() {
      const d = Math.max(2, width / camera.aspect) * 0.625 / Math.tan(camera.fov * Math.PI / 360) + depth * 0.14;
      controls.target.set(0, 1, 0);
      camera.position.set(0, 1 + 0.09 * d, d);
      controls.update();
      draw();
    }
    function fit(model) {
      pivot.scale.setScalar(1);
      pivot.position.setScalar(0);
      pivot.updateMatrixWorld(true);
      model.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(model, true);
      const size = bounds.getSize(new THREE.Vector3());
      const center = bounds.getCenter(new THREE.Vector3());
      if (!Number.isFinite(size.length()) || size.y <= 0) {
        throw new Error(tr('模型中没有可显示的网格', 'No visible mesh in this model'));
      }
      const scale = 2 / size.y;
      width = size.x * scale;
      depth = size.z * scale;
      pivot.scale.setScalar(scale);
      pivot.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
      pivot.add(model);
      shadow.visible = true;
      resetCamera();
    }
    function resize() {
      if (!host.clientWidth || !host.clientHeight) return;
      camera.aspect = host.clientWidth / host.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(host.clientWidth, host.clientHeight, false);
      draw();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    controls.addEventListener('change', draw);
    function contextLost() {
      onError?.(tr('3D 预览已中断，请重新加载', '3D preview interrupted. Reload to try again.'));
    }
    canvas.addEventListener('webglcontextlost', contextLost);
    resize();
    function dispose() {
      observer.disconnect();
      controls.removeEventListener('change', draw);
      controls.dispose();
      canvas.removeEventListener('webglcontextlost', contextLost);
      release(scene);
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    }
    return { fit, resetCamera, draw, dispose, shadow, scene, camera, canvas, controls, renderer,
      setOverlay(callback) { overlay = callback; }
    };
  }

  function create(host, { onTime, onError, en = false } = {}) {
    const tr = (zh, english) => en ? english : zh;
    let view, model, modelUrl, embedded, modelRequest, clipRequest, activeKey;
    const recent = [];
    let mixer, action, frame, previous, exportable, fitted;
    let editor, editRequest, rest;
    let playing = false, loop = true, disposed = false;
    let duration = 0, time = 0;
    const notify = () => onTime?.(time, duration, playing);
    function sample() {
      // Assign time directly so seeking to the final frame never wraps to zero.
      action.time = time;
      mixer.update(0);
      view.draw();
      notify();
    }
    function tick(now) {
      if (!playing) return;
      try {
        time += Math.min(0.1, Math.max(0, (now - previous) / 1000));
        previous = now;
        if (time >= duration) {
          if (loop) time %= duration;
          else { time = duration; playing = false; }
        }
        sample();
        if (playing) frame = requestAnimationFrame(tick);
      } catch (error) {
        pause();
        onError?.(error.message);
      }
    }
    function pause() {
      cancelAnimationFrame(frame);
      playing = false;
      notify();
    }
    function play() {
      if (!action || playing || editRequest) return;
      if (time >= duration) time = 0;
      playing = true;
      previous = performance.now();
      sample();
      frame = requestAnimationFrame(tick);
    }
    function seek(seconds) {
      if (!action || editRequest || !Number.isFinite(seconds)) return;
      time = Math.max(0, Math.min(seconds, duration));
      previous = performance.now();
      sample();
    }
    function clearClip() {
      editRequest?.abort();
      editRequest = null;
      editor?.dispose();
      clipRequest?.abort();
      cancelAnimationFrame(frame);
      playing = false;
      time = duration = 0;
      exportable = null;
      if (mixer) {
        mixer.stopAllAction();
        mixer.uncacheRoot(model);
        mixer = action = null;
      }
    }
    function clearModel() {
      modelRequest?.abort();
      clearClip();
      if (model) {
        model.removeFromParent();
        release(model);
        view.shadow.visible = false;
      }
      recent.length = 0;
      model = modelUrl = embedded = activeKey = rest = null;
    }
    async function loadModel(url) {
      if (disposed) throw new DOMException('Disposed', 'AbortError');
      clearModel();
      notify();
      view?.draw();
      if (!url) throw new Error(tr('角色尚未配置模型', 'This character has no model'));
      const { signal } = modelRequest = new AbortController();
      await Promise.all([
        import('../anim-retarget-helper.js?v=2'),
        import('../duplicateBoneChainFixer.js'),
        import('../animConventionCompensator.js?v=3')
      ]);
      signal.throwIfAborted();
      const asset = await readAsset(url, signal, tr);
      try {
        signal.throwIfAborted();
        const root = asset.scene;
        window.MotionPoseView?.canonicalizeJoints(root);
        window.DuplicateBoneChainFixer.fix(root);
        // Normalize imported containers before recording local rest axes. A
        // newly authored clip must also work on slots without a source clip.
        window.AnimConventionCompensator?._diag?.(root);
        const joints = window.MotionEngine.joints(root);
        const bones = joints.size;
        if (!bones) throw new Error(tr('角色没有绑定骨骼，无法播放动作', 'This model has no skinned skeleton'));
        rest = [...joints.values()].flatMap(b => b.quaternion.clone().normalize().toArray());
        const platform = window.BoneAdapter?.detectModelPlatform(root)?.[0]?.platform || 'unknown';
        view ||= stage(host, tr, onError);
        view.fit(root);
        model = root;
        fitted = false;
        embedded = asset.animations;
        modelUrl = url;
        return { bones, platform };
      } catch (error) {
        asset.scene.removeFromParent();
        release(asset.scene);
        throw error;
      }
    }
    // The active mixer remains paused. Read the idle sample without starting
    // another mixer or replacing the version the user was comparing.
    async function editPose(options = {}) {
      if (!model || disposed) throw new Error(tr('请先加载角色模型', 'Load a character model first'));
      editRequest?.abort();
      editor?.dispose();
      pause();
      const request = editRequest = new AbortController();
      const { signal } = request;
      const joints = window.MotionEngine.joints(model);
      const current = action ? window.MotionPoseView.read(joints) : null;
      let idle = null;
      try {
        if (options.idleUrl) {
          const { prepared } = await prepareClip(options.idleUrl, 'idle', options.idleParams || {}, signal);
          signal.throwIfAborted();
          idle = window.MotionPoseView.firstPose(joints, rest, prepared);
        }
      } catch (error) {
        signal.throwIfAborted();
        console.warn('[MotionStudio] Idle pose unavailable', error);
      }
      try {
        signal.throwIfAborted();
        editor = window.MotionPoseView.create({
          ...options, view, model, joints, current, idle, rest: rest.slice(),
          onDispose() {
            editor = null;
            if (request === editRequest) editRequest = null;
          }
        });
        return editor;
      } catch (error) {
        if (request === editRequest) editRequest = null;
        throw error;
      }
    }
    // Use identical retargeting and parameter edits for playback and the idle start pose.
    async function prepareClip(url, key, params, signal) {
      // The original and an uploaded candidate can have different URLs.
      // Keep at most the two most recent sources for instant comparison.
      const index = recent.findIndex(entry => entry.url === url && entry.key === key);
      let cached,selected;
      if (index >= 0) {
        [cached] = recent.splice(index, 1);
      } else {
        let clips = embedded;
        if (url !== modelUrl) {
          const asset = await readAsset(url, signal, tr);
          clips = asset.animations;
          release(asset.scene);
          signal.throwIfAborted();
        }
        selected = window.AnimRetargetHelper.selectClip(clips, key);
        if (!selected) throw new Error(tr('文件不包含动作片段', 'No animation clip in this file'));
      }
      // A paused attack can have a twisted torso. Evaluate lean and head tilt
      // on the bind axes, just like the player does after clearing its mixer.
      if (!action) return prepareOnRig(url, key, params, cached, selected);
      const joints = window.MotionEngine.joints(model);
      const pose = window.MotionPoseView.read(joints);
      try {
        window.MotionPoseView.apply(joints, rest);
        return prepareOnRig(url, key, params, cached, selected);
      } finally {
        window.MotionPoseView.apply(joints, pose);
        model.updateMatrixWorld(true);
      }
    }
    function prepareOnRig(url, key, params, cached, selected) {
      const helper = window.AnimRetargetHelper;
      if (!cached) {
        const source = selected.name === 'GenesisLocalPose' ? selected.clone() :
          helper.processAnimClip(selected.clone(), model, key);
        cached = { url, key, source };
      }
      recent.unshift(cached);
      if (recent.length > 2) recent.pop();
      const { clip, bones, tracks, applied } = window.MotionEngine.transform(cached.source, params, { model, en });
      // Keep the portable clip separate from model-specific compensation.
      // The library applies the same correction when the GLB is imported.
      // Frame captures already use this character's local coordinate axes.
      const prepared = clip.name === 'GenesisLocalPose' ? clip.clone() :
        helper.prepareExternalClip(clip.clone(), model, key);
      // Convention correction uses rounded bind values. Keep quaternions on
      // the unit sphere before the mixer interpolates them.
      const q = new THREE.Quaternion();
      for (const { values } of prepared.tracks) {
        for (let i = 0; i < values.length; i += 4) {
          q.fromArray(values, i).normalize().toArray(values, i);
        }
      }
      return { clip, prepared, bones, tracks, applied };
    }
    async function loadClip(url, key, params = {}) {
      if (disposed) throw new DOMException('Disposed', 'AbortError');
      if (!model) throw new Error(tr('请先加载角色模型', 'Load a character model first'));
      const phase = activeKey === key && duration ? time / duration : 0;
      clearClip();
      const { signal } = clipRequest = new AbortController();
      try {
        if (!url) throw new Error(tr('尚未配置原动作', 'No source motion available'));
        const { clip, prepared, bones, tracks, applied } = await prepareClip(url, key, params, signal);
        signal.throwIfAborted();
        exportable = clip;
        mixer = new THREE.AnimationMixer(model);
        action = mixer.clipAction(prepared);
        action.setLoop(THREE.LoopOnce, 1);
        action.paused = true;
        action.play();
        duration = clip.duration;
        activeKey = key;
        time = phase * duration;
        if (clip.name === 'GenesisLocalPose') {
          window.MotionPoseView?.fitClip(view, model, prepared);
          fitted = true;
        } else if (!fitted && ['idle', 'walk', 'run'].includes(key)) {
          // A resting T-pose (or a raised weapon) can be much wider than the
          // moving character. Frame once, then preserve the camera across edits.
          mixer.update(0);
          view.fit(model);
          fitted = true;
        }
        play();
        return { duration, bones, tracks, applied };
      } catch (error) {
        signal.throwIfAborted();
        clearClip();
        view.draw();
        notify();
        throw error;
      }
    }
    async function exportClip() {
      if (!exportable || !action) throw new Error(tr('没有可导出的动作', 'No motion to export'));
      return window.MotionEngine.animationGLB(exportable, model);
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      clearModel();
      view?.dispose();
      view = null;
    }
    return {
      loadModel, loadClip, exportClip, play, pause, seek, setLoop(value) { loop = !!value; },
      editPose, resetCamera() {
        if (editor) return editor.resetCamera();
        view?.resetCamera();
        if (exportable?.name === 'GenesisLocalPose') window.MotionPoseView?.fitClip(view, model, exportable);
      }, dispose
    };
  }

  window.MotionPlayer = { create };
})();
