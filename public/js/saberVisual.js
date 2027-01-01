/**
 * 内置光剑。武器库、角色装配和主世界共用同一个局部坐标系。
 * 右手挂点在原点，握柄沿 +Z，出刃口在 -0.1，剑刃沿 -Z，宽面朝 ±X。
 */
(() => {
  'use strict';

  const lengthOf = cfg => Math.min(2, Math.max(0.3, Number(cfg.blade_length) || 0.8));
  const intensity = n => Math.max(0, Math.min(3, Number(n) || 0));
  const inverseScale = value => Math.abs(value) > 1e-6 ? 1 / Math.abs(value) : 1;

  // 骨骼可能沿用导出时的厘米单位。只抵消父级缩放，保留挂点的位姿。
  function fitSocket(group, socket) {
    if (!group || !socket || group === socket) return;
    const scale = socket.getWorldScale(group.scale);
    scale.set(inverseScale(scale.x), inverseScale(scale.y), inverseScale(scale.z));
  }

  // 供粒子和拖尾采样。调用者复用 out，帧循环内不创建临时向量。
  function pointAt(cfg, t, out) {
    const length = lengthOf(cfg);
    let y = 0;
    if (cfg.saber_style === 'yexian') y = length * t * (0.15 * t * t - 0.082);
    if (cfg.saber_style === 'chiyan') y = 0.035 * Math.max(0, (t - 0.88) / 0.12);
    return out.set(0, y, -0.1 - length * t);
  }

  // 把所有同材质的截面连接为一个网格，整把剑只需三次绘制。
  class Batch {
    constructor() {
      this.position = [];
      this.color = [];
      this.uv = [];
      this.index = [];
    }

    // 从当前顶点起，连接 rows 个截面，每个截面 cols 个顶点。
    grid(rows, cols, closed = false) {
      const start = this.position.length / 3;
      for (let i = 0; i < rows - 1; i++) {
        const row = start + i * cols;
        for (let j = 0; j < (closed ? cols : cols - 1); j++) {
          const a = row + j, b = row + (j + 1) % cols;
          this.index.push(a, b, a + cols, b, b + cols, a + cols);
        }
      }
    }

    geometry(T) {
      const g = new T.BufferGeometry();
      g.setIndex(this.index);
      g.setAttribute('position', new T.Float32BufferAttribute(this.position, 3));
      g.setAttribute('color', new T.Float32BufferAttribute(this.color, this.color.length * 3 / this.position.length));
      if (this.uv.length) g.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2));
      return g;
    }
  }

  function buildHilt(T, cfg, metal, energy) {
    const fire = cfg.saber_style === 'chiyan', moon = cfg.saber_style === 'yexian';
    const grip = new T.Color(cfg.hilt_color ?? 0x222222);
    const finish = cfg.hilt_finish || (fire ? 'bronze' : moon ? 'titanium' : 'silver');
    const bronze = finish === 'bronze', titanium = finish === 'titanium';
    const steel = new T.Color(bronze ? 0xb3804f : titanium ? 0x9188a2 : 0xb7cddd);
    const edge = new T.Color(bronze ? 0xffc379 : titanium ? 0xe6d7ff : 0xeaffff);
    const dark = new T.Color(bronze ? 0x342629 : titanium ? 0x272339 : 0x263544);
    const trim = new T.Color(bronze ? 0xce632e : titanium ? 0x544965 : 0x7898b0);
    const shadow = new T.Color(0x121620);
    const sides = 16;

    // 金属件用毫米标注，每个截面依次为轴向位置、半径、材质色、斜纹偏移。
    // 握柄和发射器一体车削。发光环的顶点与柄体共用相同截面。
    function lathe(profile, luminous = false) {
      const batch = luminous ? energy : metal;
      batch.grid(profile.length, sides, true);
      for (const [d, r, color, slope = 0] of profile) {
        for (let i = 0; i < sides; i++) {
          const angle = 2 * Math.PI * i / sides;
          const x = Math.cos(angle), y = Math.sin(angle);
          const offset = slope * (fire ? Math.abs(y) : y);
          batch.position.push(x * r / 1000, y * r / 1000, -(d + offset) / 1000);
          if (luminous) {
            batch.color.push(color, 0.15, 0);
            batch.uv.push(0, 0.5);
          } else {
            // 保留一条抛光高光带，弱光场景下也能看清各级台阶。
            const k = 0.74 + 0.25 * y + 0.9 * Math.pow(Math.abs(Math.cos(2 * angle - 0.76)), 10);
            batch.color.push(color.r * k, color.g * k, color.b * k);
          }
        }
      }
    }

    const profile = [
      [-200, 0, dark], [-200, 24, dark], [-195, 29, edge], [-191, 30, steel],
      [-183, 30, trim], [-181, 29, edge], [-180, 26, dark], [-173, 26, dark],
      [-169, 24, steel], [-164, 24, edge], [-160, 21, dark]
    ];
    for (let i = 0; i < 7; i++) {
      const d = -154 + i * 20, tilt = fire ? -8 : moon ? 5 : -5;
      profile.push([d, 21, shadow, tilt], [d + 2, 22.5, grip, tilt],
        [d + 4, 23, grip.clone().multiplyScalar(1.5), tilt], [d + 17, 23, grip, tilt]);
    }
    profile.push(
      [-11, 22, shadow], [-8, 25, edge], [1, 25, steel], [3, 24, shadow],
      [9, 24, shadow], [11, 27, trim], [16, 27, steel], [21, 32, dark],
      [32, 35, trim], [35, 35, edge], [39, 33, dark], [43, 27, shadow],
      [70, 27, shadow], [74, 34, trim], [80, 36, steel], [82, 36, edge],
      [85, 33, dark], [93, 33, dark], [98, 31, steel], [100, 29, edge],
      [100, 0, shadow]
    );
    lathe(profile);
    for (const [start, end, r] of [[-179, -174, 26.5], [4, 8, 24.5], [86, 92, 33.5]]) {
      lathe([[start, r, 0.55], [(start + end) / 2, r, 1.7], [end, r, 0.55]], true);
    }
    for (let d = 45; d < 70; d += 9) lathe([[d, 27.5, 0.5], [d + 6, 27.5, 1.25]], true);

    // 两侧的护手沿轮廓放样。每一站给出外脊、内缘和厚度，形成双面倒角。
    function wing(sign, sections, panel) {
      const cross = [
        [0, 0, dark], [0.12, 0.75, trim], [0.24, 1, edge], [0.28, 1, panel],
        [0.72, 0.91, panel], [0.78, 0.87, dark], [1, 0, shadow]
      ];
      for (const side of [-1, 1]) {
        metal.grid(sections.length, cross.length);
        for (const [d1, y1, d2, y2, half] of sections) {
          for (const [u, width, color] of cross) {
            metal.position.push(side * half * width / 1000, sign * (y1 + (y2 - y1) * u) / 1000,
              -(d1 + (d2 - d1) * u) / 1000);
            metal.color.push(color.r, color.g, color.b);
          }
        }
      }
    }
    for (const sign of [-1, 1]) {
      if (moon) {
        const crescent = [];
        for (let i = 0; i <= 12; i++) {
          const a = i / 12 * Math.PI / 2;
          crescent.push([156 - 133 * Math.cos(a), 96 * Math.sin(a),
            156 - 74 * Math.cos(a), 96 * Math.sin(a), 38 * Math.cos(a)]);
        }
        wing(sign, crescent, steel);
        wing(sign, [[65, 30, 65, 18, 13], [101, 47, 96, 17, 18],
          [126, 33, 129, 20, 10], [161, 23, 161, 23, 0]], dark);
      } else if (fire) {
        wing(sign, [[-30, 48, -30, 48, 0], [15, 61, 9, 24, 21],
          [75, 79, 70, 34, 13], [109, 68, 108, 31, 2]], trim);
        wing(sign, [[2, 24, 2, 19, 13], [64, 72, 44, 21, 24], [105, 80, 89, 26, 28],
          [136, 67, 121, 31, 21], [211, 41, 199, 36, 6], [212, 39, 212, 39, 0]],
          sign === 1 ? dark : trim);
      } else {
        wing(sign, [[38, 31, 42, 21, 10], [80, 51, 72, 17, 22],
          [110, 60, 96, 20, 23], [137, 55, 129, 31, 15],
          [170, 48, 151, 35, 10], [223, 37, 223, 37, 0]], steel);
      }
    }
  }

  function buildBlade(T, cfg, energy, halo) {
    const fire = cfg.saber_style === 'chiyan', moon = cfg.saber_style === 'yexian';
    const radius = fire ? 0.035 : moon ? 0.020 : 0.026;
    const tip = fire ? 0.88 : moon ? 0.78 : 0.86;
    const core = fire ? -0.36 : moon ? -0.56 : 0;
    // 横截面从下刃至上刃。每点依次为高度、厚度、彩色与白色的线性权重。
    const facet = [
      [-1, 0, 1.6, 0.56], [-0.93, 0.36, 1.1, 0.11], [-0.85, 0.48, 0.42, 0],
      [core - 0.22, 0.93, 0.69, 0.03], [core - 0.13, 1, 1.15, 0.16],
      [core - 0.10, 1, 1.1, 1.15], [core + 0.10, 1, 1.1, 1.15],
      [core + 0.14, 0.96, 1.1, 0.16], [core + 0.27, 0.87, 0.68, 0.04],
      [0.77, 0.55, 0.18, 0.01], [0.92, 0.31, 0.52, 0], [1, 0, 1.45, 0.42]
    ];
    const p = new T.Vector3();
    // 直刃只在转折处细分，弧刃在剑尖附近增加采样，避免放大时出现折线。
    const steps = moon
      ? [0, 0.02, 0.06, 0.16, 0.26, 0.36, 0.44, 0.52, 0.60, 0.66, 0.72, tip, 0.84, 0.9, 0.95, 1]
      : [0, 0.02, 0.06, tip, tip + (1 - tip) * 0.55, 1];
    for (const side of [-1, 1]) {
      energy.grid(steps.length, facet.length);
      for (const t of steps) {
        pointAt(cfg, t, p);
        const taper = t <= tip ? 1 : (1 - t) / (1 - tip);
        const width = radius * taper * (t === 0 ? 0.82 : 1);
        const flare = t < 0.02 ? 0.44 : t > tip ? 0.16 : 0;
        for (const [height, depth, colored, white] of facet) {
          energy.position.push(side * depth * 0.011 * taper, p.y + height * width, p.z);
          energy.color.push(colored, white + flare, 0);
          energy.uv.push(t * 2, (height + 1) / 2);
        }
      }
    }

    // 三道交叉柔光片，含尖端衰减。深度测试保留在场景遮挡之后。
    const fade = [[-1, 0], [-0.54, 0.10], [-0.24, 0.38], [0, 0.74], [0.24, 0.38], [0.54, 0.10], [1, 0]];
    const length = lengthOf(cfg);
    const bands = [-0.055 / length, ...steps, 1 + 0.045 / length];
    for (let i = 0; i < 3; i++) {
      const angle = i * Math.PI / 3;
      halo.grid(bands.length, fade.length);
      for (const t of bands) {
        pointAt(cfg, Math.min(1, Math.max(0, t)), p);
        const spread = radius * (4.4 - 2.6 * Math.max(0, (Math.min(t, 1) - tip) / (1 - tip)));
        const alpha = t < 0 || t > 1 ? 0 : t < 0.06 ? 1.3 : t === 1 ? 0.48 : 1;
        for (const [offset, strength] of fade) {
          halo.position.push(Math.sin(angle) * offset * spread, p.y + Math.cos(angle) * offset * spread,
            -0.1 - t * length);
          halo.color.push(1, 1, 1, alpha * strength);
        }
      }
    }
  }

  // 所有实例共享纹理像素。每柄剑拥有独立的 UV 偏移和释放周期。
  let flowPixels;
  function flowTexture(T) {
    const w = 128, h = 32;
    if (!flowPixels) {
      flowPixels = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const t = Math.PI * 2 * x / w, v = y / h;
        const wave = Math.sin(3 * t + 19 * v + Math.cos(6 * t - 10 * v));
        const wisp = Math.sin(t + 24 * v + wave * 0.8) ** 12;
        const luma = 190 + 26 * wave + 39 * wisp;
        const idx = 4 * (x + y * w);
        flowPixels[idx] = flowPixels[idx + 1] = flowPixels[idx + 2] = luma;
        flowPixels[idx + 3] = 255;
      }
    }
    const map = new T.DataTexture(flowPixels, w, h);
    map.wrapS = T.RepeatWrapping;
    map.minFilter = map.magFilter = T.LinearFilter;
    map.needsUpdate = true;
    return map;
  }

  function create(T, config = {}) {
    const group = new T.Group();
    group.name = 'SaberVisual';
    const metal = new Batch(), energy = new Batch(), halo = new Batch();
    buildHilt(T, config, metal, energy);
    buildBlade(T, config, energy, halo);
    const hilt = new T.Mesh(metal.geometry(T), new T.MeshPhongMaterial({
      vertexColors: true, side: T.DoubleSide,
      specular: config.hilt_finish === 'bronze' ? 0x99674a : 0x8c949e,
      shininess: config.hilt_finish === 'titanium' ? 23 : 52
    }));
    hilt.geometry.computeVertexNormals();
    hilt.castShadow = true;
    hilt.name = 'SaberHilt';

    const flow = flowTexture(T);
    const blade = new T.Mesh(energy.geometry(T), new T.MeshBasicMaterial({
      vertexColors: true, side: T.DoubleSide, toneMapped: false, map: flow
    }));
    blade.name = 'SaberBlade';
    const glow = new T.Mesh(halo.geometry(T), new T.MeshBasicMaterial({
      vertexColors: true, side: T.DoubleSide, toneMapped: false, blending: T.AdditiveBlending,
      transparent: true, depthWrite: false, forceSinglePass: true
    }));
    glow.name = 'SaberHalo';
    group.add(hilt, blade, glow);

    const colors = blade.geometry.getAttribute('color');
    const weights = colors.array.slice();
    function setColor(value) {
      const c = glow.material.color.set(value);
      for (let i = 0; i < colors.count; i++) {
        const tint = weights[i * 3], white = weights[i * 3 + 1];
        colors.setXYZ(i, c.r * tint + white, c.g * tint + white, c.b * tint + white);
      }
      colors.needsUpdate = true;
    }

    const baseGlow = intensity(config.glow_intensity ?? 0.8);
    function update(seconds, glowIntensity = baseGlow) {
      const power = intensity(glowIntensity);
      flow.offset.x = -seconds * 0.32 % 1;
      blade.material.color.setScalar(0.35 + 0.83 * Math.sqrt(power));
      glow.visible = power > 0;
      glow.material.opacity = Math.min(0.76, power * 0.28);
    }
    setColor(config.blade_color ?? 0x00ffff);
    update(0);

    let disposed = false;
    function dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      flow.dispose();
      for (const mesh of [hilt, blade, glow]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
    return { group, blade, glow, update, setColor, dispose };
  }

  window.SaberVisual = { create, pointAt, fitSocket };
})();
