/**
 * 建筑工作室预览。主视图复用后台已有的 Three.js 和主世界组件渲染器。
 * 小图和 WebGL 不可用时走 previewSoftware.js，所有视图共用同一取景规则。
 */
(function () {
  'use strict';
  const software = window.GeometryStudioSoftware;
  const home = { yaw: 0.57, pitch: 0.40, zoom: 1 };
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

  // 初始角度包住整个建筑。旋转时保持同一比例，避免随轮廓宽窄忽大忽小。
  function cameraView(size, aspect, state) {
    const [w, h, d] = size;
    const sx = Math.sin(home.yaw), cx = Math.cos(home.yaw);
    const horizontal = w * cx + d * sx;
    const vertical = h * Math.cos(home.pitch) + (d * cx + w * sx) * Math.sin(home.pitch);
    const span = Math.max(horizontal / aspect, vertical, 0.01) / (0.85 * state.zoom);
    return { yaw: state.yaw, pitch: state.pitch, span };
  }

  function thumbnail(canvas, components) {
    // 独立离屏采样后缩小，既不更改调用方的布局尺寸，也不占用 WebGL 上下文。
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    if (!components?.length || !width || !height) return;
    const model = software.build(components);
    if (!model) return;
    const output = document.createElement('canvas');
    const ratio = Math.min(2, 480 / Math.max(width, height));
    output.width = Math.round(width * ratio);
    output.height = Math.round(height * ratio);
    software.render(output, model, cameraView(model.size, width / height, home));
    ctx.drawImage(output, 0, 0, width, height);
  }

  function createScene(canvas, gl, T) {
    const scene = new T.Scene();
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
    const renderer = new T.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true });
    renderer.setClearColor(0, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;

    const sun = new T.DirectionalLight(0xfff0d9, 2.25);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.radius = 3;
    sun.shadow.bias = -0.0003;
    const fill = new T.DirectionalLight(0xd1e6ff, 0.92);
    fill.position.set(3, 2, -4);
    const floor = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShadowMaterial({ color: 0x203853, opacity: 0.24 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(new T.HemisphereLight(0xf0f7ff, 0xc4bcc2, 1.87), sun, fill, floor);
    let group, extent = 1;

    function releaseGroup() {
      if (!group) return;
      scene.remove(group);
      const shapes = new Set();
      group.traverse(child => {
        if (child.geometry) shapes.add(child.geometry);
        child.material?.dispose();
      });
      for (const shape of shapes) shape.dispose();
      group = null;
    }

    function load(components) {
      releaseGroup();
      floor.visible = !!components.length;
      if (!components.length) return null;
      group = window.GeometryRenderer.renderFromComponents(components, T);
      scene.add(group);
      const bounds = new T.Box3().setFromObject(group, true);
      if (bounds.isEmpty()) return null;
      group.position.copy(bounds.getCenter(new T.Vector3())).negate();
      const size = bounds.getSize(new T.Vector3());
      extent = Math.max(0.1, size.length());
      floor.position.y = -size.y / 2 - extent * 0.0001;
      floor.scale.setScalar(6 * extent);
      sun.position.set(-1.4, 2.4, 1.25).multiplyScalar(extent);
      sun.shadow.normalBias = extent * 0.001;
      const shadow = sun.shadow.camera;
      shadow.left = shadow.bottom = -extent;
      shadow.right = shadow.top = extent;
      shadow.near = extent * 0.01;
      shadow.far = 6 * extent;
      shadow.updateProjectionMatrix();
      // 灯光与建筑在旋转相机时都不动，阴影贴图只在换建筑时更新。
      renderer.shadowMap.needsUpdate = true;
      return size.toArray();
    }

    function draw(width, height, view) {
      if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false);
      if (!view) return renderer.clear();
      const { yaw, pitch, span } = view;
      camera.right = span * width / height / 2;
      camera.left = -camera.right;
      camera.top = span * 0.48;
      camera.bottom = -span * 0.52;
      camera.near = extent * 0.01;
      camera.far = extent * 6;
      camera.position.setFromSphericalCoords(2 * extent, Math.PI / 2 - pitch, yaw);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    }

    return {
      draw, load,
      dispose() {
        releaseGroup();
        floor.geometry.dispose();
        floor.material.dispose();
        sun.shadow.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
      }
    };
  }

  function mount(container) {
    const current = { ...home }, target = { ...home };
    let canvas, scene, model, size, frame = 0, disposed = false, loading = false, parts = [];
    const pointers = new Map();
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const abort = new AbortController();
    const options = { signal: abort.signal };

    function invalidate() {
      if (!disposed && !frame) frame = requestAnimationFrame(paint);
    }
    function resetView() {
      // 多次绕楼旋转后，走最近方向回到正面。
      current.yaw -= Math.round((current.yaw - home.yaw) / (2 * Math.PI)) * 2 * Math.PI;
      Object.assign(target, home);
      invalidate();
    }
    function zoom(factor) {
      target.zoom = clamp(target.zoom * factor, 0.42, 4.5);
      invalidate();
    }
    function rotate(x, y) {
      target.yaw -= x;
      target.pitch = clamp(target.pitch + y, 0.05, 1.49);
      invalidate();
    }
    function pinchDistance() {
      const [a, b] = pointers.values();
      return Math.hypot(a.x - b.x, a.y - b.y);
    }
    function bindInput(el) {
      el.tabIndex = 0;
      const zh = '模型预览，方向键旋转，加减键缩放';
      const en = 'Model preview. Use arrow keys to rotate and plus or minus to zoom.';
      el.setAttribute('aria-label', window.adminText?.(zh, en) || (document.documentElement.lang.startsWith('en') ? en : zh));
      el.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;cursor:grab';
      el.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        el.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        el.style.cursor = 'grabbing';
      }, options);
      el.addEventListener('pointermove', e => {
        const old = pointers.get(e.pointerId);
        if (!old) return;
        const previous = pointers.size === 2 ? pinchDistance() : 0;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (previous > 0) zoom(pinchDistance() / previous);
        else if (pointers.size === 1) rotate((e.clientX - old.x) * 0.009, (e.clientY - old.y) * 0.008);
      }, options);
      const release = e => {
        pointers.delete(e.pointerId);
        if (!pointers.size) el.style.cursor = 'grab';
      };
      for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(event, release, options);
      el.addEventListener('wheel', e => {
        e.preventDefault();
        const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1);
        zoom(Math.exp(clamp(-delta * 0.0016, -0.5, 0.5)));
      }, { ...options, passive: false });
      el.addEventListener('dblclick', resetView, options);
      el.addEventListener('keydown', e => {
        switch (e.key) {
          case 'ArrowLeft': rotate(-0.2, 0); break;
          case 'ArrowRight': rotate(0.2, 0); break;
          case 'ArrowUp': rotate(0, 0.12); break;
          case 'ArrowDown': rotate(0, -0.12); break;
          case '+': case '=': zoom(1.15); break;
          case '-': zoom(1 / 1.15); break;
          case 'Home': case '0': resetView(); break;
          default: return;
        }
        e.preventDefault();
      }, options);
    }

    function setCanvas(next) {
      pointers.clear();
      if (canvas) canvas.replaceWith(next);
      else container.appendChild(next);
      canvas = next;
      bindInput(next);
    }
    function fallback() {
      if (disposed || !scene) return;
      const previous = scene;
      scene = null;
      setCanvas(document.createElement('canvas'));
      previous.dispose();
      show(parts);
    }
    async function enableThree() {
      if (loading || !window.GeometryRenderer || !window.WebGL2RenderingContext) return;
      loading = true;
      let gl;
      try {
        const next = document.createElement('canvas');
        gl = next.getContext('webgl2', { alpha: true, antialias: true });
        if (!gl) return;
        const T = window.THREE?.WebGLRenderer ? window.THREE : await window.loadThreeJS?.();
        if (disposed || !T?.WebGLRenderer) return;
        scene = createScene(next, gl, T);
        gl = null; // 后续由 renderer.dispose / forceContextLoss 释放
        next.addEventListener('webglcontextlost', fallback, options);
        setCanvas(next);
        show(parts);
      } catch (error) {
        console.warn('[GeometryStudio] 预览已切换到 Canvas 2D', error);
        fallback();
      } finally {
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
    function show(components) {
      if (disposed) return;
      parts = Array.isArray(components) ? components : [];
      if (scene) {
        model = null;
        size = scene.load(parts);
      } else {
        model = software.build(parts);
        size = model?.size;
        if (size) enableThree();
      }
      invalidate();
    }
    function paint() {
      frame = 0;
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h || disposed) return;
      let moving = false;
      for (const key of ['yaw', 'pitch', 'zoom']) {
        const diff = target[key] - current[key];
        if (reducedMotion?.matches || Math.abs(diff) < 0.001) current[key] = target[key];
        else {
          current[key] += diff * 0.36;
          moving = true;
        }
      }
      // 软件绘制时拖动用低分辨率，松手后补一帧抗锯齿静帧。
      const ratio = scene ? Math.min(window.devicePixelRatio || 1, 2)
        : Math.min(moving ? 1 : 2, (moving ? 760 : 1440) / Math.max(w, h));
      const width = Math.max(1, Math.round(w * ratio)), height = Math.max(1, Math.round(h * ratio));
      const view = size && cameraView(size, w / h, current);
      if (scene) {
        try { scene.draw(width, height, view); }
        catch (error) {
          console.warn('[GeometryStudio] WebGL 预览不可用', error);
          fallback();
        }
      } else {
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        software.render(canvas, model, view);
      }
      if (moving) invalidate();
    }
    setCanvas(document.createElement('canvas'));
    const observer = window.ResizeObserver && new ResizeObserver(invalidate);
    observer?.observe(container);
    window.addEventListener('resize', invalidate, options);
    return {
      show, resetView,
      dispose() {
        if (disposed) return;
        disposed = true;
        abort.abort();
        if (frame) cancelAnimationFrame(frame);
        observer?.disconnect();
        pointers.clear();
        scene?.dispose();
        canvas.remove();
        scene = model = canvas = null;
        parts = [];
      }
    };
  }

  window.GeometryStudioPreview = { mount, thumbnail };
})();
