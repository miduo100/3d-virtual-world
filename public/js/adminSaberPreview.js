// The editor and its static catalog cards share lighting, framing and weapon geometry.
window.AdminSaberPreview = (() => {
  'use strict';

  let view;
  const tr = (zh, en) => window.i18n?.currentLocale === 'en-US' ? en : zh;
  const skillLooks = {
    spark: [0xffffaa, 1.5], fire: [0xff3300, 2.5], ice: [0x88ccff, 2],
    lightning: [0xffee44, 3], dark: [0x9900cc, 2], holy: [0xfffacc, 2.5],
    poison: [0x33ff66, 1.8]
  };

  function setup(s, T) {
    s.T = T;
    const camera = s.camera = new T.OrthographicCamera(-1, 1, 1, -1, .01, 12);
    camera.position.z = 4;
    const scene = s.scene = new T.Scene();
    const stage = s.stage = new T.Group();
    const weapon = s.weapon = new T.Group();
    // View the blade's broad face from local +X, with its tip pointing right.
    weapon.rotation.y = -Math.PI / 2;
    stage.add(weapon);
    scene.add(stage);
    const key = new T.DirectionalLight(0xfff5ea, 2.55);
    const rim = new T.DirectionalLight(0xb6deff, 3.2);
    key.position.set(-.45, 1.65, 1.3);
    rim.position.set(1, -1.25, -.65);
    s.fill = new T.HemisphereLight(0xe5efff, 0x8facc8, 1.55);
    scene.add(s.fill, key, rim);
    s.bounce = new T.PointLight(0xffffff, 0, 3);
    weapon.add(s.bounce);
    s.renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
    s.renderer.setPixelRatio(s.host ? Math.min(window.devicePixelRatio || 1, 2) : 1);
  }

  function unmount(s) {
    s.effects?.dispose();
    s.visual?.group.removeFromParent();
    s.visual?.dispose();
    s.effects = s.visual = s.skill = null;
  }

  function dispose(s) {
    s.resize?.disconnect();
    s.controls?.dispose();
    s.renderer?.setAnimationLoop(null);
    unmount(s);
    s.renderer?.dispose();
    s.renderer?.forceContextLoss();
    s.host?.replaceChildren();
  }

  // Fit both endpoints inside the viewport, including the rise of the curved blade.
  // Only the editor has controls overlaid at the top and bottom.
  function frame(s) {
    if (!s.visual || !s.width || !s.height) return;
    const tip = SaberVisual.pointAt(s.config, 1, new s.T.Vector3());
    const span = .2 - tip.z;
    const safeY = s.host ? Math.max(34, s.height * .105) : s.height * .18;
    const w = s.width * .86;
    const available = s.height - 2 * safeY;
    // Allow room for the pommel, particularly with the shortest blade setting.
    const h = Math.max(1, available - .066 * Math.hypot(w, available) / span);
    s.weapon.position.set((.2 + tip.z) / 2, -tip.y / 2, 0);
    s.angle = Math.atan2(h, w) - Math.atan2(tip.y, span);
    const units = (Math.hypot(span, tip.y) + .015) / Math.hypot(w, h);
    s.halfWidth = s.width * units / 2;
    s.halfHeight = s.height * units / 2;
    project(s, 1);
  }

  function project(s, scale) {
    const c = s.camera;
    c.right = s.halfWidth * scale;
    c.left = -c.right;
    c.top = s.halfHeight * scale;
    c.bottom = -c.top;
    c.updateProjectionMatrix();
    s.projection = scale;
  }

  function mount(s, config) {
    const changed = key => s.config?.[key] !== config[key];
    const geometry = !s.visual || ['saber_style', 'blade_length', 'hilt_color', 'hilt_finish'].some(changed);
    if (geometry) {
      unmount(s);
      s.visual = SaberVisual.create(s.T, config);
      s.weapon.add(s.visual.group);
    } else if (s.skill || changed('blade_color')) {
      if (s.skill) applySkill(s, null);
      s.visual.setColor(config.blade_color ?? 0x00ffff);
    }
    if (!s.effects || ['blade_color', 'particle_type', 'trail_enabled'].some(changed)) {
      s.effects?.dispose();
      s.effects = SaberFX.create(s.T, s.weapon, config);
    }
    s.config = config;
    s.bounce.color.set(config.blade_color ?? 0x00ffff);
    s.bounce.intensity = Number(config.point_light_intensity ?? 1.5);
    s.bounce.position.z = -(.1 + (Number(config.blade_length) || .8) / 2);
    if (geometry) frame(s);
  }

  function applySkill(s, type, until) {
    const look = skillLooks[type];
    const color = look?.[0] ?? s.config.blade_color ?? 0x00ffff;
    s.skill = look ? { glow: look[1], until } : null;
    s.visual.setColor(color);
    s.bounce.color.set(color);
    s.effects.setSkill(look ? type : null, look ? color : null);
  }

  function ease(x) {
    const t = Math.min(1, Math.max(0, x));
    return t * t * (3 - 2 * t);
  }

  function draw(s, time) {
    if (!s.width || !s.height) return;
    if (s.pending) {
      mount(s, s.pending);
      s.pending = null;
    }
    if (s.skill && time >= s.skill.until) applySkill(s, null);

    // Wind up, cut and recover. Widen the framing temporarily without touching
    // the user's orbit/zoom or changing the actual blade length.
    const t = time - (s.start ?? -2);
    const recover = ease((t - .66) / .48);
    const wind = ease(t / .28) - recover;
    const cut = ease((t - .28) / .35) - recover;
    const scale = 1 + .48 * wind;
    if (s.projection !== scale) project(s, scale);
    const roll = s.angle + Math.min(.24, s.angle * .49) * wind - (s.angle * 1.86 + .16) * cut;
    s.stage.rotation.set(.16 + .42 * cut, .06 - .34 * wind + .56 * cut, roll, 'ZYX');
    s.visual.update(time, s.skill?.glow ?? Number(s.config.glow_intensity ?? .8));
    s.effects.update(time, t > .22 && t < .68, true);
    s.controls?.update();
    s.renderer.render(s.scene, s.camera);
  }

  function light(isLight) {
    if (!view) return;
    view.isLight = !!isLight;
    if (!view.renderer) return;
    view.fill.intensity = isLight ? 2.3 : 1.55;
    view.renderer.domElement.style.background = isLight
      ? 'radial-gradient(ellipse at 48% 45%, #f2f7fc, #b0c1d4 85%)'
      : 'radial-gradient(ellipse at 46% 44%, #23354a, #0e1825 65%, #080f18)';
  }

  function close() {
    if (view) dispose(view);
    view = null;
  }

  async function open(host, config) {
    close();
    const s = view = { host, pending: { ...config } };
    host.textContent = tr('正在加载光剑…', 'Loading saber…');
    try {
      const T = await _waitForTHREE();
      if (view !== s) return;
      setup(s, T);
      const canvas = s.renderer.domElement;
      canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:grab';
      host.replaceChildren(canvas);
      light(s.isLight);
      s.controls = new T.OrbitControls(s.camera, canvas);
      s.controls.enablePan = false;
      s.controls.minZoom = .55;
      s.controls.maxZoom = 4;
      s.controls.rotateSpeed = .68;
      const resize = () => {
        if (view !== s) return;
        s.width = host.clientWidth;
        s.height = host.clientHeight;
        if (!s.width || !s.height) return;
        s.renderer.setSize(s.width, s.height, false);
        frame(s);
      };
      s.resize = new ResizeObserver(resize);
      s.resize.observe(host);
      resize();
      draw(s, performance.now() / 1000);
      s.renderer.setAnimationLoop(ms => {
        if (view === s && !document.hidden) draw(s, ms / 1000);
      });
    } catch (error) {
      if (view !== s) return;
      console.warn('[saber preview]', error);
      close();
      host.textContent = tr('无法显示 3D 预览，请检查 WebGL。', '3D preview unavailable. Check WebGL support.');
    }
  }

  function update(config) {
    // Coalesce slider events, including those received while Three.js is loading.
    if (view) view.pending = { ...config };
  }
  function reset() {
    view?.controls?.reset();
    if (view) view.start = null;
  }
  function swing() {
    if (view) view.start = performance.now() / 1000;
  }
  function skill(type, durationMs) {
    if (!view?.visual) return;
    if (view.pending) draw(view, performance.now() / 1000);
    swing();
    const seconds = (Number(durationMs) || 2000) / 1000;
    applySkill(view, type === 'frost' ? 'ice' : type, view.start + seconds);
  }

  // Batch static cards on one temporary renderer. Never allocate a canvas per
  // row or leave a graphics context running behind a closed editor.
  const cache = new Map();
  const pending = new Map();
  let rendering = false;
  async function renderCards() {
    rendering = true;
    const s = { width: 960, height: 380 };
    try {
      const T = await _waitForTHREE();
      while (pending.size) {
        await new Promise(requestAnimationFrame);
        if (!pending.size) break;
        const { key, config } = pending.values().next().value;
        const targets = [];
        for (const [img, request] of pending) {
          if (request.key !== key) continue;
          pending.delete(img);
          if (img.isConnected) targets.push(img);
        }
        if (!targets.length) continue;
        if (!s.renderer) {
          setup(s, T);
          s.renderer.setSize(s.width, s.height, false);
        }
        mount(s, config);
        draw(s, .8);
        const url = s.renderer.domElement.toDataURL('image/png');
        if (cache.size >= 32) cache.delete(cache.keys().next().value);
        cache.set(key, url);
        for (const img of targets) img.src = url;
      }
    } catch (error) {
      console.warn('[saber thumbnails]', error);
      pending.clear();
    } finally {
      dispose(s);
      rendering = false;
    }
  }
  function thumbnail(img, config) {
    // A swatch remains visible while WebGL loads or when it is unavailable.
    const tint = config.blade_color;
    if (/^#[\da-f]{6}$/i.test(tint)) img.style.setProperty('--thumb-color', tint);
    const key = JSON.stringify([config.saber_style, config.blade_color, config.hilt_color, config.hilt_finish,
      config.blade_length, config.glow_intensity, config.point_light_intensity, config.particle_type]);
    if (cache.has(key)) {
      pending.delete(img);
      img.src = cache.get(key);
      return;
    }
    pending.set(img, { key, config: { ...config } });
    if (!rendering) renderCards();
  }

  return { open, update, reset, light, swing, skill, close, thumbnail };
})();
