/**
 * 济宁米多信息科技有限公司 版权所有
 * Three.js 代码运行器（全局脚本，依赖 window.THREE）
 *
 * 作用：把用户粘贴的"任意形态 Three.js 代码"标准化运行起来。
 *  - 自动剥离 ESM import 语句
 *  - 自动桩化 DOM / 自带渲染器 / OrbitControls，只保留"形状 + 样式"进场景
 *  - 支持两种写法：
 *      1) 约定写法：代码里定义 function createGeometry(THREE, scene){ ... return obj; }
 *      2) 独立 Demo 写法：自带 scene/renderer/OrbitControls/requestAnimationFrame（蘑菇/朋克风等）
 *
 * 两种模式：
 *  - mode='preview'：用真实渲染器在 container 上渲染，用户看到的就是 demo 原样
 *  - mode='world'  ：桩化渲染器，把生成的网格捕获到一个 Group，供世界/编辑器按位置摆放
 *
 * 返回 { object, onFrame, dispose }
 *  - object  : world 模式下返回被捕获的 Group（可 add 到世界场景）
 *  - onFrame : 每帧调用以驱动动画（Time uniform / requestAnimationFrame 回调）
 *  - dispose : 清理预览循环与 canvas
 */
(function (global) {
  'use strict';

  function getTHREE() {
    return global.THREE || (typeof THREE !== 'undefined' ? THREE : null);
  }

  // 是否加载了兼容性模块（DOM/外部库/Three.js版本桥接）
  const hasCompat = typeof ThreeJSCompatibility !== 'undefined';

  // 仅映射已随站点安装的示例文件，不按同名文件猜测来源，也不修改库存源码。
  const sampleBase = 'https://z2586300277.github.io/3d-file-server/';
  const localModels = new Map(['files/model/Fox.glb', 'models/modern_city.glb', 'models/glb/zhanguan.glb']
    .map(path => [sampleBase + path, '/models/threejs-samples/' + path.split('/').pop()]));
  const localTextures = new Map([
    'threeExamples/application/flyLine/point.png','images/drei/roughness.jpg','images/drei/normal.jpg',
    'threeExamples/shader/cloud.jpg','images/channels/lightMap.png',
    ...Array.from({length:9}, (_, i) => 'threeExamples/application/codeCloud/' + (i+1) + '.png')
  ].map(path => [sampleBase + path, '/models/threejs-samples/textures/' + path.split('/').pop()]));
  function previewModels(code) {
    const files = new Map();
    for (const [url, path] of localModels) {
      if (code.includes(sampleBase) && code.includes(url.slice(sampleBase.length))) files.set(path, path);
    }
    // 只读取站点静态模型目录里的明确路径。禁止跨域、查询参数、目录跳转。
    const paths = /["'`]((?:\.?\/)?models\/(?:[\w-]+\/)*[\w-]+\.(?:glb|vox))["'`]/gi;
    for (const [,name] of code.matchAll(paths)) {
      if (files.size >= 8) break;
      if (files.has(localModels.get(sampleBase + name))) continue;
      files.set(name, '/' + name.replace(/^\.?\//, ''));
    }
    return files;
  }
  function previewTextures(code) {
    const paths = [];
    for (const [url, path] of localTextures) {
      const cloud = 'threeExamples/application/codeCloud/';
      if (code.includes(path) || (code.includes(sampleBase) && (code.includes(url.slice(sampleBase.length)) ||
        (url.includes(cloud) && code.includes(cloud))))) paths.push(path);
    }
    return paths;
  }

  function isContent(node) {
    if (!node || !node.geometry || !(node.isMesh || node.isLine || node.isSprite || node.isPoints)) return false;
    if (/Helper$/.test(node.type) || (node.isInstancedMesh && !node.count)) return false;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    return !!node.geometry.attributes?.position?.count && node.geometry.drawRange?.count !== 0 &&
      mats.some(m => m && m.visible !== false && !(m.transparent && m.opacity === 0));
  }
  function hasContent(root) {
    let found = false;
    root?.traverseVisible(node => { if (!found && isContent(node)) found = true; });
    return found;
  }

  // 让依赖下一帧或回调式 loader 的初始化也有机会完成。不因空 Group 或辅助线误报成功。
  async function waitForContent(runner, timeoutMs = 5000) {
    const start = Date.now(), end = start + timeoutMs;
    // Promise.then(...) 或自行调用的 async init() 未必显式返回 Promise。
    await Promise.resolve();
    do {
      if (runner.error) throw runner.error;
      runner.onFrame();
      if (runner.error) throw runner.error;
      if (!runner.initializing && hasContent(runner.object)) return true;
      if (Date.now() >= end || (!runner.waiting && Date.now()-start>=100)) break;
      await new Promise(done => setTimeout(done, 16));
    } while (true);
    return hasContent(runner.object);
  }

  // world 模式下用于模拟 setInterval/setTimeout 的 ID 与清除状态
  let timerIdCounter = 0;
  const clearedTimers = new Set();

  // 去除 ESM import 行（new Function 不支持 import）
  function stripImports(code) {
    if (global.ThreeJSCodeNormalizer?.stripImports) return global.ThreeJSCodeNormalizer.stripImports(code);
    if (hasCompat && ThreeJSCompatibility.stripImports) {
      return ThreeJSCompatibility.stripImports(code);
    }
    return code.replace(/^\s*import\s+[^;]*?;?\s*$/gm, '');
  }

  // 按清洗开关规范化代码（仅影响存储，不影响运行——运行侧靠桩化保证只留形状+样式）
  function cleanThreeJSCode(code, opts) {
    opts = opts || {};
    let out = code;
    if (opts.stripImport !== false) {
      out = out.replace(/^\s*import\s+[^;]*?;?\s*$/gm, '');
    }
    if (opts.stripRenderer) {
      out = out.replace(/^\s*(const|let|var)\s+\w+\s*=\s*new\s+THREE\.WebGLRenderer\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.setSize\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.setPixelRatio\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.setClearColor\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.setAnimationLoop\s*\([^)]*\)\s*;?\s*$/gm, '');
    }
    if (opts.stripControls) {
      out = out.replace(/^\s*(const|let|var)\s+\w+\s*=\s*new\s+OrbitControls\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.enableDamping\s*=\s*[^;]*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.autoRotate\s*=\s*[^;]*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.target\.set\s*\([^)]*\)\s*;?\s*$/gm, '');
    }
    if (opts.stripDOMBox) {
      out = out.replace(/^\s*(const|let|var)\s+\w+\s*=\s*document\.getElementById\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*(const|let|var)\s+\w+\s*=\s*document\.createElement\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.appendChild\s*\([^)]*\)\s*;?\s*$/gm, '');
      out = out.replace(/^\s*\w+\.addEventListener\s*\([^)]*\)\s*;?\s*$/gm, '');
    }
    if (opts.stripLog) {
      out = out.replace(/^\s*console\.\w+\s*\([^)]*\)\s*;?\s*$/gm, '');
    }
    return out;
  }

  // ---- Smart Proxy：终极兜底，访问 THREE 上不存在的属性返回"智能桩" ----
  // 万能桩：任意属性访问/调用/new 全部安全（链式返回自身），
  // 覆盖未知库类（VOXLoader/dat.GUI/anime 等）被实例化后调用任意方法的场景。
  // 2026-09-24：替代旧"桩类只有 clone/copy/dispose/update/render"的实现——
  // 旧实现在 loader.load、gui.addColor 等未穷举方法上直接 TypeError。
  function makeUniversalStub() {
    if (typeof Proxy === 'undefined') {
      var f = function () { return f; };
      f.isStub = true;
      return f;
    }
    var proxy;
    var fn = function () { return proxy; };
    proxy = new Proxy(fn, {
      get(t, prop) {
        if (prop === Symbol.toPrimitive) return function () { return 0; };
        // 【2026-09-24 收敛】迭代器/序列化/长度守护：
        // 旧实现未处理 Symbol.iterator —— `for...of 桩` / `[...桩]` 会把桩本身当迭代器，
        // 调用后返回桩、next() 还是桩 → 可能死循环卡死页面。
        if (prop === Symbol.iterator || prop === Symbol.asyncIterator) {
          return function () { return { next: function () { return { done: true, value: undefined }; } }; };
        }
        if (prop === Symbol.toStringTag) return 'Stub';
        if (prop === 'toJSON') return function () { return null; };   // 防 JSON.stringify 递归/抛错
        if (prop === 'toString') return function () { return '[stub]'; };
        if (prop === 'length' || prop === 'size' || prop === 'count') return 0;
        if (prop === 'then') return undefined;   // 防被当 Promise/thenable 捕获
        if (prop === 'children') return [];      // 防 Box3.setFromObject/traverse 无限递归
        if (prop === 'parent') return null;
        if (prop === 'isStub') return true;
        // isObject3D/isMesh/isLight 等判定恒假：保证 scene.add(桩) 走"非法对象"告警而非错乱添加
        if (typeof prop === 'string' && prop.indexOf('is') === 0) return undefined;
        return proxy;
      },
      apply() { return proxy; },
      construct() { return proxy; },
      has() { return true; },
      set() { return true; }
    });
    return proxy;
  }

  function makeSmartStub(name) {
    const str = String(name);
    // 首字母大写的构造函数/命名空间：返回万能桩（可 new、任意方法链式调用）
    if (/^[A-Z]/.test(str)) return makeUniversalStub();
    // 全大写常量：返回数字 0（THREE.SomeConst 不会是 undefined）
    if (/^[A-Z_0-9]+$/.test(str)) return 0;
    // 其余：返回 undefined（让 if 判断走 else 分支，不崩溃）
    return undefined;
  }

  function makeSmartProxy(target) {
    if (!target || typeof Proxy === 'undefined') return target;
    return new Proxy(target, {
      get(t, prop) {
        if (typeof prop === 'symbol') return t[prop];
        if (prop in t) return t[prop];
        // 缓存到 target，避免每次访问都新建桩
        const stub = makeSmartStub(prop);
        try { t[prop] = stub; } catch (e) {}
        return stub;
      },
      has() { return true; },
      set(t, prop, val) { try { t[prop] = val; } catch (e) {} return true; }
    });
  }

  // 渲染器桩（world 模式用，不产生真实画面，只收集 onFrame）
  function makeStubRenderer(captureFrameRef) {
    function StubRenderer() {
      this.domElement = global.document ? global.document.createElement('canvas') : { style: {} };
      this.shadowMap = { enabled: false, type: 0, autoUpdate: true };
      this.outputColorSpace = '';
      this.outputEncoding = '';
      this.toneMapping = 0;
      this.toneMappingExposure = 1;
      this.info = { render: {}, memory: {} };
      this.capabilities = { isWebGL2: false };
      this.xr = { enabled: false };
      this.autoClear = true;
      this.state = { buffers: { depth: { setMask: function () {} } } };
    }
    StubRenderer.prototype.setSize = function () {};
    StubRenderer.prototype.setPixelRatio = function () {};
    StubRenderer.prototype.setClearColor = function () {};
    StubRenderer.prototype.setAnimationLoop = function (fn) {
      captureFrameRef.cb = typeof fn === 'function' ? fn : null;
    };
    StubRenderer.prototype.compile = function () {};
    StubRenderer.prototype.render = function () {};
    StubRenderer.prototype.dispose = function () {};
    StubRenderer.prototype.setRenderTarget = function () {};
    StubRenderer.prototype.getRenderTarget = function () { return null; };
    StubRenderer.prototype.getPixelRatio = function () { return 1; };
    StubRenderer.prototype.getSize = function (v) { return v.set(800, 600); };
    StubRenderer.prototype.getDrawingBufferSize = StubRenderer.prototype.getSize;
    StubRenderer.prototype.clear = function () {};
    return StubRenderer;
  }

  // 简易相机桩
  function makeDummyCamera(THREE) {
    return new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  }

  function makeControlsStub(THREE) {
    function C() {
      this.target = new THREE.Vector3();
      this.enableDamping = false;
      this.autoRotate = false;
      this.dampingFactor = 0.05;
      this.rotateSpeed = 1;
    }
    C.prototype.update = function () {};
    C.prototype.addEventListener = C.prototype.removeEventListener = function () {};
    C.prototype.saveState = C.prototype.reset = function () {};
    C.prototype.dispose = function () {};
    return C;
  }

  function makeGUIStub() {
    function G() {}
    G.prototype.add = function () { return this; };
    G.prototype.addColor = function () { return this; };
    G.prototype.addFolder = function () { return this; };
    G.prototype.open = function () {};
    G.prototype.close = function () {};
    G.prototype.name = function () { return this; };
    G.prototype.onChange = function () { return this; };
    return G;
  }

  function makeEffectComposerStub(THREE) {
    function EC() {
      this.passes = [];
      this.renderToScreen = true;
    }
    EC.prototype.addPass = function (p) { this.passes.push(p); };
    EC.prototype.setSize = function () {};
    EC.prototype.render = function () {};
    EC.prototype.dispose = function () {};
    return EC;
  }

  function makePassStub() {
    function P() { this.enabled = true; }
    return P;
  }

  /**
   * 运行代码
   * @param {string} code
   * @param {object} options { mode:'preview'|'world', THREE, container, clean }
   * @returns {{object:Object3D|null, onFrame:Function, dispose:Function, error:Error|null}}
   */
  function runThreeJSCode(code, options) {
    options = options || {};
    const THREE = options.THREE || getTHREE();
    if (!THREE) return { object: null, onFrame: function () {}, dispose: function () {}, error: new Error('THREE 未加载') };

    const mode = options.mode === 'world' ? 'world' : 'preview';
    const frameRef = { cb: null };
    const rafQueue = new Map();
    let rafId = 0, disposed = false, awaitFirstFrame = false;
    let previewRAF = 0;
    let previewRunning = false;

    // 捕获组（world 模式）
    const captureScene = new THREE.Group();
    captureScene.name = '__threejs_capture__';

    // requestAnimationFrame 收集器（不真正递归，交给宿主循环驱动）
    function captureRAF(cb) {
      if (mode === 'world' && typeof cb === 'function' && !disposed) {
        rafQueue.set(++rafId, cb);
        return rafId;
      }
      if (typeof cb === 'function') frameRef.cb = cb;
      return 0;
    }
    function cancelRAF(id) { rafQueue.delete(id); }

    // DOM / 环境桩（优先使用兼容性模块，回退到内置简易桩）
    let compatStubs = null;
    if (hasCompat) {
      compatStubs = ThreeJSCompatibility.createRuntimeStubs({
        container: options.container,
        mode: mode,
        rafStub: captureRAF,
        cafStub: cancelRAF
      });
    }
    const dummyEl = {
      clientWidth: 800, clientHeight: 600, style: {},
      appendChild() {}, removeChild() {}, addEventListener() {}, removeEventListener() {},
      getContext() { return null; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
    };
    const containerEl = (mode === 'preview' && options.container) ? options.container : (compatStubs ? compatStubs.containerEl : dummyEl);
    var _dummyFallback = {
      style: {}, textContent: '', innerHTML: '', value: '', children: [],
      appendChild(c) { return c; }, removeChild(c) { return c; },
      addEventListener() {}, removeEventListener() {}, getContext() { return null; }
    };
    var _containerIds = ['box', 'canvas', 'canvas-container', 'container', 'app', 'scene'];
    const docStub = compatStubs ? compatStubs.docStub : {
      readyState: 'complete',
      getElementById(id) {
        if (id && _containerIds.indexOf(String(id).toLowerCase()) >= 0) return containerEl;
        return _dummyFallback;
      },
      createElement(tag) { return global.document ? global.document.createElement(tag) : dummyEl; },
      querySelector(sel) {
        if (sel) {
          var s = String(sel).toLowerCase();
          if (s === '#box' || s === '#canvas' || s === '#canvas-container' || s === '#container' || s === 'body') return containerEl;
        }
        return _dummyFallback;
      },
      querySelectorAll() { return []; },
      body: containerEl,
      addEventListener(type, listener) {
        if (typeof listener === 'function' && (type === 'DOMContentLoaded' || type === 'load')) {
          try { listener({ type: type }); } catch (e) {}
        }
      },
      removeEventListener() {}
    };

    const windowStub = compatStubs ? compatStubs.windowStub : {
      innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
      addEventListener(type, listener) {
        if (typeof listener === 'function' && (type === 'load' || type === 'DOMContentLoaded')) {
          try { listener({ type: type }); } catch (e) {}
        }
      },
      removeEventListener() {},
      requestAnimationFrame: captureRAF,
      cancelAnimationFrame: cancelRAF,
      location: { href: '' },
      onload: null,
      THREE: THREE
    };

    // 计时器桩：world 模式下不触发真实异步定时器，避免后台残留；
    // 但为了让初始化类代码（如用 setInterval 创建飞线）能完整执行，
    // setInterval 会同步连续执行最多 MAX_INTERVAL_RUNS 次回调，setTimeout 执行一次。
    const MAX_INTERVAL_RUNS = 20;
    const timerStubs = mode === 'world' ? {
      setInterval: function (fn, delay, ...args) {
        let count = 0;
        let id = ++timerIdCounter;
        function tick() {
          if (count >= MAX_INTERVAL_RUNS || clearedTimers.has(id)) return;
          count++;
          if (typeof fn === 'function') {
            try { fn.apply(global, args); } catch (e) { console.warn('[ThreeJSCodeRunner] setInterval 回调执行失败:', e); }
          }
          // 本次回调未清除则继续下一次
          if (count < MAX_INTERVAL_RUNS && !clearedTimers.has(id)) {
            tick();
          }
        }
        tick();
        return id;
      },
      setTimeout: function (fn, delay, ...args) {
        if (typeof fn === 'function') {
          try { fn.apply(global, args); } catch (e) { console.warn('[ThreeJSCodeRunner] setTimeout 回调执行失败:', e); }
        }
        return 0;
      },
      clearInterval: function (id) { if (id) clearedTimers.add(id); },
      clearTimeout: function (id) { if (id) clearedTimers.add(id); }
    } : {
      setInterval: global.setInterval,
      setTimeout: global.setTimeout,
      clearInterval: global.clearInterval,
      clearTimeout: global.clearTimeout
    };

    // ===== 安全桩化（world 模式下隔离用户代码对浏览器 API 的裸访问）=====
    // 注意：new Function 参数名遮蔽同名全局变量，但未列在参数列表里的全局符号
    // 会穿透访问到真实浏览器 API（如裸用 fetch/localStorage/navigator）。
    // 这段桩化解决"存储型 XSS"威胁面——管理员保存的代码在所有玩家端执行。
    const securityStubs = mode === 'world' ? {
      fetch: function () { console.warn('[ThreeJSCodeRunner] fetch 在世界模式下已被拦截'); return Promise.reject(new Error('fetch blocked')); },
      XMLHttpRequest: function () { console.warn('[ThreeJSCodeRunner] XMLHttpRequest 在世界模式下不可用'); },
      localStorage: { getItem: function () { return null; }, setItem: function () { }, removeItem: function () { }, clear: function () { }, get length() { return 0; }, key: function () { return null; } },
      sessionStorage: { getItem: function () { return null; }, setItem: function () { }, removeItem: function () { }, clear: function () { }, get length() { return 0; }, key: function () { return null; } },
      evalFn: function () { console.warn('[ThreeJSCodeRunner] eval 在世界模式下已被禁用'); },
      Worker: function () { console.warn('[ThreeJSCodeRunner] Worker 在世界模式下不可用'); },
      WebSocket: function () { console.warn('[ThreeJSCodeRunner] WebSocket 在世界模式下不可用'); },
      AudioCtor: function () { this.play = function () { }; this.pause = function () { }; },
      ImageCtor: function () { this.onload = null; this.onerror = null; },
      navigator: { userAgent: 'ThreeJSCodeRunner', platform: '', onLine: true, language: 'en' },
      alertFn: function () { },
      confirmFn: function () { return false; },
      promptFn: function () { return null; },
      atob: function () { return ''; },
      btoa: function () { return ''; },
      indexedDB: undefined,
      Notification: undefined
    } : {
      fetch: global.fetch ? global.fetch.bind(global) : function () { },
      XMLHttpRequest: global.XMLHttpRequest,
      localStorage: global.localStorage,
      sessionStorage: global.sessionStorage,
      evalFn: global.eval,
      Worker: global.Worker,
      WebSocket: global.WebSocket,
      AudioCtor: global.Audio,
      ImageCtor: global.Image,
      navigator: global.navigator || {},
      alertFn: global.alert,
      confirmFn: global.confirm,
      promptFn: global.prompt,
      atob: global.atob,
      btoa: global.btoa,
      indexedDB: global.indexedDB,
      Notification: global.Notification
    };

    // 构造器捕获容器（preview 模式决策树用）
    var capturedScenes = [];
    var capturedRenderers = [];
    var capturedCameras = [];
    var userHasRenderLoop = false;   // 用户代码调用了真实 renderer.setAnimationLoop
    var fallbackRenderer = null;     // 兜底创建的渲染器（dispose 时清理）
    var fallbackControls = null;     // 兜底创建的控制器（dispose 时清理）

    // THREE2 = 继承原型，按需覆盖
    const THREE2 = hasCompat ? ThreeJSCompatibility.patchTHREE(THREE, mode) : Object.create(THREE);
    const THREE3 = makeSmartProxy(THREE2); // P2：Smart Proxy 兜底，未知 API 不崩溃
    // 页面脚本可能先注册回调，再声明回调要用的变量。等脚本执行完才派发。
    const startup = [];
    const cleanup = [];
    let sceneCreated = false;
    if (mode === 'world') {
      Object.defineProperty(windowStub, 'THREE', { value: THREE3, configurable: true });
      Object.assign(windowStub, timerStubs, { document: docStub });
      // 视频纹理不可用时仍完成依赖 loadeddata 的建模，不把替代材质当成真实视频。
      const create = docStub.createElement.bind(docStub);
      docStub.createElement = function (tag, ...args) {
        if (String(tag).toLowerCase() !== 'video') return create(tag, ...args);
        const video = create(tag, ...args);
        const fallback = () => {
          if (disposed || video.readyState >= 2 || video.__stillFrame) return;
          video.__stillFrame = true;
          options.onPartial?.('video');
          video.dispatchEvent(new Event('loadeddata'));
        };
        if (options.offline) {
          Object.defineProperty(video, 'src', {value:'', writable:true});
          video.play = () => Promise.resolve();
          queueMicrotask(fallback);
        } else {
          const timer = global.setTimeout(fallback, 2500);
          video.addEventListener('error', fallback, {once:true});
          video.addEventListener('loadeddata', () => global.clearTimeout(timer), {once:true});
          cleanup.push(() => { global.clearTimeout(timer); video.pause(); video.removeAttribute('src'); video.load(); });
        }
        return video;
      };
      THREE2.VideoTexture = class extends THREE.VideoTexture {
        constructor(video, ...args) {
          if (video?.__stillFrame) {
            const texture = new THREE.DataTexture(new Uint8Array([228,236,255,255]),1,1);
            texture.needsUpdate = true;
            return texture;
          }
          super(video, ...args);
        }
      };
      for (const target of [windowStub, docStub]) {
        target.addEventListener = (type, fn) => {
          if (!['load', 'DOMContentLoaded', 'ready'].includes(type) || typeof fn !== 'function') return;
          if (!startup.some(item => item.target === target && item.type === type && item.fn === fn))
            startup.push({ target, type, fn });
        };
        target.removeEventListener = (type, fn) => {
          const index = startup.findIndex(item => item.target === target && item.type === type && item.fn === fn);
          if (index >= 0) startup.splice(index, 1);
        };
      }
      THREE2.WebGLRenderer = makeStubRenderer(frameRef);
      THREE2.Scene = function () { sceneCreated = true; return captureScene; };
      THREE2.PerspectiveCamera = function () { return makeDummyCamera(THREE); };
    } else {
      // ★ preview 模式：拦截核心构造器，捕获用户代码创建的 Scene/Renderer/Camera 实例，
      // 供执行完毕后的决策树选择最优渲染方式（透明包装：返回真实实例，instanceof/原型链不受影响）
      var __BaseScene = THREE2.Scene || THREE.Scene;
      if (__BaseScene) {
        THREE2.Scene = function Scene() {
          var s = new __BaseScene();
          capturedScenes.push(s);
          return s;
        };
        THREE2.Scene.prototype = __BaseScene.prototype;
      }

      var __BaseRdr = THREE2.WebGLRenderer || THREE.WebGLRenderer;
      if (__BaseRdr) {
        THREE2.WebGLRenderer = function WebGLRenderer(params) {
          var r = new __BaseRdr(params);
          capturedRenderers.push(r);
          // ★ 包装 setAnimationLoop：标记用户已自建渲染循环，防止兜底逻辑重复创建渲染器
          try {
            var origSAL = r.setAnimationLoop.bind(r);
            r.setAnimationLoop = function (fn) {
              if (typeof fn === 'function') userHasRenderLoop = true;
              return origSAL(fn);
            };
          } catch (e) {}
          return r;
        };
        THREE2.WebGLRenderer.prototype = __BaseRdr.prototype;
      }

      var __BaseCam = THREE2.PerspectiveCamera || THREE.PerspectiveCamera;
      if (__BaseCam) {
        THREE2.PerspectiveCamera = function PerspectiveCamera(fov, aspect, near, far) {
          var c = new __BaseCam(fov, aspect, near, far);
          capturedCameras.push(c);
          return c;
        };
        THREE2.PerspectiveCamera.prototype = __BaseCam.prototype;
      }

      var __BaseOrthoCam = THREE2.OrthographicCamera || THREE.OrthographicCamera;
      if (__BaseOrthoCam) {
        THREE2.OrthographicCamera = function OrthographicCamera(l, r, t, b, n, f) {
          var c = new __BaseOrthoCam(l, r, t, b, n, f);
          capturedCameras.push(c);
          return c;
        };
        THREE2.OrthographicCamera.prototype = __BaseOrthoCam.prototype;
      }
    }

    // ★ 跨版本材质参数适配（两种模式都生效）：
    // r128 的 MeshPhysicalMaterial.sheen 是 Color|null，高版本(r132+)改为 number(强度)+sheenColor。
    // 用户代码若按高版本传 sheen: 0.4（数字），r128 会把数字直接传给 vec3 uniform 导致
    // 渲染循环每帧崩溃（uniform3fv: must have callable @@iterator）。按运行时版本探测并转换。
    var __BasePhysMat = THREE2.MeshPhysicalMaterial || THREE.MeshPhysicalMaterial;
    if (__BasePhysMat) {
      var __sheenIsColor = false;
      try {
        var __probe = new __BasePhysMat();
        __sheenIsColor = (__probe.sheen === null) || (__probe.sheen && __probe.sheen.isColor);
        if (__probe.dispose) __probe.dispose();
      } catch (e) {}
      if (__sheenIsColor) {
        THREE2.MeshPhysicalMaterial = function MeshPhysicalMaterial(params) {
          if (params && typeof params.sheen === 'number') {
            params = Object.assign({}, params);
            var sheenIntensity = params.sheen;
            var sheenTint = params.sheenColor !== undefined ? params.sheenColor : 0xffffff;
            try {
              params.sheen = new THREE.Color(sheenTint).multiplyScalar(sheenIntensity);
            } catch (e) {
              params.sheen = new THREE.Color(0x000000);
            }
            delete params.sheenColor;
            delete params.sheenRoughness; // r128 无此属性，删除避免告警噪音
          }
          return new __BasePhysMat(params);
        };
        THREE2.MeshPhysicalMaterial.prototype = __BasePhysMat.prototype;
      }
    }
    const ControlsStub = makeControlsStub(THREE);
    THREE2.OrbitControls = mode === 'world' ? ControlsStub : (THREE.OrbitControls || ControlsStub);
    THREE2.GLTFLoader = THREE.GLTFLoader || function () {
      this.setDRACOLoader = function () {};
      this.load = function (url, onLoad) { console.warn('[ThreeJSCodeRunner] GLTFLoader 不可用，跳过加载', url); };
    };
    THREE2.DRACOLoader = THREE.DRACOLoader || function () { this.setDecoderPath = function () {}; this.preload = function () {}; };
    THREE2.RoomEnvironment = THREE.RoomEnvironment || function () { return new THREE.Scene(); };
    let loading = 0;
    if (mode === 'world') {
      for (const name of ['GLTFLoader', 'VOXLoader', 'FBXLoader', 'OBJLoader']) {
        if (!THREE[name]) continue;
        THREE2[name] = class extends THREE[name] {
          load(url, onLoad, onProgress, onError) {
            const path = name === 'GLTFLoader' ? localModels.get(url) || url : url;
            loading++;
            const failed = err => {
              loading--;
              if (disposed) return;
              if (onError) onError(err);
              else reportError(new Error(name + ' · ' + String(path).split(/[?#]/)[0].slice(-120) + ' · ' + (err?.message || '加载失败')));
            };
            return super.load(path, result => {
              loading--;
              if (disposed) return;
              try { settle(onLoad?.(result), attach); } catch (err) { reportError(err); }
              if (!loading && !pending) auditWorld(true);
            }, onProgress, failed);
          }
        };
      }
    }

    // 资源加载器桩（由 ThreeJSCompatibility 模块提供，兜底 undefined is not a constructor）
    if (compatStubs) {
      THREE2.TextureLoader = THREE.TextureLoader || compatStubs.TextureLoader;
      THREE2.CubeTextureLoader = THREE.CubeTextureLoader || compatStubs.CubeTextureLoader;
      THREE2.RGBELoader = THREE.RGBELoader || compatStubs.RGBELoader;
      THREE2.EXRLoader = THREE.EXRLoader || compatStubs.EXRLoader;
      THREE2.PMREMGenerator = THREE.PMREMGenerator || compatStubs.PMREMGenerator;
      THREE2.OBJLoader = THREE2.OBJLoader || compatStubs.OBJLoader;
      THREE2.FBXLoader = THREE2.FBXLoader || compatStubs.FBXLoader;
      THREE2.SVGLoader = THREE.SVGLoader || compatStubs.SVGLoader;
      THREE2.STLLoader = THREE.STLLoader || compatStubs.STLLoader;
    }
    if (mode === 'world' && THREE.TextureLoader) {
      THREE2.TextureLoader = class extends THREE.TextureLoader {
        load(url, ...args) { return super.load(localTextures.get(url) || url, ...args); }
      };
    }

    // preview 模式下优先使用页面已加载的真实库；world 模式下始终用桩
    const realPostprocessing = (mode === 'preview' && global.postprocessing) ? global.postprocessing : null;
    const realStats = (mode === 'preview' && global.Stats && typeof global.Stats === 'function') ? global.Stats : null;

    // tweakpane UMD 暴露形式不一：可能是 window.Pane / window.Tweakpane / window.Tweakpane.Pane
    function resolvePaneGlobal() {
      if (mode !== 'preview') return null;
      if (global.Pane && typeof global.Pane === 'function' && global.Pane.prototype && typeof global.Pane.prototype.addBinding === 'function') {
        return global.Pane;
      }
      if (global.Tweakpane) {
        if (typeof global.Tweakpane === 'function' && global.Tweakpane.prototype && typeof global.Tweakpane.prototype.addBinding === 'function') {
          return global.Tweakpane;
        }
        if (global.Tweakpane.Pane && typeof global.Tweakpane.Pane === 'function') {
          return global.Tweakpane.Pane;
        }
        if (global.Tweakpane.default && typeof global.Tweakpane.default === 'function') {
          return global.Tweakpane.default;
        }
      }
      return null;
    }
    const realTweakpane = resolvePaneGlobal();

    const GUIStub = compatStubs ? compatStubs.GUI : makeGUIStub();
    const EffectComposerStub = (realPostprocessing && realPostprocessing.EffectComposer) ? realPostprocessing.EffectComposer : (compatStubs ? compatStubs.EffectComposer : makeEffectComposerStub(THREE));
    const RenderPassStub = (realPostprocessing && realPostprocessing.RenderPass) ? realPostprocessing.RenderPass : (compatStubs ? compatStubs.RenderPass : makePassStub());
    const OutputPassStub = (realPostprocessing && realPostprocessing.OutputPass) ? realPostprocessing.OutputPass : (compatStubs ? compatStubs.OutputPass : makePassStub());
    const KawaseBlurPassStub = (realPostprocessing && realPostprocessing.KawaseBlurPass) ? realPostprocessing.KawaseBlurPass : (compatStubs ? compatStubs.KawaseBlurPass : makePassStub());
    const PaneStub = realTweakpane ? realTweakpane : (compatStubs ? compatStubs.Pane : function () { this.addBinding = function () { return this; }; });
    const StatsStub = realStats ? realStats : (compatStubs ? compatStubs.Stats : function () { this.update = function () {}; this.dom = { style: {} }; });
    const postprocessingStub = compatStubs ? compatStubs.postprocessing : {
      KawaseBlurPass: KawaseBlurPassStub,
      EffectComposer: EffectComposerStub,
      RenderPass: RenderPassStub,
      OutputPass: OutputPassStub
    };
    const gsapStub = compatStubs ? compatStubs.gsap : { to: function () { return { onComplete: function () { return this; } }; } };
    const tweenStub = compatStubs ? compatStubs.TWEEN : { Tween: function () { this.to = function () { return this; }; } };

    // 先交给 normalizer 做全量规范化（全角修正 / API 降级 / import 变量自动声明）
    // 该步骤幂等：admin 端已规范化过的代码再次执行也安全
    let codeToRun = code;
    let normalized = false;
    let exportedEntries = [];
    if (typeof ThreeJSCodeNormalizer !== 'undefined' && ThreeJSCodeNormalizer.normalize) {
      try {
        const norm = ThreeJSCodeNormalizer.normalize(code, {
          aggressive: true, stripExports: true, stripImports: true, stripTypeScript: true
        });
        codeToRun = norm.code;
        normalized = true;
        exportedEntries = norm.exportedEntries || [];
      } catch (ne) {
        console.warn('[ThreeJSCodeRunner] normalizer 失败，回退原始代码:', ne && ne.message);
      }
    }

    const cleaned = normalized ? codeToRun : stripImports(codeToRun);

    // 入口函数候选列表：export 导出的函数优先；
    // 其次扫描顶层 create*/build*/make* 函数声明（兜底：兼容修复前已保存、丢失 export 信息的代码块，
    // create 组优先于 build 组，避免 buildMaterials 之类的辅助函数抢占入口）；
    // 最后是常见入口名
    var __fnScanRe = /^\s*(?:(?:async\s+)?function\s+|(?:let|var|const)\s+)((?:create|build|make)[A-Z][\w$]*)\s*(?:\(|=)/gm;
    var __scanCreate = [], __scanBuild = [], __scanMake = [];
    var __fnm;
    while ((__fnm = __fnScanRe.exec(cleaned)) !== null) {
      if (/^create/.test(__fnm[1])) __scanCreate.push(__fnm[1]);
      else if (/^build/.test(__fnm[1])) __scanBuild.push(__fnm[1]);
      else __scanMake.push(__fnm[1]);
    }
    var __entryCandidates = exportedEntries.concat(__scanCreate, __scanBuild, __scanMake, [
      'createBike','createModel','createScene','createObject','createMesh','createGroup',
      'createCharacter','createVehicle','createSculpt','createFigure','createAsset',
      'buildModel','buildScene','buildBike','buildCharacter',
      'makeModel','makeScene','makeBike',
      'main','init','setup','start','run'
    ]);
    var __entryListStr = JSON.stringify(__entryCandidates);

    let createGeometry = null;
    let runError = null;
    const __execParamNames = [
      'THREE', 'OrbitControls', 'GLTFLoader', 'DRACOLoader', 'RoomEnvironment',
      'EffectComposer', 'RenderPass', 'OutputPass', 'KawaseBlurPass',
      'GUI', 'Pane', 'Stats', 'Tweakpane',
      'postprocessing', 'tweakpane', 'lilGUI', 'datGUI', 'gsap', 'TWEEN',
      'fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage',
      'evalFn', 'Worker', 'WebSocket', 'AudioCtor', 'ImageCtor',
      'navigator', 'alertFn', 'confirmFn', 'promptFn',
      'atob', 'btoa', 'indexedDB', 'Notification',
      'document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame',
      'setInterval', 'setTimeout', 'clearInterval', 'clearTimeout', 'scene'
    ];
    const __execParamValues = [
      THREE3, THREE3.OrbitControls, THREE3.GLTFLoader, THREE3.DRACOLoader, THREE3.RoomEnvironment,
      EffectComposerStub, RenderPassStub, OutputPassStub, KawaseBlurPassStub,
      GUIStub, PaneStub, StatsStub, PaneStub,
      postprocessingStub, PaneStub, GUIStub, function () {}, gsapStub, tweenStub,
      securityStubs.fetch, securityStubs.XMLHttpRequest, securityStubs.localStorage, securityStubs.sessionStorage,
      securityStubs.evalFn, securityStubs.Worker, securityStubs.WebSocket, securityStubs.AudioCtor, securityStubs.ImageCtor,
      securityStubs.navigator, securityStubs.alertFn, securityStubs.confirmFn, securityStubs.promptFn,
      securityStubs.atob, securityStubs.btoa, securityStubs.indexedDB, securityStubs.Notification,
      docStub, windowStub, captureRAF, cancelRAF,
      timerStubs.setInterval, timerStubs.setTimeout, timerStubs.clearInterval, timerStubs.clearTimeout, captureScene
    ];
    const __AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    let __usedAsyncExec = false;

    function reportError(err) {
      if (disposed || runError) return;
      runError = err instanceof Error ? err : new Error(String(err));
      console.warn('[ThreeJSCodeRunner]', runError.message);
    }
    function auditWorld(silent) {
      if (mode !== 'world' || disposed) return;
      if (typeof ThreeJSIssueRegistry !== 'undefined' && ThreeJSIssueRegistry.auditScene) {
        try { ThreeJSIssueRegistry.auditScene(captureScene, THREE, { logarithmicDepth: true, silent: !!silent }); } catch (ie) {}
      }
      if (typeof ThreeJSWorldSanitizer !== 'undefined' && ThreeJSWorldSanitizer.sanitize) {
        try { ThreeJSWorldSanitizer.sanitize(captureScene, THREE); } catch (se) {}
      }
    }
    // 顶层 await、加载事件和入口函数共享同一等待状态。同步结果仍同步可见。
    let pending = 0;
    function settle(value, done) {
      if (value && typeof value.then === 'function') {
        pending++;
        captureScene.userData.__asyncPending = true;
        Promise.resolve(value).then(result => {
          if (!disposed) done(result);
        }).catch(reportError).finally(() => {
          if (--pending === 0) {
            captureScene.userData.__asyncPending = false;
            if (!loading) auditWorld(true);
          }
        });
      } else done(value);
    }
    function attach(obj) {
      if (obj?.isObject3D === true && obj !== captureScene && !obj.parent) captureScene.add(obj);
    }
    function finalizeWorld(entry) {
      if (mode !== 'world' || disposed) return;
      try {
        for (const target of [docStub, windowStub]) {
          if (typeof target.onload === 'function') startup.push({target, type:'load', fn:target.onload});
        }
        const listeners = startup.splice(0);
        for (const type of ['DOMContentLoaded', 'ready', 'load']) {
          for (const item of listeners) {
            if (item.type === type) settle(item.fn.call(item.target, {type, target:item.target}), attach);
          }
        }
        // 整页通常已经调用了 init()。此时再猜一个 create*/init 会重复建模或重启加载。
        if (typeof entry === 'function') {
          if (!listeners.length && !hasContent(captureScene) && !rafQueue.size && !frameRef.cb && !loading &&
              (!sceneCreated || entry.name === 'createGeometry' || !/^(?:init|main|setup|start|run)$/.test(entry.name)))
            settle(entry(THREE3, captureScene), attach);
        } else attach(entry);
      } catch (err) { reportError(err); }
      // 辅助线不参与世界尺寸计算，避免模型到达前先按相机视锥或地网缩放。
      const helpers = [];
      captureScene.traverse(node => { if (/^(?:Axes|Grid|Camera|PolarGrid|Box3?)Helper$/.test(node.type)) helpers.push(node); });
      helpers.forEach(node => node.removeFromParent());
      if (!pending && !loading && !runError) {
        awaitFirstFrame = !!(frameRef.cb || rafQueue.size) && !hasContent(captureScene);
        if (!awaitFirstFrame) auditWorld(false);
      }
    }
    const __execSource = function (src) {
      const body = '{\n' + src + '\n;var __entry = null;' +
        'var __ens = [];' +
        'if (typeof __export_entries !== "undefined" && Object.prototype.toString.call(__export_entries) === "[object Array]") { for (var __xi = 0; __xi < __export_entries.length; __xi++) __ens.push(__export_entries[__xi]); }' +
        'var __ns = ' + __entryListStr + ';' +
        'for (var __ei = 0; __ei < __ns.length; __ei++) { if (__ens.indexOf(__ns[__ei]) < 0) __ens.push(__ns[__ei]); }' +
        'if (typeof createGeometry === "function") __entry = createGeometry;' +
        'else if (typeof __export_default !== "undefined") __entry = __export_default;' +
        'else {' +
        '  for (var __ni = 0; __ni < __ens.length; __ni++) {' +
        '    try { var __fn = eval(__ens[__ni]); if (typeof __fn === "function") { __entry = __fn; break; } } catch(__ne) {}' +
        '  }' +
        '}' +
        'return __entry;\n}';
      let executeCode;
      // 顶层 await 兜底（2026-09-24）：同步 Function 构造报 await 语法错误时，
      // 换 AsyncFunction 执行——world 模式捕获组是活引用，异步完成后 add 的对象照样显示
      try {
        executeCode = Function.apply(null, __execParamNames.concat([body]));
      } catch (syntaxErr) {
        if (syntaxErr && syntaxErr.name === 'SyntaxError' && /\bawait\b/.test(src)) {
          executeCode = __AsyncFunction.apply(null, __execParamNames.concat([body]));
          __usedAsyncExec = true;
        } else {
          throw syntaxErr;
        }
      }
      if (__usedAsyncExec) {
        settle(executeCode.apply(null, __execParamValues), finalizeWorld);
        return null;
      }
      return executeCode.apply(null, __execParamValues);
    };
    try {
      createGeometry = __execSource(cleaned);
    } catch (e) {
      // ReferenceError 自愈：AI 生成代码常漏声明 GUI 参数对象（如 parameters）。
      // 抛出 "X is not defined" 即证明该标识符在作用域内无声明（顶层 let/const 会报 TDZ 而非此错），
      // 因此在代码头部注入 var X = {} 桩重试是安全的，不会与已有声明冲突。
      // 2026-09-24：由"仅重试一次"升级为最多 5 个缺失变量循环注入（网上代码常连环缺声明）
      const __injected = [];
      let __lastErr = e;
      while (__injected.length < 5) {
        const __refMatch = (__lastErr && (__lastErr.name === 'ReferenceError' || /ReferenceError/.test(String(__lastErr))))
          ? /([A-Za-z_$][\w$]*) is not defined/.exec(__lastErr.message || String(__lastErr)) : null;
        if (!__refMatch || __injected.indexOf(__refMatch[1]) >= 0) break;
        __injected.push(__refMatch[1]);
        const __prefix = __injected.map(function (n) {
          return 'var ' + n + ' = ' + (n === 'scene' ? 'new THREE.Scene()' : '{}') + ';';
        }).join('\n') + '\n';
        startup.length = 0;
        rafQueue.clear();
        frameRef.cb = null;
        sceneCreated = false;
        captureScene.clear();
        try {
          createGeometry = __execSource(__prefix + cleaned);
          console.warn('[ThreeJSCodeRunner] 检测到未声明变量 ' + __injected.join(', ') + '，已注入空对象桩并重试成功');
          __lastErr = null;
          break;
        } catch (e2) {
          __lastErr = e2;
        }
      }
      if (__lastErr) {
        runError = __lastErr;
        console.error('[ThreeJSCodeRunner] 执行失败:', __lastErr);
      }
    }

    let object = null;
    if (mode === 'world') {
      if (!__usedAsyncExec && !runError) finalizeWorld(createGeometry);
      object = captureScene;
    }

    // 帧回调时间戳（用户动画函数可能依赖 time 参数）
    function nowTs() {
      return (global.performance && typeof global.performance.now === 'function') ? global.performance.now() : Date.now();
    }

    // preview 模式：启动自己的渲染循环驱动 onFrame
    if (mode === 'preview') {
      var pvContainer = options.container;

      // ★ Canvas 救援：无论走哪条路径，确保用户创建的 renderer 的 canvas 在容器内可见
      // （用户可能忘了 appendChild，或 append 到了桩元素/真实 body 上）
      if (pvContainer) {
        for (var cri = 0; cri < capturedRenderers.length; cri++) {
          var cr = capturedRenderers[cri];
          try {
            if (cr && cr.domElement && cr.domElement.parentNode !== pvContainer) {
              pvContainer.appendChild(cr.domElement);
              if (typeof cr.setSize === 'function') cr.setSize(pvContainer.clientWidth || 800, pvContainer.clientHeight || 600);
            }
          } catch (e) {}
        }
      }

      // ★ 通用兜底（决策树）：代码没有自建渲染循环时，自动创建预览环境
      if (!frameRef.cb && !userHasRenderLoop && pvContainer) {
        try {
          // 1) 确定要渲染的 Scene：优先选拦截到的子节点最多的 Scene
          var pvScene = null;
          for (var si = 0; si < capturedScenes.length; si++) {
            var sc = capturedScenes[si];
            if (sc && sc.children && sc.children.length > 0) {
              if (!pvScene || sc.children.length > pvScene.children.length) pvScene = sc;
            }
          }
          // 没有有内容的拦截 Scene → 新建并调用入口函数
          if (!pvScene) {
            pvScene = new THREE.Scene();
            if (typeof createGeometry === 'function') {
              try {
                var pvObj = createGeometry(THREE3, pvScene);
                if (pvObj && typeof pvObj.then === 'function') {
                  // 异步入口函数（内部 await GLTFLoader 等）：resolve 后再加入
                  pvObj.then(function (obj) {
                    try {
                      // 同款自引用守卫：入口可能原样返回传入的 pvScene
                      if (obj && obj.isObject3D && obj !== pvScene) pvScene.add(obj);
                    } catch (e) {}
                  }).catch(function (e) {
                    console.error('[ThreeJSCodeRunner] 异步入口函数失败:', e);
                  });
                } else if (pvObj && pvObj.isScene) {
                  // 入口函数直接返回 Scene：替换渲染场景，避免 Scene 嵌套
                  pvScene = pvObj;
                } else if (pvObj && pvObj.isObject3D) {
                  if (pvObj !== pvScene) pvScene.add(pvObj);
                }
              } catch (ce) {
                console.error('[ThreeJSCodeRunner] 入口函数调用失败:', ce);
              }
            }
          }

          var pvW = pvContainer.clientWidth || 800;
          var pvH = pvContainer.clientHeight || 600;

          // 2) Renderer：优先复用用户创建的，否则新建
          var pvRenderer = capturedRenderers.length > 0 ? capturedRenderers[capturedRenderers.length - 1] : null;
          if (!pvRenderer) {
            pvRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
            pvRenderer.setPixelRatio(global.devicePixelRatio || 1);
            pvContainer.appendChild(pvRenderer.domElement);
            fallbackRenderer = pvRenderer;
          } else if (pvRenderer.domElement && pvRenderer.domElement.parentNode !== pvContainer) {
            pvContainer.appendChild(pvRenderer.domElement);
          }
          try { pvRenderer.setSize(pvW, pvH); } catch (e) {}
          try { pvRenderer.setClearColor(0x1a1a2e, 1); } catch (e) {}

          // 3) Camera：优先复用用户创建的；记录是否用户相机（决定是否自动适配/挂控制器）
          var isUserCamera = capturedCameras.length > 0;
          var pvCamera = isUserCamera ? capturedCameras[capturedCameras.length - 1] : null;
          if (!pvCamera) {
            pvCamera = new THREE.PerspectiveCamera(50, pvW / pvH, 0.1, 1000);
          }
          try {
            if (typeof pvCamera.aspect === 'number') {
              pvCamera.aspect = pvW / pvH;
              pvCamera.updateProjectionMatrix();
            }
          } catch (e) {}

          // 4) 补灯光（场景里没有任何光源时）
          var hasLight = false;
          try { pvScene.traverse(function (c) { if (c.isLight) hasLight = true; }); } catch (e) {}
          if (!hasLight) {
            try {
              pvScene.add(new THREE.AmbientLight(0xffffff, 0.6));
              var pvDir = new THREE.DirectionalLight(0xffffff, 0.8);
              pvDir.position.set(5, 10, 5);
              pvScene.add(pvDir);
            } catch (e) {}
          }

          // 5) 自动适配相机：仅在相机处于默认位置（原点）时执行，不覆盖用户手动定位
          var isDefaultPos = false;
          try { isDefaultPos = pvCamera.position.lengthSq() < 0.001; } catch (e) {}
          if (isDefaultPos) {
            try {
              var pvBox = new THREE.Box3().setFromObject(pvScene);
              if (!pvBox.isEmpty()) {
                var pvSize = pvBox.getSize(new THREE.Vector3());
                var pvCenter = pvBox.getCenter(new THREE.Vector3());
                var pvMaxDim = Math.max(pvSize.x, pvSize.y, pvSize.z) || 1;
                var pvFov = (pvCamera.fov || 50) * (Math.PI / 180);
                var pvDist = (pvMaxDim / 2) / Math.tan(pvFov / 2) * 1.45;
                pvCamera.position.set(pvCenter.x + pvDist, pvCenter.y + pvDist * 0.7, pvCenter.z + pvDist);
                pvCamera.lookAt(pvCenter);
              } else {
                // 场景暂无内容（可能异步加载中）：给一个通用视角，模型出现后可见
                pvCamera.position.set(5, 3.5, 5);
                pvCamera.lookAt(0, 0, 0);
              }
            } catch (e) {}
          }

          // 6) OrbitControls：仅在我们自己创建了相机时挂载（用户自建相机大概率已自建控制器，避免争抢）
          var pvControls = null;
          if (!isUserCamera && THREE.OrbitControls) {
            try {
              pvControls = new THREE.OrbitControls(pvCamera, pvRenderer.domElement);
              pvControls.enableDamping = true;
              pvControls.dampingFactor = 0.05;
              fallbackControls = pvControls;
            } catch (oce) {}
          }

          // 7) 设置渲染循环（持续渲染：异步加载完成的模型会自动出现，无需 hasRenderable 前置检查）
          frameRef.cb = function () {
            if (pvControls) pvControls.update();
            pvRenderer.render(pvScene, pvCamera);
          };
        } catch (pve) {
          console.error('[ThreeJSCodeRunner] 兜底预览创建失败:', pve);
        }
      }

      previewRunning = true;
      const loop = function (t) {
        if (!previewRunning) return;
        if (frameRef.cb) {
          try { frameRef.cb(typeof t === 'number' ? t : nowTs()); } catch (e) { console.error('[ThreeJSCodeRunner] 逐帧执行出错:', e); }
        }
        previewRAF = global.requestAnimationFrame ? global.requestAnimationFrame(loop) : 0;
      };
      loop(nowTs());
    }

    return {
      object: object,
      get initializing() { return !!(pending || loading); },
      get waiting() { return !disposed && !!(pending || loading || rafQueue.size || frameRef.cb); },
      onFrame: function () {
        if (disposed || (!frameRef.cb && !rafQueue.size)) return;
        const time = nowTs();
        const ids = Array.from(rafQueue.keys());
        if (frameRef.cb) { try { frameRef.cb(time); } catch (e) { reportError(e); } }
        for (const id of ids) {
          const fn = rafQueue.get(id);
          rafQueue.delete(id);
          if (fn) { try { fn(time); } catch (e) { reportError(e); } }
        }
        if (awaitFirstFrame && hasContent(captureScene)) {
          awaitFirstFrame = false;
          auditWorld(true);
        }
      },
      dispose: function () {
        disposed = true;
        cleanup.splice(0).forEach(stop => stop());
        rafQueue.clear();
        frameRef.cb = null;
        previewRunning = false;
        if (previewRAF && global.cancelAnimationFrame) global.cancelAnimationFrame(previewRAF);
        // 清理 preview 模式下注入的 canvas 元素（防止救援链堆积）
        if (mode === 'preview') {
          if (fallbackControls) { try { fallbackControls.dispose(); } catch (e) {} fallbackControls = null; }
          if (fallbackRenderer) { try { fallbackRenderer.dispose(); } catch (e) {} fallbackRenderer = null; }
          const container = options.container;
          if (container && typeof container.innerHTML !== 'undefined') {
            container.innerHTML = '';
          }
        }
      },
      get error() { return runError; }
    };
  }

  global.ThreeJSCodeRunner = {
    runThreeJSCode: runThreeJSCode,
    previewModels, previewTextures, isContent, hasContent, waitForContent,
    cleanThreeJSCode: cleanThreeJSCode,
    stripImports: stripImports
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.ThreeJSCodeRunner;
  }
})(typeof window !== 'undefined' ? window : this);
