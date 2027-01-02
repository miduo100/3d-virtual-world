/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * loadingMask.js v4 — 主世界首屏加载遮罩「光之门户」（自注入）+ 老玩家免遮档直通
 *
 * ── v4：把「免遮档」从"不显示遮罩"升级为"真直通"──────────────────────
 * v3 只是让遮罩不显示，但 playerModelScheduler / skyManager 仍按"等 WorldReadyGate
 * 就绪才放行"的让路策略扣住玩家的角色模型与 HDR 天空 → 免遮档后这段扣留直接暴露：
 * 实测二次进入自己角色被扣到 12.2s、天空 13s 还是灰渐变（首访有遮罩掩盖所以看不出）。
 * v4 增加 isFastEntry() 作为唯一判据来源，上述模块在直通模式下不再等闸门。
 *
 * 为什么自注入：index.html 已超 500 行（项目红线：大文件禁止追加），本次只在其中加
 * 1 行 <script>，遮罩的 CSS 与 DOM 全部在本模块生成（项目既有惯例：adminIssueRegistry.js /
 * mediaAgentDesc.js 同样自注入 UI）。附带收益：脚本位于 <canvas> 之后、旧 #loadingScreen
 * 之前，解析到时即绘制门户，不会先闪一下旧的黑色转圈屏。
 *
 * 设计稿：H:\创世虚拟世界crm制作文案宣传用\_loading_mask_preview.html 方案 A（全屏居中）
 *
 * 进度口径（两级，模块内单调不回退）：
 *   ① window.LoadingProgress 可见时 → 读 displayPct（真实「下载 0.7 + 渲染确认 0.3」口径）
 *   ② 否则（初始化早期尚无任务集）→ 合成爬升 min(SYNTH_CAP, elapsed/SYNTH_MS*SYNTH_CAP)
 *   注：LoadingProgress 隐藏时会把自身 displayPct 归零，故必须由本模块做单调钳制。
 *
 * 撤除判定（先到先撤；.lm-hide 淡出 FADE_MS 后 display:none）：
 *   ① WorldReadyGate.isReady() → 再等 READY_GRACE_MS（给延时加载的 HDR 天空留换装窗口）
 *   ② 仅当闸门缺失/异常时：LoadingProgress 完成一代（兜底二择）
 *   ③ 【2026-10-08 线上实测新增】画布已真实出画（renderer.info.render.frame 在推进）：
 *      ①/② 只保证"数据就绪"，不保证"画面已出"。renderer 是 alpha:false 的不透明画布，
 *      出第一帧之前按规范就是**纯黑**（body 底色在画布之下看不见）→ 两者脱钩时撤罩
 *      会直接露出纯黑，真机表现为"遮罩撤下后有一段黑屏，过一会儿世界才出来"。线上实测 WorldReadyGate
 *      的 12s 是纯计时兜底（撤罩时几何体仅 131/364、LoadingProgress 64%），慢网/弱机上
 *      world 甚至还没建好就已就绪 → 必须加这道"画面真的在出"的闸门。
 *   ④ 硬超时：画布已出画时 MAX_VISIBLE_MS；画布始终没出画则放宽到 MAX_VISIBLE_STALL_MS
 *      （宁可多盖一会儿品牌遮罩，也不让用户盯纯黑屏）
 *   ⑤ window.__WEBGL2_UNSUPPORTED（让位给 webgl2Guard 的全屏降级提示）
 *
 * ── v3：免遮档（老玩家刷新"零痕迹"）──────────────────────────────────
 * 需求：老玩家刷新时不要再看到任何遮罩，连一层过渡薄幕都不要。
 *
 * 判定：localStorage 有 ENTERED_KEY 标记 → 完全跳过遮罩；无标记 → 完整遮罩（首访不变）。
 * 标记只在【完整遮罩正常走完】时才写（reason=ready/timeout）；webgl2 不支持、
 * 手动 hide、传送失败等路径都不写（否则会把"根本进不去"的机器记成老玩家）。
 *
 * 免遮档行为：**整个流程不显示本模块的任何像素** —— #loadingMask 恒为 display:none、
 * phase 直接置 done、不加 body.lm-masking（游客提示条立即可用、零点击屏蔽）。
 * 判定必须在**注入 DOM 之前**（模块顶层同步执行）完成，否则脚本解析到 DOMContentLoaded
 * 之间会先闪一下完整遮罩（那几十~几百毫秒同样算"痕迹"）。
 * 模块仍照常启动、tick 仍挂着 → "跨世界传送到达"（旧 #loadingScreen 被置 display:flex）
 * 依旧能触发 show() 弹出完整品牌遮罩。
 *
 * 代价（产品已确认接受）：renderer 是 alpha:false 的**不透明**画布，上下文创建后、
 * 首绘之前按规范就是纯黑，而 body 底色在画布之下看不见 → 那 0.4~0.8s（真机实测，
 * 慢机 1~2s）会露出一段纯黑，与普通网页首屏一闪同级。
 * v2（commit 10ca3b59）曾用一层 pointer-events:none 的渐变薄幕盖住它，v3 按要求去掉
 * （"一点遮罩痕迹都不要留"）→ 这块只剩 index.html 的 body 品牌渐变，负责覆盖
 * "还没有 WebGL 上下文"的更早一瞬。若将来又想盖住，恢复方式见该 commit。
 *
 * 手动恢复完整遮罩：控制台执行 LoadingMask.resetEntered() 后刷新。
 *
 * 零侵入：不改 world.js / main.js / ui.js / loadingProgress.js，也不改 index.html 既有结构。
 * 唯一包装 = UI.hideLoadingScreen（原因见 _patchUIHide）。
 *
 * 诊断：window.LoadingMask._diag()
 */
