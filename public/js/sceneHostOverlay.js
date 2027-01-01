/**
 * sceneHostOverlay.js — 主世界「创世门 → AI 场景」页内覆盖宿主
 *
 * 做一件事：点场景门时在当前页盖一层全屏同源 iframe（/play/<slug>?embed=1），
 * 并把主世界渲染循环暂停；场景页退出（返回按钮 / Esc 二次确认 / 错误页返回）时
 * 移除 iframe、恢复主世界渲染。主世界页面从未卸载，所以退出天然回到原位、登录态不断。
 *
 * 为什么是同源 iframe 而不是直接把 playShell 搬进主世界：
 *   - playShell 绑死 play.html 的 DOM（登录层/背包/个人中心/HUD），搬进来要复制一大坨；
 *   - 同源 iframe 与主世界共享 localStorage（单点登录换票直接可用），
 *     而 iframe 里再嵌的 /scenes/<slug>/ 仍然走 sandbox（不带 allow-same-origin）。
 * 安全：只接受来自本 overlay iframe 的 exit 消息，不解析任何别的 postMessage。
 */
(function () {
  'use strict';

  var OVERLAY_ID = 'scene-host-overlay';
  var SLUG_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
  var _frame = null;
  var _slug = null;
  var _onPopState = null;
  var _onMessage = null;

  function world() { return window.gameWorld || null; }

  function pauseWorld() {
    try {
      var w = world();
      if (w && typeof w.pause === 'function') w.pause();
    } catch (e) { /* 主世界暂停失败不应挡住进场景 */ }
  }

  function resumeWorld() {
    try {
      var w = world();
      if (w && typeof w.resume === 'function') w.resume();
    } catch (e) { /* ignore */ }
  }

  function teardownDom() {
    if (_onMessage) { window.removeEventListener('message', _onMessage); _onMessage = null; }
    if (_onPopState) { window.removeEventListener('popstate', _onPopState); _onPopState = null; }
    if (_frame) {
      try { _frame.src = 'about:blank'; } catch (e) { /* ignore */ }
      try { if (_frame.parentNode) _frame.parentNode.removeChild(_frame); } catch (e) { /* ignore */ }
      _frame = null;
    }
    _slug = null;
    window.__sceneOverlayOpen = false;
    resumeWorld();
  }

  /**
   * 关闭覆盖层。
   * @param {boolean} userOrBack true = 已在历史里（后退/程序关闭），不再动 history
   */
  function closeSceneOverlay(alreadyPopped) {
    if (!_frame) { resumeWorld(); return; }
    teardownDom();
    if (!alreadyPopped) {
      try {
        // ⚠️ 不能用 history.back()：同源 iframe 的导航也会进 joint session history，
        // back() 可能退到 iframe 的条目而不是我们 push 的那条（实测哈希清不掉）。
        // 直接 replaceState 清掉 #scene= 与 state，退出后地址栏干净。
        if (location.hash.indexOf('#scene=') === 0) {
          history.replaceState(null, '', location.pathname + location.search);
        } else if (history.state && history.state.sceneOverlay) {
          history.replaceState(null, '', location.href);
        }
      } catch (e) { /* ignore */ }
    }
  }

  /**
   * 打开场景覆盖层（由 player.js 的场景门分支调用）
   * @param {string} slug
   * @param {{portalId?:*, name?:string}} opts
   */
  function openSceneOverlay(slug, opts) {
    slug = String(slug || '');
    if (!SLUG_RE.test(slug)) {
      console.warn('[sceneHostOverlay] 非法场景 slug:', slug);
      return false;
    }
    if (_frame) closeSceneOverlay(false);

    var f = document.createElement('iframe');
    f.id = OVERLAY_ID;
    f.title = (opts && opts.name) ? PlayerText.content('scene', String(opts.name)) : (PlayerText.locale() === 'en-US' ? 'AI scene: ' : 'AI 场景: ') + slug;
    f.setAttribute('allow', 'fullscreen; pointer-lock; autoplay');
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483000;background:#0b0e14;display:block;';
    f.src = '/play/' + encodeURIComponent(slug) + '?embed=1';
    document.body.appendChild(f);

    _frame = f;
    _slug = slug;
    window.__sceneOverlayOpen = true;
    pauseWorld();

    _onMessage = function (ev) {
      if (!_frame || ev.source !== _frame.contentWindow) return;
      var d = ev.data;
      if (!d || typeof d !== 'object' || d.__genesisHost !== 1) return;
      if (d.kind === 'locale' && ev.origin === location.origin && d.locale !== PlayerText.locale()) {
        window.i18n.setLocaleLocal(d.locale, { persist: false });
      }
      if (d.kind !== 'exit') return;
      closeSceneOverlay(false);
    };
    window.addEventListener('message', _onMessage);

    _onPopState = function () {
      if (!_frame) return;
      // 后退键 / history.back()：关闭覆盖层，主世界保留原位
      closeSceneOverlay(true);
    };
    window.addEventListener('popstate', _onPopState);

    try { history.pushState({ sceneOverlay: slug }, '', '#scene=' + encodeURIComponent(slug)); } catch (e) { /* ignore */ }
    return true;
  }

  window.openSceneOverlay = openSceneOverlay;
  window.closeSceneOverlay = closeSceneOverlay;
})();
