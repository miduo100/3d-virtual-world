/**
 * 济宁米多信息科技有限公司 版权所有
 * 主世界雨雪。实例种子仅上传一次。三层循环空间都锚定在世界坐标中，
 * 相机移出一个单元，粒子从不可见的远边界回收，不会贴在屏幕上跟着走。
 */
(() => {
  'use strict';
  const CAPACITY = 6000;
  const vertex = `
    #include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec4 seed;
    uniform vec3 travel;
    uniform float uWind;
    uniform float uSnow;
    uniform float uLevel;
    uniform float pixelScale;
    varying vec2 patchUV;
    varying float strength;

    void main() {
      patchUV = uv * 2.0 - 1.0;
      // 三个区域交错排列，降低实例数时所有距离都有降水。
      float layer = mod(float(gl_InstanceID), 3.0);
      float span = layer < 0.5 ? 26.0 : (layer < 1.5 ? 88.0 : 330.0);
      vec3 box = span * vec3(1.0, 0.78, 1.0);
      float phase = seed.w;
      float speed = mix(0.74, 1.26, phase);
      vec3 motion = vec3(travel.x, -travel.y, travel.x * 0.23) * speed;
      if (uSnow > 0.5) {
        float sway = travel.z * (0.8 + seed.x) + seed.y * 37.0;
        motion.xz += vec2(sin(sway), cos(sway * 0.73 + seed.z * 8.0)) * (0.24 + 0.4 * phase);
      }
      vec3 rel = (fract(seed.xyz + (motion - cameraPosition) / box + 0.5) - 0.5) * box;
      float dist = length(rel);
      vec3 border = abs(rel / box);
      float edge = max(max(border.x, border.y), border.z);
      float nearFade = layer < 0.5 ? smoothstep(0.45, 2.2, dist)
                     : layer < 1.5 ? smoothstep(7.0, 14.0, dist) : smoothstep(24.0, 52.0, dist);
      strength = nearFade * (1.0 - smoothstep(0.40, 0.5, edge))
               * mix(0.52, 1.0, phase) * (1.0 - 0.13 * layer);
      vec3 p = mat3(viewMatrix) * rel;
      float unit = max(0.0, -p.z) * pixelScale;
      float scale = layer < 0.5 ? 1.0 : (layer < 1.5 ? 2.5 : 6.0);
      if (uSnow > 0.5) {
        float diameter = scale * mix(0.025, 0.067, phase);
        p.xy += position.xy * clamp(diameter, 2.5 * unit, 11.0 * unit);
      } else {
        // 在世界空间沿风雨方向拉伸，低头时自然缩短；宽度维持亚像素抗锯齿。
        vec3 dir = mat3(viewMatrix) * vec3(0.34 * uWind, -1.0, 0.08 * uWind);
        vec2 side = vec2(-dir.y, dir.x);
        side /= max(0.1, length(side));
        p += dir * position.y * min((0.24 + 0.26 * uLevel) * speed * sqrt(scale), 58.0 * unit);
        p.xy += side * position.x * clamp(0.014 * scale, 1.5 * unit, 2.4 * unit);
      }
      gl_Position = projectionMatrix * vec4(p, 1.0);
      #include <logdepthbuf_vertex>
    }`;
  const fragment = `
    #include <common>
    #include <logdepthbuf_pars_fragment>
    varying vec2 patchUV;
    varying float strength;
    uniform float uSnow;
    uniform float uLevel;
    void main() {
      #include <logdepthbuf_fragment>
      float drop = (1.0 - abs(patchUV.x)) * (1.0 - patchUV.y * patchUV.y);
      float flake = 1.0 - smoothstep(0.23, 1.0, dot(patchUV, patchUV));
      float a = mix(drop * (0.44 + 0.23 * uLevel), flake * 0.98, uSnow);
      gl_FragColor = vec4(mix(vec3(0.53, 0.73, 0.94), vec3(0.93, 0.97, 1.0), uSnow), a * strength);
      #include <colorspace_fragment>
    }`;

  function makeField() {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.5,-0.5,0, 0.5,-0.5,0, 0.5,0.5,0, -0.5,0.5,0
    ], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0,0,1,0,1,1,0,1], 2));
    geo.setIndex([0,1,2,0,2,3]);
    const seeds = new Float32Array(CAPACITY * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    geo.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
    const material = new THREE.ShaderMaterial({
      vertexShader: vertex, fragmentShader: fragment,
      precision: 'highp', transparent: true, depthWrite: false, toneMapped: false,
      side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: {
        travel: { value: new THREE.Vector3() }, uSnow: { value: 0 },
        uLevel: { value: 0 }, uWind: { value: 0 }, pixelScale: { value: 0.002 }
      }
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'WorldPrecipitation';
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    return mesh;
  }

  class WorldPrecipitation {
    constructor(world) {
      this.world = world;
      this.surfaces = new window.WeatherSurfaces(world.scene);
      this.field = null;
      this.reduced = false;
      this.slow = this.fast = 0;
    }

    set(type, intensity, wind, sky) {
      const snow = type === 'snow';
      this.surfaces.set(type, intensity, sky);
      if (!snow && type !== 'rain' && type !== 'storm') {
        this.field?.removeFromParent();
        this.world._weatherParticles = null;
        return;
      }
      if (!this.field) this.field = makeField();
      const mesh = this.field;
      const u = mesh.material.uniforms;
      u.uSnow.value = snow ? 1 : 0;
      u.uLevel.value = type === 'storm' ? Math.min(1, intensity * 1.5) : intensity;
      u.uWind.value = wind;
      mesh.userData.type = snow ? 'snow' : 'rain';
      this.world._weatherParticles = mesh;
      if (!mesh.parent) this.world.scene.add(mesh);
      this.update(0);
    }

    update(delta) {
      const dt = delta * 0.001;
      this.surfaces.update(dt, this.reduced);
      const mesh = this.world._weatherParticles;
      if (!mesh) return;
      // 不改变主世界分辨率，持续低帧时先收缩降水预算，恢复时留出滞后区间。
      const fps = this.world.currentFPS;
      this.slow = fps < 35 ? this.slow + dt : 0;
      this.fast = fps > 50 ? this.fast + dt : 0;
      if (this.slow > 1.5) this.reduced = true;
      if (this.fast > 5) this.reduced = false;
      const u = mesh.material.uniforms, snow = u.uSnow.value, level = u.uLevel.value;
      const n = snow ? 1050 + 3600 * level : 1350 + 4650 * level;
      mesh.geometry.instanceCount = Math.round(n * (this.reduced ? 0.5 : 1));
      const t = u.travel.value;
      const speed = snow ? 1.6 + 1.8 * level : 16 + 10 * level;
      t.x += dt * u.uWind.value * (snow ? 3.5 : speed * 0.34);
      t.y += dt * speed;
      t.z += dt;
      const camera = this.world.camera;
      u.pixelScale.value = 2 / (this.world.renderer.domElement.height * camera.projectionMatrix.elements[5]);
    }

    dispose() {
      if (this.field) {
        this.field.removeFromParent();
        this.field.geometry.dispose();
        this.field.material.dispose();
        this.field = this.world._weatherParticles = null;
      }
      this.surfaces.dispose();
    }
  }
  window.WorldPrecipitation = WorldPrecipitation;
})();