(function () {
  'use strict';

  var CFG = {
    TICK_MS: 250,           // 驱动节拍（走 BgThrottle，页面后台自动冻结）
    SYNTH_MS: 9000,         // 合成进度爬升到上限所需时间
    SYNTH_CAP: 92,          // 合成进度上限（余量留给真实进度收尾）
    READY_GRACE_MS: 800,    // 就绪后再等，让延迟天空先换上，避免"遮罩一撤就灰天"
    /* 硬兜底（画布已出画时）。【v4 调整 15s→12.5s】
       worldReadyGate v2 修好分母后，"真实就绪"通常早于 12s；但在大模型（本次实测 62MB）
       较慢时会晚到 15~17s，若照旧等就绪反而比原来的 12s 兜底撤得更晚（实测 17.9s）。
       首访观感定调是"约 12 秒"，故把它当上限：就绪早就早撤，超过就按兜底撤。 */
    MAX_VISIBLE_MS: 12500,
    MAX_VISIBLE_STALL_MS: 30000, // 画布始终没出画时的兜底（防遮罩永久遮挡）
    MIN_FRAMES: 3,          // 认为"画布已出画"所需的最小帧数
    FADE_MS: 620            // 与 CSS transition 时长保持一致
  };

  // 「本机曾成功进入过世界」标记（localStorage）：决定本次走完整遮罩还是免遮档薄幕
  var ENTERED_KEY = 'genesis_entered_world';

  /* ---------- 样式（注入 <head>） ---------- */
  var CSS = [
    '#loadingScreen{display:none !important}',                    /* 旧黑色遮罩：永久隐藏，本模块接管 */
    '#loadingMask{position:fixed;inset:0;z-index:1200;display:flex;flex-direction:column;',
    'align-items:center;justify-content:center;text-align:center;padding:24px;box-sizing:border-box;',
    'font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#eef2ff;',
    'background:radial-gradient(70% 90% at 50% 108%,rgba(255,179,71,.16),transparent 62%),',
    'radial-gradient(90% 70% at 50% -12%,rgba(0,229,255,.16),transparent 60%),',
    'linear-gradient(180deg,#0A0E27 0%,#141836 100%);',
    'opacity:1;visibility:visible;transition:opacity .62s ease,visibility .62s ease}',
    '#loadingMask::before{content:"";position:absolute;inset:0;pointer-events:none;',
    'background-image:radial-gradient(rgba(139,146,168,.16) 1px,transparent 1px);background-size:22px 22px;',
    '-webkit-mask-image:radial-gradient(70% 70% at 50% 50%,#000 20%,transparent 78%);',
    'mask-image:radial-gradient(70% 70% at 50% 50%,#000 20%,transparent 78%)}',
    '#loadingMask>*{position:relative;z-index:2}',
    '#loadingMask.lm-hide{opacity:0;visibility:hidden}',
    '.lm-portal{position:relative;width:150px;height:150px;margin-bottom:6px;display:flex;align-items:center;justify-content:center}',
    '.lm-ring{position:absolute;border-radius:50%;border:2px solid transparent}',
    '.lm-r1{inset:0;border-top-color:#00E5FF;border-right-color:rgba(0,229,255,.25);animation:lm-spin 2.6s linear infinite}',
    '.lm-r2{inset:16px;border-bottom-color:#FFB347;border-left-color:rgba(255,179,71,.25);animation:lm-spin 3.6s linear infinite reverse}',
    '.lm-r3{inset:32px;border-top-color:rgba(102,240,255,.7);animation:lm-spin 1.8s linear infinite}',
    '.lm-core{width:52px;height:52px;border-radius:50%;',
    'background:radial-gradient(circle,#fff 0%,#FFD699 34%,rgba(255,179,71,.35) 62%,transparent 74%);',
    'box-shadow:0 0 34px rgba(255,179,71,.7),0 0 70px rgba(0,229,255,.25);animation:lm-pulse 2.4s ease-in-out infinite}',
    '@keyframes lm-spin{to{transform:rotate(360deg)}}',
    '@keyframes lm-pulse{0%,100%{transform:scale(1);opacity:.92}50%{transform:scale(1.14);opacity:1}}',
    '.lm-brand{font-size:15px;font-weight:700;letter-spacing:.14em;color:#8B92A8;margin-bottom:16px;text-transform:uppercase}',
    '.lm-brand b{color:#fff;font-weight:800}',
    '.lm-title{font-size:26px;font-weight:800;letter-spacing:.03em;margin:0 0 8px;color:#eef2ff}',
    '.lm-title em{font-style:normal;color:#00E5FF}',
    '.lm-tip{color:#8B92A8;font-size:13.5px;margin:0 0 26px;letter-spacing:.02em}',
    '.lm-bar{width:280px;max-width:74%;height:4px;border-radius:99px;background:rgba(139,146,168,.2);overflow:hidden}',
    '.lm-bar>i{display:block;height:100%;width:0;border-radius:99px;',
    'background:linear-gradient(90deg,#00E5FF,#66F0FF 70%,#FFB347);box-shadow:0 0 12px rgba(0,229,255,.6);transition:width .3s ease}',
    '.lm-pct{margin-top:12px;font-size:12.5px;color:#8B92A8;font-variant-numeric:tabular-nums;letter-spacing:.06em}',
    '.lm-pct b{color:#66F0FF;font-weight:600}',
    '.lm-languages{display:flex;gap:4px;flex:none;margin-top:24px;padding:4px;border-radius:24px;',
    'background:#090e24aa;border:1px solid #87cdef4d}',
    '.lm-languages button{cursor:pointer;min-width:84px;padding:0 14px;height:38px;border:0;border-radius:20px;',
    'font:600 14px/1 system-ui,sans-serif;background:transparent;color:#c9d6ec;touch-action:manipulation}',
    '.lm-languages button:hover{background:#ffffff12;color:white}',
    '.lm-languages button[aria-pressed=true]{background:#79efff;color:#0b2033}',
    '.lm-languages button:focus-visible{outline:2px solid #ffcc80;outline-offset:2px}',
    '@media (max-height:460px){#loadingMask{padding:8px}.lm-languages{margin-top:10px}.lm-portal{display:none}}',
    /* 遮罩期间隐藏游客提示条：它由 main.js 创建、z-index:3000，会浮在品牌遮罩之上，
       而遮罩本身就屏蔽点击 → 上面的「登录/注册」按钮看得见却点不动（观感差） */
    'body.lm-masking #guestBanner{display:none !important}',
    '@media (max-width:768px){.lm-portal{width:104px;height:104px}.lm-core{width:36px;height:36px}',
    '.lm-title{font-size:20px}.lm-tip{font-size:12px;margin-bottom:18px}.lm-bar{width:78%;max-width:78%}}'
  ].join('');

  // 语言包尚未返回时，首帧也使用玩家语言。缺键时保留同语言文案。
  var fallback = {
    loadTitle: ['正在开启你的', 'Opening your'],
    loadTitleEm: ['世界', 'world'],
    loadTip: ['首次进入需要加载场景资源，稍等几秒', 'Your first visit may take a few seconds.'],
    loadBuilding: ['正在构建世界', 'Building your world']
  };
  var HTML = '<div class="lm-portal">' +
      '<span class="lm-ring lm-r1"></span><span class="lm-ring lm-r2"></span>' +
      '<span class="lm-ring lm-r3"></span><span class="lm-core"></span>' +
    '</div>' +
    '<div class="lm-brand">GENESIS · <b>创世</b></div>' +
    '<h3 class="lm-title"><span data-lm="loadTitle"></span><em data-lm="loadTitleEm"></em></h3>' +
    '<p class="lm-tip" data-lm="loadTip"></p>' +
    '<div class="lm-bar"><i></i></div>' +
    '<div class="lm-pct" role="status"><span data-lm="loadBuilding"></span> · <b>0%</b></div>' +
    '<div class="lm-languages" role="group" aria-label="语言 / Language">' +
      '<button type="button" lang="zh-CN">中文</button><button type="button" lang="en-US">English</button>' +
    '</div>';

  var el = null, barEl = null, pctEl = null, legacyEl = null;
  var phase = 'idle';        // idle | running | fading | done
  /* 免遮档判定必须在**注入 DOM 之前**（模块顶层同步执行）完成：否则脚本解析到
     DOMContentLoaded 之间会先闪一下完整遮罩，那几十~几百毫秒同样是"痕迹"。
     full = 完整遮罩（首访）| skip = 免遮档（本机曾进过世界，全程不显示任何像素） */
  var mode = _hasEntered() ? 'skip' : 'full';
  var lastReason = null;     // ready | timeout | webgl2 | manual
  var pct = 0;
  var startedAt = 0, readyAt = 0;
  var fadeTimer = null, uiHidePatched = false;
  var choice = null;

  function _injectStyle() {
    if (document.getElementById('loadingMaskStyle')) return;
    var s = document.createElement('style');
    s.id = 'loadingMaskStyle';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function _buildDom() {
    if (el) return;
    el = document.createElement('div');
    el.id = 'loadingMask';
    // 免遮档（老玩家刷新）：连"解析到 DOMContentLoaded 之间闪一下"都不要——建好即为隐藏。
    // 同一个 task 内 appendChild + 置 display:none，浏览器不会渲染中间态。
    if (mode === 'skip') el.style.display = 'none';
    el.innerHTML = HTML;
    var i18n = window.i18n;
    document.documentElement.lang = i18n?.getCurrentLocale() || 'zh-CN';
    _renderLanguage();
    if (i18n) {
      i18n.onLocaleChange(_renderLanguage);
      el.querySelector('.lm-languages').addEventListener('click', _chooseLanguage);
    } else {
      el.querySelector('.lm-languages').remove();
    }
    (document.body || document.documentElement).appendChild(el);
    barEl = el.querySelector('.lm-bar > i');
    pctEl = el.querySelector('.lm-pct b');
  }

  // 初始化结束时 main.js 会调 UI.hideLoadingScreen() 立刻撤遮罩 —— 而那正是
  // 「灰天 + 蓝方块」露出来的时刻，与本遮罩目的相悖。保护期内吞掉该调用，
  // 真正撤下由 _finish() 决定；phase='done' 之后行为与原来完全一致（可逆）。
  function _patchUIHide() {
    if (uiHidePatched) return;
    if (!window.UI || typeof window.UI.hideLoadingScreen !== 'function') return;
    var orig = window.UI.hideLoadingScreen;
    window.UI.hideLoadingScreen = function () {
      if (phase !== 'done') return;
      return orig.apply(this, arguments);
    };
    uiHidePatched = true;
  }

  function _renderLanguage() {
    var i18n = window.i18n;
    var locale = choice?.lang || i18n?.getCurrentLocale() || 'zh-CN';
    var english = locale === 'en-US';
    el.lang = locale;
    for (var node of el.querySelectorAll('[data-lm]')) {
      var key = 'world.' + node.dataset.lm;
      var text = i18n?.initialized && !choice ? i18n.t(key) : key;
      if (text === key) text = fallback[node.dataset.lm][english ? 1 : 0];
      node.textContent = text + (english && key === 'world.loadTitle' ? ' ' : '');
    }
    for (var button of el.querySelectorAll('.lm-languages button')) {
      button.setAttribute('aria-pressed', String(button.lang === locale));
    }
  }

  async function _chooseLanguage(event) {
    var button = event.target.closest('button');
    if (!button) return;
    // 首屏已可点击时，后面的脚本可能还没开始初始化。先启动同步，让本次选择优先。
    var request = choice = { lang: button.lang };
    _renderLanguage();
    window.i18n.init();
    var ok = await window.i18n.setLocaleLocal(request.lang);
    if (choice !== request) return;
    choice = null;
    _renderLanguage();
    if (!ok) el.querySelector('.lm-tip').textContent = el.lang === 'en-US'
      ? 'Could not switch languages. Please try again.' : '语言切换失败，请重试。';
  }

  // 【黑屏硬保险】撤罩前主动同步渲染一帧。
  // 为什么需要：`alpha:false` 的 opaque 画布在"从未绘制"或"drawingBuffer 被重新分配
  // （setSize/窗口 resize）后还没重画"时，按规范就是**纯黑**——而 world.js 的绘制在
  // animate() 的最末尾，主线程被加载阻塞时可能长时间跑不到那里。此处直接借渲染器画一帧，
  // 代价=一帧渲染量（与 animate 同款操作），收益=保证遮罩移开的那一刻画布一定有内容。
  function _forceRenderOnce() {
    try {
      var gw = window.gameWorld;
      if (gw && gw.renderer && gw.scene && gw.camera) gw.renderer.render(gw.scene, gw.camera);
    } catch (e) { /* 上下文丢失等情况下忽略：至少不会影响遮罩撤除 */ }
  }

  // 遮罩期间给 body 打标记（CSS 用它隐藏游客提示条，见上面的 body.lm-masking 规则）
  function _maskingClass(on) {
    try { document.body.classList[on ? 'add' : 'remove']('lm-masking'); } catch (e) { /* ignore */ }
  }

  /* ---------- 「本机曾成功进入过世界」标记 ----------
     读不到/写不进去（隐私模式、存储被禁用、跨域 iframe）一律按"没有"处理 → 走完整遮罩，
     也就是永远退回到最安全的那条路径。 */
  function _hasEntered() {
    try { return localStorage.getItem(ENTERED_KEY) === '1'; } catch (e) { return false; }
  }
  function _markEntered() {
    try { localStorage.setItem(ENTERED_KEY, '1'); } catch (e) { /* ignore */ }
  }
  function _clearEntered() {
    try { localStorage.removeItem(ENTERED_KEY); } catch (e) { /* ignore */ }
  }

  function _setPct(v) {
    if (typeof v !== 'number' || !isFinite(v)) return;
    pct = Math.max(pct, Math.min(100, v));   // 单调不回退
  }

  function _render() {
    if (barEl) barEl.style.width = pct.toFixed(1) + '%';
    if (pctEl) pctEl.textContent = Math.round(pct) + '%';
  }

  function _realPct() {
    try {
      var lp = window.LoadingProgress;
      if (!lp || typeof lp._diag !== 'function') return null;
      var d = lp._diag();
      if (!d || !d.visible) return null;
      return typeof d.displayPct === 'number' ? d.displayPct : null;
    } catch (e) { return null; }
  }

  function _frames() {
    try {
      var gw = window.gameWorld;
      if (!gw || !gw.renderer || !gw.renderer.info || !gw.renderer.info.render) return null;
      return gw.renderer.info.render.frame | 0;
    } catch (e) { return null; }
  }

  // 画布是否"真的在出画"：帧号与上一 tick 相比在推进且已出过若干帧。
  // 为什么必须有这道闸门：body 底色 #000，而 WebGL 画布在渲染器出第一帧前是透明的，
  // 撤罩时若画布尚无内容 → 用户看到纯黑（线上实测的"撤罩后一段黑屏"就是这个）。
  // 注意：主线程被加载阻塞时 tick 本身也不执行，恢复后帧号会一次性跳大 → 仍判为在出画，
  // 这正是想要的语义（阻塞期结束、画面已恢复）。
  var _lastFrames = -1;
  var _aliveSeen = false;

  // 旧 #loadingScreen 的 inline display 上一次看到的值（用于「边沿触发」）。
  // 为什么必须记录上一次：见 _tick 里的说明——只看当前值会让信号被反复消费，
  // 造成 done → show() → running → done 的死循环。
  var _lastLegacyDisp = null;

  function _renderAlive() {
    var f = _frames();
    if (f == null) return false;
    var alive = _lastFrames >= 0 && f > _lastFrames && f >= CFG.MIN_FRAMES;
    if (alive) _aliveSeen = true;
    _lastFrames = f;
    return alive;
  }

  function _gateReady() {
    var gate = window.WorldReadyGate;
    if (gate && typeof gate.isReady === 'function') {
      try { return !!gate.isReady(); } catch (e) { return false; }
    }
    try { return ((window.LoadingProgress._diag() || {}).completedGens || 0) >= 1; }
    catch (e) { return false; }
  }

  function _finish(reason) {
    if (phase !== 'running') return;
    phase = 'fading';
    lastReason = reason;
    _forceRenderOnce();       // 淡出开始前先保证画布有内容（否则淡出过程就是看着它变黑）
    if (el) el.classList.add('lm-hide');
    console.log('[LoadingMask] 撤下遮罩 reason=' + reason +
      ' t=' + Math.round(performance.now()) + 'ms pct=' + Math.round(pct) + '%' +
      ' frames=' + _lastFrames);
    fadeTimer = setTimeout(function () {
      fadeTimer = null;
      _forceRenderOnce();     // 真正 display:none 之前再补一帧，杜绝"撤罩即纯黑"
      if (el) el.style.display = 'none';
      _maskingClass(false);   // 淡出结束才恢复游客提示条
      // 只有完整遮罩"正常走完"才认定本机进过世界：webgl2 不支持 / 手动 hide / 传送失败都不算，
      // 否则会把"根本进不去世界"的机器记成老玩家，下次直接免掉全部保护。
      if (lastReason === 'ready' || lastReason === 'timeout') _markEntered();
      phase = 'done';
    }, CFG.FADE_MS);
  }

  // 外部强制关闭（showLoginScreen 直接 display:none）→ 本模块安静收工
  function _hardStop() {
    if (fadeTimer) { clearTimeout(fadeTimer); fadeTimer = null; }
    if (el) el.classList.remove('lm-hide');
    _maskingClass(false);
    phase = 'done';
  }

  function _tick() {
    if (!el) return;

    // 旧 #loadingScreen 的 inline display 是外部意图信号：
    //   'flex' = handleTeleportArrival（传送到达）→ 重新启用；'none' = showLoginScreen → 收工
    //
    // 【必须边沿触发 + 消费信号】原实现只看当前值：
    //   display 一旦被外部设成 'flex'，_finish 后 phase='done' 的那一 tick 又看到 'flex'
    //   → 再次 show() → phase 回到 'running' → 就绪 → _finish('ready') → 'done' → 又 show()，
    //   形成死循环（线上实测每 1.75 秒撤一次罩、无限刷屏）。
    //   更糟的是 show() 会给 body 加 .lm-masking，CSS 里 `body.lm-masking #guestBanner`
    //   会把顶部游客提示条反复隐藏。
    //   而 UI.hideLoadingScreen 又被 _patchUIHide 拦住（phase !== 'done' 直接 return），
    //   没法把这个信号复位 → 永远出不来。
    //   现在：只在「值发生变化」时响应一次，并把该信号消费掉（置回 ''）。
    var legacyDisp = legacyEl ? legacyEl.style.display : '';
    if (legacyDisp !== _lastLegacyDisp) {
      _lastLegacyDisp = legacyDisp;
      if (legacyDisp === 'flex' && phase === 'done') {
        if (legacyEl) legacyEl.style.display = '';   // 消费信号，避免下一 tick 再触发
        _lastLegacyDisp = '';
        show();
      } else if (legacyDisp === 'none' && phase === 'running') {
        _hardStop();
      }
    }
    if (phase !== 'running') return;

    var elapsed = Date.now() - startedAt;
    var real = _realPct();
    if (real != null) _setPct(real);
    else _setPct(Math.min(CFG.SYNTH_CAP, (elapsed / CFG.SYNTH_MS) * CFG.SYNTH_CAP));
    _render();

    if (window.__WEBGL2_UNSUPPORTED) { _finish('webgl2'); return; }

    var alive = _renderAlive();   // 每 tick 只探一次（内部推进 _lastFrames）
    /* 【v4 修正】门槛用「出画过」的锁存态而非"本 tick 帧号在推进"：
       主线程被大模型解析长时间占用时 tick 会被饿死，恢复后的那一次 tick 里
       alive 与上次 tick 的帧号差可能被判成"没在出画"，于是硬上限被误放宽到 30s
       （实测首访撤罩被拖到 17.9s，比改前的 12s 兜底还晚）。既然已经出过画，
       撤罩前 _forceRenderOnce() 还会再补一帧，露纯黑的窗口不存在。 */
    var drawn = alive || _aliveSeen;

    if (_gateReady()) {
      if (!readyAt) readyAt = Date.now();
      // 就绪 + 画面已真的在出（否则会把纯黑露出来）→ 再等宽限期后撤
      if (drawn && Date.now() - readyAt >= CFG.READY_GRACE_MS) { _finish('ready'); return; }
    }
    // 硬兜底：画布从未出过画时放宽（宁可多盖一会儿，也不让用户盯纯黑屏）
    if (elapsed >= (drawn ? CFG.MAX_VISIBLE_MS : CFG.MAX_VISIBLE_STALL_MS)) _finish('timeout');
  }

  function show() {
    if (!el) return;
    if (fadeTimer) { clearTimeout(fadeTimer); fadeTimer = null; }
    // 免遮档档位被外部要求显示遮罩时（跨世界传送到达：旧 #loadingScreen 被置 display:flex，
    // 那一刻确实要加载目标世界资源）→ 由"隐藏"转为弹出完整品牌遮罩。
    mode = 'full';
    el.classList.remove('lm-hide');
    el.style.display = 'flex';
    _maskingClass(true);
    phase = 'running';
    pct = 0; startedAt = Date.now(); readyAt = 0;
    _render();
  }

  function hide() {
    if (phase === 'running') _finish('manual');
    else _hardStop();
  }

  function _start() {
    if (!el) return;                 // 未注入成功则静默停用
    _patchUIHide();
    legacyEl = document.getElementById('loadingScreen');

    // mode 已在模块顶层按 localStorage 判定（必须在注入 DOM 之前，见变量声明处说明）。
    // 免遮档：全程不显示任何像素、phase 直接 done；tick 仍照常挂 → "跨世界传送到达 →
    // 旧 #loadingScreen 置 flex → show()" 的联动依然有效。
    if (mode === 'skip') {
      el.style.display = 'none';     // 双保险：_buildDom() 已置过，这里再确保一次
      phase = 'done';
    } else {
      _maskingClass(true);           // 只有完整遮罩才隐藏游客提示条
      phase = 'running';
      startedAt = Date.now();
    }

    _render();
    var tickFn = function () { try { _tick(); } catch (e) { /* 遮罩绝不影响主流程 */ } };
    if (window.BgThrottle) window.BgThrottle.every('loadingMask.tick', CFG.TICK_MS, tickFn);
    else setInterval(tickFn, CFG.TICK_MS);
  }

  window.LoadingMask = {
    show: show,
    hide: hide,
    /* 【v4】本次是否为「免遮档直通」进入（老玩家刷新 / 本机有缓存）。
       其它模块（playerModelScheduler / skyManager）用它决定还要不要「等就绪闸门才放行」：
       有遮罩时让路是为了别和场景抢资源；没遮罩时这段等待会直接暴露成「进了世界但角色/天空
       半天不出来」，所以直通模式必须一进来就开始拉。
       跨世界传送到达时 show() 会把 mode 改回 'full'，这里随之为 false（恢复让路）。 */
    isFastEntry: function () { return mode === 'skip'; },
    isVisible: function () { return phase === 'running' || phase === 'fading'; },
    setProgress: function (v) { _setPct(v); _render(); },
    // 手动恢复完整遮罩（清掉"曾进过世界"标记，下次刷新生效）：线上若出现"免遮档但加载很慢"
    // 的情况，控制台执行 LoadingMask.resetEntered() 即可回到首访行为。
    resetEntered: function () { _clearEntered(); return true; },
    _diag: function () {
      return {
        phase: phase, mode: mode, entered: _hasEntered(),
        pct: pct, lastReason: lastReason,
        elapsedMs: startedAt ? Date.now() - startedAt : 0,
        readyAt: readyAt || null, uiHidePatched: uiHidePatched,
        frames: _lastFrames, canvasDrewFrames: _aliveSeen   // 画布是否已真实出画（排查"撤罩后黑屏"用）
      };
    }
  };

  // —— 立即注入：此刻 #loadingScreen 尚未被解析，旧黑屏一帧都不会出现 ——
  _injectStyle();
  _buildDom();

  // —— 驱动循环在 DOMContentLoaded 启动：那时 BgThrottle / LoadingProgress / WorldReadyGate
  //    已全部就绪，且早于 main.js 的 window.load 初始化（包装 UI.hideLoadingScreen 才来得及）——
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _start);
  } else {
    _start();
  }
})();
