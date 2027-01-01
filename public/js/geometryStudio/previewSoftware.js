/**
 * 只用 Canvas 2D 的缩略图和离线预览。三角形深度测试避免门窗、屋檐按对象排序时穿插。
 * 不创建 WebGL context，也不需要先加载 Three.js。
 */
(function () {
  'use strict';
  const { cos, sin, PI, min, max } = Math;

  // 与主世界一致，先局部缩放，再应用 THREE.Euler 的 XYZ 旋转和平移。
  function transform(part) {
    const s = part.scale || {}, r = part.rotation || {}, p = part.position || {};
    const cx = cos(r.x || 0), sx = sin(r.x || 0);
    const cy = cos(r.y || 0), sy = sin(r.y || 0);
    const cz = cos(r.z || 0), sz = sin(r.z || 0);
    return (x, y, z) => {
      x *= s.x || 1;
      y *= s.y || 1;
      z *= s.z || 1;
      const a = x * cz - y * sz, b = x * sz + y * cz;
      const c = z * cy - a * sy;
      return [(p.x || 0) + a * cy + z * sy, (p.y || 0) + b * cx - c * sx, (p.z || 0) + b * sx + c * cx];
    };
  }

  function rgb(color) {
    return typeof color === 'string' ? parseInt(color.replace(/^#/, ''), 16) : color;
  }

  function build(components) {
    const vertices = [], faces = [];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const part of components) {
      const apply = transform(part);
      const vertex = (x, y, z) => {
        const v = apply(x, y, z);
        for (let i = 0; i < 3; i++) {
          lo[i] = min(lo[i], v[i]);
          hi[i] = max(hi[i], v[i]);
        }
        return vertices.push(v) - 1;
      };
      const color = rgb(part.color ?? 0xcccccc);
      const glow = rgb(part.emissive || 0), intensity = part.emissiveIntensity ?? 1;
      const face = (i, j, k) => {
        const a = vertices[i], b = vertices[j], c = vertices[k];
        const u = b[0] - a[0], v = b[1] - a[1], w = b[2] - a[2];
        const x = c[0] - a[0], y = c[1] - a[1], z = c[2] - a[2];
        const nx = v * z - w * y, ny = w * x - u * z, nz = u * y - v * x;
        const length = Math.hypot(nx, ny, nz);
        if (!length) return;
        const sun = max(0, (-0.47 * nx + 0.78 * ny + 0.41 * nz) / length);
        const ambient = 0.77 + 0.10 * ny / length;
        const channel = (shift, light) => min(255, ((color >>> shift) & 255) * light
          + ((glow >>> shift) & 255) * intensity * 0.5);
        faces.push([i, j, k, channel(16, ambient + sun * 0.37),
          channel(8, ambient + sun * 0.32), channel(0, ambient + 0.06 + sun * 0.20)]);
      };
      // 将相邻截面连成一圈四边形，球体和圆锥尖端的零面积三角形由 face 排除。
      const ring = (n, at) => Array.from({ length: n }, (_, i) => at(2 * PI * i / n));
      const join = (a, b) => {
        for (let i = 0; i < a.length; i++) {
          const j = (i + 1) % a.length;
          face(a[i], a[j], b[j]);
          face(a[i], b[j], b[i]);
        }
      };
      const radius = part.radius || 1;
      const h = (part.height || (part.type === 'cone' ? 2 : 1)) / 2;
      if (part.type === 'box') {
        const w = (part.width || 1) / 2, d = (part.depth || 1) / 2;
        const side = y => [vertex(-w, y, d), vertex(w, y, d), vertex(w, y, -d), vertex(-w, y, -d)];
        const a = side(-h), b = side(h);
        join(a, b);
        face(a[0], a[2], a[1]); face(a[0], a[3], a[2]);
        face(b[0], b[1], b[2]); face(b[0], b[2], b[3]);
      } else if (part.type === 'cone' || part.type === 'cylinder') {
        const n = min(40, max(3, part.radialSegments || (part.type === 'cone' ? 8 : 16)));
        const side = (r, y) => ring(n, t => vertex(r * sin(t), y, r * cos(t)));
        const a = side(part.radiusBottom ?? radius, -h);
        const b = side(part.radiusTop ?? (part.type === 'cone' ? 0 : radius), h);
        join(a, b);
        for (let i = 2; i < n; i++) {
          face(a[0], a[i], a[i - 1]);
          face(b[0], b[i - 1], b[i]);
        }
      } else if (part.type === 'sphere' || part.type === 'torus') {
        const torus = part.type === 'torus', tube = part.tube || 0.4;
        const n = torus ? 24 : min(24, max(3, part.widthSegments || 12));
        const rows = torus ? 10 : min(16, max(2, part.heightSegments || 8));
        let previous;
        for (let i = 0; i <= rows; i++) {
          const t = torus ? i * 2 * PI / rows : (i / rows - 0.5) * PI;
          const r = torus ? radius + tube * cos(t) : radius * cos(t);
          const next = ring(n, u => torus
            ? vertex(r * cos(u), r * sin(u), tube * sin(t))
            : vertex(r * sin(u), radius * sin(t), r * cos(u)));
          if (previous) join(previous, next);
          previous = next;
        }
      }
    }
    if (!vertices.length) return null;
    const center = hi.map((e, i) => (e + lo[i]) / 2);
    for (const v of vertices) for (let i = 0; i < 3; i++) v[i] -= center[i];
    return { vertices, faces, size: hi.map((e, i) => e - lo[i]), projected: vertices.map(() => [0, 0, 0]) };
  }

  function rasterize(frame, a, b, c, face) {
    const { width, height, pixels, depth } = frame;
    const dx = b[0] - a[0], dy = b[1] - a[1], ex = c[0] - a[0], ey = c[1] - a[1];
    const det = dx * ey - dy * ex;
    if (det >= -1e-6) return;
    const x0 = max(0, Math.floor(min(a[0], b[0], c[0]))), x1 = min(width - 1, max(a[0], b[0], c[0]));
    const y0 = max(0, Math.floor(min(a[1], b[1], c[1]))), y1 = min(height - 1, max(a[1], b[1], c[1]));
    const dz = b[2] - a[2], ez = c[2] - a[2];
    for (let y = y0; y <= y1; y++) {
      let u = ((x0 - a[0]) * ey - (y - a[1]) * ex) / det;
      let v = ((y - a[1]) * dx - (x0 - a[0]) * dy) / det;
      for (let x = x0, i = y * width + x; x <= x1; x++, i++, u += ey / det, v -= dy / det) {
        if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) continue;
        const z = a[2] + dz * u + ez * v;
        if (z <= depth[i]) continue;
        depth[i] = z;
        const p = i * 4;
        pixels[p] = face[3]; pixels[p + 1] = face[4]; pixels[p + 2] = face[5]; pixels[p + 3] = 255;
      }
    }
  }

  function render(canvas, model, view) {
    const { width, height } = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx || !width || !height) return;
    ctx.clearRect(0, 0, width, height);
    if (!model) return;
    // 复用拖动时的缓冲。缩略图只按需画一次，不保存到 DOM 上。
    let frame = model.frame;
    if (!frame || frame.width !== width || frame.height !== height) {
      const layer = document.createElement('canvas');
      layer.width = width; layer.height = height;
      const target = layer.getContext('2d'), image = target.createImageData(width, height);
      frame = model.frame = { width, height, layer, target, image, pixels: image.data, depth: new Float32Array(width * height) };
    }
    frame.depth.fill(-Infinity);
    frame.pixels.fill(0);
    const { yaw, pitch, span } = view;
    const cy = cos(yaw), sy = sin(yaw), cp = cos(pitch), sp = sin(pitch);
    const scale = height / span, cx = width / 2, cy0 = height * 0.48;
    const { vertices, projected, faces, size } = model;
    for (let i = 0; i < vertices.length; i++) {
      const [x, y, z] = vertices[i], p = projected[i], d = x * sy + z * cy;
      p[0] = cx + (x * cy - z * sy) * scale;
      p[1] = cy0 + (d * sp - y * cp) * scale;
      p[2] = d * cp + y * sp;
    }
    for (const f of faces) rasterize(frame, projected[f[0]], projected[f[1]], projected[f[2]], f);
    frame.target.putImageData(frame.image, 0, 0);
    const base = (size[0] * Math.abs(cy) + size[2] * Math.abs(sy)) * scale;
    ctx.save();
    ctx.translate(cx + base * 0.05, cy0 + size[1] * cp * scale / 2);
    ctx.scale(base * 0.72, max(1, base * sp * 0.5));
    const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    shadow.addColorStop(0, 'rgba(32,56,83,.39)');
    shadow.addColorStop(1, 'rgba(32,56,83,0)');
    ctx.fillStyle = shadow; ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
    ctx.drawImage(frame.layer, 0, 0);
  }

  window.GeometryStudioSoftware = { build, render };
})();
