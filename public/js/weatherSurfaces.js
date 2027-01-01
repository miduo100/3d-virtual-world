/**
 * 济宁米多信息科技有限公司 版权所有
 * 在原材质内混合积雪、湿润和雨滴涟漪。地面和建筑共享参数及一张小纹理。
 */
(() => {
  'use strict';
  const scenes = new WeakMap();

  // 周期噪声、落点距离、随机相位、雪粒细节。128² RGBA，含 mipmap 约 85 KiB。
  // 纹理不依赖场景尺寸，不加载外部文件，不在动画循环中重绘。
  function makePattern() {
    const side = 128, pixels = new Uint8Array(side * side * 4);
    let seed = 814;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const cells = Float32Array.from({ length: 64 * 64 }, random);
    const smooth = x => x * x * (3 - 2 * x);
    function noise(x, z, n) {
      const u = x * n / side, v = z * n / side;
      const ix = Math.floor(u), iz = Math.floor(v);
      const a = smooth(u - ix), b = smooth(v - iz);
      const i = ix + iz * n, j = (ix + 1) % n + iz * n;
      return (cells[i] * (1 - a) + cells[j] * a) * (1 - b) +
             (cells[(i + n) % (n * n)] * (1 - a) + cells[(j + n) % (n * n)] * a) * b;
    }
    for (let z = 0; z < side; z++) {
      for (let x = 0; x < side; x++) {
        const k = (z * side + x) * 4;
        const id = (z >> 4) * 8 + (x >> 4);
        const dx = (x & 15) - 5 - 5 * cells[id + 64];
        const dz = (z & 15) - 5 - 5 * cells[id + 128];
        pixels[k] = 255 * (0.53 * noise(x, z, 4) + 0.28 * noise(x, z, 8) +
          0.13 * noise(x, z, 16) + 0.06 * noise(x, z, 32));
        pixels[k+1] = Math.min(255, 42 * Math.sqrt(dx * dx + dz * dz));
        pixels[k+2] = 255 * cells[id];
        pixels[k+3] = 255 * random();
      }
    }
    const map = new THREE.DataTexture(pixels, side, side);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.needsUpdate = true;
    return map;
  }

  // project_vertex 已经处理合批和实例矩阵。用相机相对位置求导，
  // 不依赖材质是否有法线，也不会因大坐标下浮点精度而出现整片条纹。
  const vertex = `
    #include <project_vertex>
    vWxRelative = mvPosition.xyz * mat3(viewMatrix);
  `;
  const fragment = `
    if (uWxSurface.x + uWxSurface.y > 0.0) {
      highp vec3 face = cross(dFdx(vWxRelative), dFdy(vWxRelative));
      highp float up = face.y * inversesqrt(max(dot(face, face), 1e-24));
      highp vec2 uvWx = (vWxRelative.xz + cameraPosition.xz) / 8.0;
      vec4 patternWx = texture2D(uWxPattern, uvWx);
      // 同一纹理以不同方向和尺度复用，避免远景出现整排相同的斑块。
      float broadWx = texture2D(uWxPattern, mat2(0.21,0.17,-0.17,0.21) * uvWx).r;
      float patchWx = 0.54 * patternWx.r + 0.46 * broadWx + (patternWx.a - 0.5) * 0.13;
      float exposureWx = smoothstep(0.24, 0.88, up + (patchWx - 0.5) * 0.42);
      if (uWxSurface.x > 0.0) {
        float frost = uWxSurface.x * exposureWx;
        float cover = smoothstep(0.0, 0.46, frost * 1.05 + (patchWx - 0.58) * 0.93);
        vec3 powder = mix(vec3(0.42,0.56,0.72), vec3(0.88,0.94,1.0), patchWx);
        powder *= (0.57 + 0.43 * up) * uWxSurface.w;
        // 保留底色差别、屋瓦与贴图明暗，垂直墙面不着雪。
        outgoingLight = mix(outgoingLight, powder + min(outgoingLight, vec3(1.0)) * 0.14,
                            min(0.91, cover * frost * 1.55));
      }
      if (uWxSurface.y > 0.0) {
        float wet = uWxSurface.y * exposureWx;
        float puddle = smoothstep(0.48, 0.74, patchWx + wet * 0.05) * smoothstep(0.89, 0.995, up);
        highp float meters = max(0.01, length(vWxRelative));
        float grazing = 1.0 - clamp(-vWxRelative.y / meters, 0.0, 1.0);
        float glint = (0.025 + 0.18 * grazing * grazing) * (0.14 + puddle * 0.86);
        // 靠近相机才显示雨点环，远处保留稳定的湿地反光，低帧关闭细节。
        if (uWxSurface.z >= 0.0 && meters < 17.0 && up > 0.97) {
          float age = fract(uWxSurface.z + patternWx.b) * 1.83;
          float rim = 1.0 - smoothstep(0.012, 0.105, abs(patternWx.g - age * 0.53));
          glint += (0.12 + 0.24 * puddle) * rim * max(0.0, 1.0 - age) * (1.0 - smoothstep(7.0, 17.0, meters));
        }
        outgoingLight *= 1.0 - wet * (0.32 + 0.28 * puddle);
        outgoingLight += vec3(0.45, 0.67, 0.89) * (glint * wet * uWxSurface.w);
      }
    }
    #include <opaque_fragment>
  `;

  class WeatherSurfaces {
    constructor(scene) {
      this.scene = scene;
      this.attached = new WeakSet();
      this.state = { value: new THREE.Vector4(0, 0, -1, 1) };
      this.pattern = { value: makePattern() };
      this.snow = this.wet = this.phase = 0;
      scenes.set(scene, this);
      // 地形、静态几何合批和散装 LOD 不走模型的常规预热队列。
      this.batchAdded = e => this.bindMesh(e.child);
      this.bindNode = mesh => this.bindMesh(mesh);
      this.added = ({ child }) => {
        const d = child.userData;
        if (d.__worldGround || d.__terrainTile) this.bindMesh(child);
        else if (d.__batchRoot) {
          child.addEventListener('childadded', this.batchAdded);
          child.children.forEach(this.bindNode);
        } else if (child.name.startsWith('LodStandalone:')) {
          child.traverse(this.bindNode);
        }
      };
      scene.addEventListener('childadded', this.added);
    }

    static forScene(scene) { return scenes.get(scene); }

    bindMesh(mesh) {
      if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.userData.mediaType || mesh.userData.noWeather) return;
      const materials = mesh.material;
      if (Array.isArray(materials)) {
        for (const m of materials) this.bindMaterial(m);
      } else this.bindMaterial(materials);
    }

    bindMaterial(m) {
      if (!m || this.attached.has(m) || m.transparent || m.opacity < 1 || m.wireframe ||
          m.transmission > 0 || !m.depthWrite || m.map?.isVideoTexture ||
          !(m.isMeshBasicMaterial || m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial) ||
          m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return;
      this.attached.add(m);
      const state = this.state, pattern = this.pattern;
      m.onBeforeCompile = shader => {
        shader.uniforms.uWxSurface = state;
        shader.uniforms.uWxPattern = pattern;
        const varying = 'varying highp vec3 vWxRelative;\n';
        shader.vertexShader = varying + shader.vertexShader.replace('#include <project_vertex>', vertex);
        shader.fragmentShader = varying + 'uniform vec4 uWxSurface;\nuniform sampler2D uWxPattern;\n' +
          shader.fragmentShader.replace('#include <opaque_fragment>', fragment);
      };
      m.customProgramCacheKey = () => 'world-weather-1';
      m.needsUpdate = true;
    }

    set(type, intensity, sky) {
      this.snow = type === 'snow' ? 0.37 + intensity * 0.61 : 0;
      this.wet = type === 'rain' ? 0.38 + intensity * 0.62 : type === 'storm' ? 0.8 + intensity * 0.2 : 0;
      if (sky !== undefined) this.preset = sky?.preset;
      this.state.value.w = this.preset === 'night' || this.preset === 'starry' ? 0.38 : this.preset === 'dusk' ? 0.68 : 1;
    }

    update(dt, reduced) {
      const v = this.state.value;
      if (!(this.snow || this.wet || v.x || v.y)) return;
      // 开始时渐积，切换后缓慢消退，切晴最终回到原材质本色。
      v.x = THREE.MathUtils.damp(v.x, this.snow, this.snow ? 0.82 : 1.1, dt);
      v.y = THREE.MathUtils.damp(v.y, this.wet, this.wet ? 1.7 : 1.2, dt);
      if (!this.snow && v.x < 0.004) v.x = 0;
      if (!this.wet && v.y < 0.004) v.y = 0;
      this.phase = (this.phase + dt * 1.02) % 1;
      v.z = this.wet && !reduced ? this.phase : -1;
    }

    dispose() {
      this.state.value.set(0, 0, -1, 1);
      this.scene.removeEventListener('childadded', this.added);
      for (const child of this.scene.children) child.removeEventListener('childadded', this.batchAdded);
      scenes.delete(this.scene);
      this.pattern.value.dispose();
    }
  }
  window.WeatherSurfaces = WeatherSurfaces;
})();
