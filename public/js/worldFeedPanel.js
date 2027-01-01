/**
 * 世界动态字幕（World Feed Panel）2026-12-14
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * 左侧「半隐藏」字幕：静止态**无背景、无边框、无标题**，只有 6 行淡字浮在画面上；
 * 鼠标移入（触屏点一下）才显形：淡背景 + 淡边框 + 标题 + 计数 + 统计 + 滚动条。
 *
 * 数据：GET /api/world/feed（最近 20 条，按条数取，不看时间）
 *      GET /api/world/feed/summary（在线数 / 累计社会证明，10s 缓存）
 *
 * 设计红线（改之前先读 `_规划_世界动态流水_20261214.md` 四之一）：
 *   - 单行省略不换行：换行会让高度不可控，破坏「6 行字幕」的形态
 *   - 静止态不接滚轮：滚轮直接穿透去转视角，不拦截
 *   - 只做「新行淡入」一个动画，不做滑动/计数跳动/呼吸光
 *   - 文字可读性靠 text-shadow 不靠背景片（加片在雪地/白天空会显形为灰块）
 *   - 全部 textContent，绝不用 innerHTML（发言是不可信输入）
 *   - 位置/尺寸由后台 UI 控件管理写入，本文件只给兜底
 */
(function () {
  'use strict';

  const POLL_MS = 15000;          // 轮询周期
  const MAX_ITEMS = 20;           // 列表硬上限（后端默认也是 20）
  const IDLE_ROWS = 6;            // 静止态渲染行数（120px = 6 × 20px）
  const FETCH_TIMEOUT_MS = 8000;

  let panel = null;
  let bodyEl = null;
  let headCountEl = null;
  let lifeEl = null;
  let onlyBtn = null;

  let cursorChat = 0;
  let cursorEvent = 0;
  let items = [];
  let timer = null;
  let inFlight = false;
  let started = false;
  let onlyAI = false;
  let expanded = false;
  const openKeys = new Set();     // 已展开全文的行 key（轮询重建 DOM 后要恢复）
  let summary = null;

  // ==================== 样式（全部锁在 #world-feed-panel 下）====================

  function injectStyle() {
    if (document.getElementById('wfp-style')) return;
    const style = document.createElement('style');
    style.id = 'wfp-style';
    style.textContent = `
#world-feed-panel {
  position: fixed; left: 12px; top: 80px; width: 220px; height: 140px;
  z-index: 900;
  display: flex; flex-direction: column;
  overflow: hidden;
  font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  font-size: 12px; line-height: 20px;
  color: #fff;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  transition: background 180ms ease, border-color 180ms ease;
  pointer-events: auto;
  user-select: none;
}
#world-feed-panel:hover,
#world-feed-panel.wfp-open {
  background: rgba(6, 10, 14, .44);
  border-color: rgba(0, 204, 255, .16);
  /* 238 = head 20 + 列表 10 行 × 20 + meta 18。高度必须是行高的整数倍，
     否则滚动时顶部/底部会露出「被切一半的一行」，看着像布局坏了。 */
  height: 238px !important;
}
#world-feed-panel .wfp-head {
  display: none; flex: none;
  height: 20px; align-items: center; justify-content: space-between;
  padding: 0 10px;
  font-size: 11px; color: rgba(255, 255, 255, .55);
}
#world-feed-panel:hover .wfp-head,
#world-feed-panel.wfp-open .wfp-head { display: flex; }
#world-feed-panel .wfp-count { font-family: ui-monospace, "Courier New", monospace; }
#world-feed-panel .wfp-count .wfp-ai-n { color: #7fe6ff; }
#world-feed-panel .wfp-body {
  flex: 1; min-height: 0;
  overflow: hidden;
  padding: 0;                    /* 不要 padding：会占掉行高，导致可视区不是 20 的整数倍 */
  display: flex; flex-direction: column;
  /* 不用 justify-content: flex-end —— 溢出时它会把首行顶到可视区外被裁掉，
     而且让 overflow 滚动无法回到顶部。静止态只渲染最后 6 行（JS 裁剪），天然贴底。 */
}
#world-feed-panel:hover .wfp-body,
#world-feed-panel.wfp-open .wfp-body {
  overflow-y: auto;
  /* 不显示任何滚动条（2026-12-14 用户要求「滚动条也去掉」）：
     静止态曾因 ui_controls.style_config 里的 overflowY:auto 被写成面板内联样式，
     面板溢出 1px 就冒出 Windows 原生滚动条，非常显眼。现在：
       ① style_config 只留 maxHeight，overflow 一律由 CSS 管；
       ② 显形态仍然可滚，但滚动条隐藏（滚轮/触控板照常有效）。 */
  scrollbar-width: none;              /* Firefox */
  -ms-overflow-style: none;           /* 旧 Edge */
}
#world-feed-panel .wfp-body::-webkit-scrollbar { width: 0; height: 0; }   /* Chromium: 彻底不占位 */


#world-feed-panel .wfp-row {
  flex: none; height: 20px;
  display: flex; align-items: center; gap: 5px;
  padding: 0 8px;
}
#world-feed-panel .wfp-row.wfp-row-open {
  /* 展开全文：该行改成多行，其余行保持单行不动（05 行头部保持对齐感） */
  height: auto; min-height: 20px;
  align-items: flex-start;
  padding-top: 2px; padding-bottom: 3px;
}
#world-feed-panel .wfp-row.wfp-row-open .wfp-t { line-height: 20px; }
#world-feed-panel .wfp-row.wfp-row-open .wfp-n { line-height: 20px; }
#world-feed-panel .wfp-row.wfp-row-open .wfp-m {
  white-space: normal;
  word-break: break-word;
  line-height: 1.55;
  padding-top: 1px;
}
/* 有展开行时面板临时撑高到 70vh（仍可滚），否则多行文本会被 238px 裁掉 */
#world-feed-panel.wfp-any-open:hover,
#world-feed-panel.wfp-any-open.wfp-open { height: auto !important; max-height: 70vh; }
#world-feed-panel .wfp-row { cursor: pointer; }

#world-feed-panel .wfp-row.wfp-new { animation: wfp-in 140ms ease-out; }
@keyframes wfp-in { from { opacity: 0; } to { opacity: 1; } }

#world-feed-panel .wfp-row > span {
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  /* 四向描边 + 柔和扩散。实测（2026-12-14）：半透明白字 + 单向阴影在浅灰蓝天空上
     会糊成一片灰；四向描边是视频字幕的做法，任何背景都立得住，且不需要背景片。 */
  text-shadow:
    0 1px 0 rgba(0, 0, 0, .74), 0 -1px 0 rgba(0, 0, 0, .74),
    1px 0 0 rgba(0, 0, 0, .74), -1px 0 0 rgba(0, 0, 0, .74),
    0 0 6px rgba(0, 0, 0, .40);
}
#world-feed-panel:hover .wfp-row > span,
#world-feed-panel.wfp-open .wfp-row > span { text-shadow: none; }

#world-feed-panel .wfp-t {
  flex: none; width: 40px;
  font-size: 11px; font-family: ui-monospace, "Courier New", monospace;
  color: rgba(255, 255, 255, .68);
}
#world-feed-panel:hover .wfp-t,
#world-feed-panel.wfp-open .wfp-t { color: rgba(255, 255, 255, .32); }

#world-feed-panel .wfp-n { flex: none; width: 58px; color: rgba(255, 255, 255, .97); }
#world-feed-panel .wfp-n.wfp-agent { color: #c8f2ff; }
#world-feed-panel:hover .wfp-n.wfp-agent,
#world-feed-panel.wfp-open .wfp-n.wfp-agent { color: #7fe6ff; }

#world-feed-panel .wfp-m { flex: 1; min-width: 0; color: rgba(255, 255, 255, .90); }
#world-feed-panel:hover .wfp-m,
#world-feed-panel.wfp-open .wfp-m { color: rgba(255, 255, 255, .86); }

#world-feed-panel .wfp-row.wfp-event .wfp-t { color: rgba(255, 255, 255, .42); }
#world-feed-panel .wfp-row.wfp-event .wfp-n,
#world-feed-panel .wfp-row.wfp-event .wfp-m { color: rgba(255, 255, 255, .66); }
#world-feed-panel .wfp-row.wfp-build .wfp-n { color: rgba(255, 210, 120, .85); }
#world-feed-panel:hover .wfp-row.wfp-build .wfp-n,
#world-feed-panel.wfp-open .wfp-row.wfp-build .wfp-n { color: rgba(255, 193, 7, .70); }

#world-feed-panel .wfp-meta {
  flex: none; height: 18px; box-sizing: border-box;
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 8px;
  font-size: 11px; color: rgba(255, 255, 255, .32);
  text-shadow: 0 1px 3px rgba(0, 0, 0, .85);
}
#world-feed-panel:hover .wfp-meta,
#world-feed-panel.wfp-open .wfp-meta {
  text-shadow: none;
  border-top: 1px solid rgba(0, 204, 255, .10);
  color: rgba(255, 255, 255, .38);
}
#world-feed-panel .wfp-onlyai {
  display: none;
  border: none; background: none; padding: 0;
  font-size: 11px; font-family: inherit; cursor: pointer;
  color: rgba(0, 204, 255, .70);
}
#world-feed-panel:hover .wfp-onlyai,
#world-feed-panel.wfp-open .wfp-onlyai { display: block; }
#world-feed-panel .wfp-onlyai.wfp-on { color: #7fe6ff; }

@media (max-width: 768px) {
  #world-feed-panel { left: 8px; top: 72px; width: 180px; height: 96px; font-size: 11px; line-height: 20px; }
  #world-feed-panel:hover, #world-feed-panel.wfp-open { height: 118px !important; background: rgba(6, 10, 14, .72); }
  #world-feed-panel .wfp-t { width: 36px; font-size: 11px; }
  #world-feed-panel .wfp-n { width: 52px; }
  #world-feed-panel .wfp-row { height: 20px; padding: 0 6px; }
}
`;
    document.head.appendChild(style);
  }

  // ==================== DOM ====================

  function ensureUI() {
    if (panel) return true;
    if (!document.body) return false;
    injectStyle();

    panel = document.createElement('div');
    panel.id = 'world-feed-panel';

    const head = document.createElement('div');
    head.className = 'wfp-head';
    const title = document.createElement('span');
    PlayerText.bind(title, '世界动态');
    headCountEl = document.createElement('span');
    headCountEl.className = 'wfp-count';
    head.appendChild(title);
    head.appendChild(headCountEl);

    bodyEl = document.createElement('div');
    bodyEl.className = 'wfp-body';

    const meta = document.createElement('div');
    meta.className = 'wfp-meta';
    lifeEl = document.createElement('span');
    lifeEl.className = 'wfp-life';
    onlyBtn = document.createElement('button');
    onlyBtn.className = 'wfp-onlyai';
    onlyBtn.type = 'button';
    PlayerText.bind(onlyBtn, '仅 AI');
    onlyBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      onlyAI = !onlyAI;
      onlyBtn.classList.toggle('wfp-on', onlyAI);
      render(true);
    });
    meta.appendChild(lifeEl);
    meta.appendChild(onlyBtn);

    panel.appendChild(head);
    panel.appendChild(bodyEl);
    panel.appendChild(meta);

    // 点击行为（2026-12-14 加：长消息只能看省略号，用户反馈「没法看」）：
    //   点某一行 → 就地展开/收起全文（不弹浮层，内容就在原处，最直观）
    //   点空白 → 触屏切显形
    panel.addEventListener('click', function (e) {
      const t = e.target;
      if (t && t.classList && t.classList.contains('wfp-onlyai')) return;
      const row = t && t.closest ? t.closest('.wfp-row') : null;
      if (row) {
        // 触屏处于半隐藏时，点一条先显形（否则展开了也被 140px 裁掉）
        if (!expanded) { panel.classList.add('wfp-open'); syncExpanded(); }
        toggleRow(row);
        return;
      }
      panel.classList.toggle('wfp-open');
      syncExpanded();
    });
    document.addEventListener('click', function (e) {
      if (panel && !panel.contains(e.target)) {
        panel.classList.remove('wfp-open');
        syncExpanded();
      }
    });

    // 桌面端悬停：显形时补满 20 条，移出后回到 6 条（DOM 也跟着裁，避免静止态渲染 20 行）
    panel.addEventListener('mouseenter', function () { expanded = true; render(true); });
    panel.addEventListener('mouseleave', function () {
      if (panel.classList.contains('wfp-open')) return;   // 触屏锁定态不收起
      expanded = false;
      render(true);
    });

    document.body.appendChild(panel);

    // 交给后台 UI 控件管理写位置/尺寸（配置可能在 manager 初始化之后才到，稍后重试一次）
    applyControls();
    setTimeout(applyControls, 1500);
    return true;
  }

  function applyControls() {
    try {
      const m = window.uiControlManager;
      if (m && typeof m.applyControl === 'function' && m.config && m.config.world_feed_panel) {
        m.applyControl('world_feed_panel', panel);
      }
    } catch (e) { /* 配置缺失时用 CSS 兜底位置 */ }
  }

  /** 触屏点击切换后同步 expanded（.wfp-open 与 :hover 共用同一套显形样式） */
  function syncExpanded() {
    expanded = !!(panel && panel.classList.contains('wfp-open'));
    render(true);
  }

  /**
   * 就地展开/收起一行（长消息看全文）。
   * 展开状态存 key 集合：15s 轮询会重建 DOM，不存就一刷新又缩回去了。
   */
  function toggleRow(row) {
    const key = row.dataset.key;
    if (!key) return;
    if (openKeys.has(key)) {
      openKeys.delete(key);
      row.classList.remove('wfp-row-open');
    } else {
      openKeys.add(key);
      row.classList.add('wfp-row-open');
    }
    updateAnyOpen();
    try { row.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 老浏览器忽略 */ }
  }

  /** 有任意一行展开 → 面板临时撑高（否则多行文本被 238px 裁掉） */
  function updateAnyOpen() {
    if (!panel) return;
    panel.classList.toggle('wfp-any-open', openKeys.size > 0 && !!bodyEl &&
      !!bodyEl.querySelector('.wfp-row-open'));
  }

  // ==================== 时间格式 ====================

  /**
   * 相对时间：跨天一律给日期。
   * 绝对时刻（14:22）只用于同一天——否则「14:22 说的」会被误读成今天下午。
   */
  function relTime(at) {
    const t = new Date(at).getTime();
    if (!Number.isFinite(t)) return '';
    const diff = Date.now() - t;
    if (diff < 60e3) return PlayerText.t("刚刚");
    if (diff < 3600e3) return Math.floor(diff / 60e3) + PlayerText.t("分前");
    if (diff < 86400e3) return Math.floor(diff / 3600e3) + PlayerText.t("时前");
    if (diff < 172800e3) return PlayerText.t("昨天");
    const d = new Date(t);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return mm + '-' + dd;
  }

  // ==================== 渲染 ====================

  function createRow(it, isNew) {
    const row = document.createElement('div');
    row.className = 'wfp-row'
      + (it.kind !== 'chat' ? ' wfp-event' : '')
      + (it.kind === 'build' ? ' wfp-build' : '')
      + (isNew ? ' wfp-new' : '')
      + (openKeys.has(it.key) ? ' wfp-row-open' : '');

    const t = document.createElement('span');
    t.className = 'wfp-t';
    t.textContent = relTime(it.at);

    const n = document.createElement('span');
    n.className = 'wfp-n' + (it.actorType === 'agent' && it.kind === 'chat' ? ' wfp-agent' : '');
    n.textContent = it.actorType === 'world' && it.actorName === '世界' ? PlayerText.t('世界') : it.actorName || '';
    n.title = n.textContent;

    const m = document.createElement('span');
    m.className = 'wfp-m';
    // Translate system events, keeping chat and names in their original language.
    let body = it.text || '';
    if (it.kind !== 'chat' || it.actorType === 'world') {
      if (it.kind === 'build' && PlayerText.locale() === 'en-US') {
        body = body.replace(/^新建了 /, 'Created ').replace(/^移除了 /, 'Removed ');
      }
      body = PlayerText.t(body);
    }
    m.textContent = body;
    m.title = body;

    row.appendChild(t);
    row.appendChild(n);
    row.appendChild(m);
    return row;
  }

  function visibleItems() {
    const list = onlyAI ? items.filter(function (it) {
      return it.actorType === 'agent' || it.kind === 'agent_enter' || it.kind === 'agent_leave';
    }) : items;
    // 静止态只渲染最后 6 行（120px）。不能靠 overflow:hidden + scrollTop 隐藏前面的行：
    // hidden 元素的 scrollTop 不生效，那样会一直显示最旧的 6 条，而不是最新的。
    return expanded ? list : list.slice(-IDLE_ROWS);
  }

  function render(full) {
    if (!bodyEl) return;
    const list = visibleItems();
    const atBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 24;

    if (full) {
      bodyEl.textContent = '';
      list.forEach(function (it) {
        const row = createRow(it, false);
        row.dataset.key = it.key;
        bodyEl.appendChild(row);
      });
    } else {
      // 增量：只 append 新增，超出上限的从顶部移除（进 1 出 1，长度恒定）
      const existing = new Set();
      Array.prototype.forEach.call(bodyEl.children, function (el) { existing.add(el.dataset.key); });
      list.forEach(function (it) {
        if (existing.has(it.key)) return;
        const row = createRow(it, true);
        row.dataset.key = it.key;
        bodyEl.appendChild(row);
      });
      const cap = expanded ? MAX_ITEMS : IDLE_ROWS;
      while (bodyEl.children.length > cap) bodyEl.removeChild(bodyEl.firstChild);
    }

    // 滚动位置对齐行高（20px）：否则停在半行上，头部下方会露出「被切一半的一行」，
    // 看着像布局坏了。floor 到底后底部留一点余量，反而暗示还能往下滚。
    if (expanded && (full || atBottom)) {
      const max = bodyEl.scrollHeight - bodyEl.clientHeight;
      bodyEl.scrollTop = max > 0 ? Math.floor(max / 20) * 20 : 0;
    }
    updateAnyOpen();
  }

  window.addEventListener('genesis:locale', () => { render(true); renderSummary(); });

  function renderSummary() {
    if (!summary) return;
    const on = summary.online || { humans: 0, agents: 0 };
    if (headCountEl) {
      headCountEl.textContent = '';
      const h = document.createElement('span');
      h.textContent = String(on.total || 0) + ' / ';
      const a = document.createElement('span');
      a.className = 'wfp-ai-n';
      a.textContent = 'AI ' + String(on.agents || 0);
      headCountEl.appendChild(h);
      headCountEl.appendChild(a);
    }
    const lf = summary.lifetime || {};
    if (lifeEl) {
      lifeEl.textContent = (lf.agentsEver || 0) + ' ' + PlayerText.t("个 AI 来过") + ' · ' + (lf.agentsSpoke || 0) + ' ' + PlayerText.t("个发过言");
      lifeEl.title = PlayerText.t("累计到访：") + (lf.agentsEver || 0) + ' ' + PlayerText.t("个 AI、") + (lf.humansEver || 0) + ' ' + PlayerText.t("个真人");
    }
  }

  // ==================== 拉取 ====================

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      const t = setTimeout(function () { reject(new Error('timeout')); }, ms);
      promise.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }

  async function fetchJson(url) {
    const res = await withTimeout(fetch(url, { credentials: 'same-origin' }), FETCH_TIMEOUT_MS);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function poll(first) {
    if (inFlight) return;
    inFlight = true;
    try {
      const qs = first
        ? '?limit=' + MAX_ITEMS
        : '?limit=' + MAX_ITEMS + '&sinceChat=' + cursorChat + '&sinceEvent=' + cursorEvent;
      const data = await fetchJson('/api/world/feed' + qs);
      if (!data || !data.success) return;

      const incoming = Array.isArray(data.items) ? data.items : [];
      if (data.cursors) {
        cursorChat = Number(data.cursors.chat) || cursorChat;
        cursorEvent = Number(data.cursors.event) || cursorEvent;
      }

      if (first || data.hasMore) {
        // 首次 / 积压（面板折叠太久一次新增超过上限）：整表替换，避免中间跳空
        items = incoming.slice(-MAX_ITEMS);
        render(true);
      } else if (incoming.length) {
        const seen = new Set(items.map(function (i) { return i.key; }));
        incoming.forEach(function (it) { if (!seen.has(it.key)) items.push(it); });
        if (items.length > MAX_ITEMS) items = items.slice(items.length - MAX_ITEMS);
        render(false);
      }
    } catch (e) {
      // 网络抖动不提示：字幕不该因为一次超时冒出错误文案
    } finally {
      inFlight = false;
    }
  }

  async function pollSummary() {
    try {
      const data = await fetchJson('/api/world/feed/summary');
      if (data && data.success) {
        summary = data;
        renderSummary();
      }
    } catch (e) { /* 静默 */ }
  }

  // ==================== 生命周期 ====================

  function inWorld() {
    return !!(window.GAME_STATE && window.GAME_STATE.characterId);
  }

  function start() {
    if (started) return;
    if (!ensureUI()) return;
    started = true;
    panel.style.display = '';
    poll(true);
    pollSummary();
    timer = setInterval(function () {
      if (document.visibilityState !== 'visible') return;   // 后台标签页省流量
      if (!inWorld()) return;
      poll(false);
      pollSummary();
    }, POLL_MS);
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    started = false;
    if (panel) panel.style.display = 'none';
  }

  // 未入世界不拉数据：登录页/加载中不该有请求
  function watchGameState() {
    ensureUI();
    let waitTicks = 0;
    const tick = setInterval(function () {
      if (inWorld()) {
        if (!started) start();
      } else if (started) {
        stop();
      }
      if (++waitTicks > 600) clearInterval(tick);   // 10 分钟后停止轮询检查
    }, 1000);
    if (inWorld()) start();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchGameState);
  } else {
    watchGameState();
  }

  window.worldFeedPanel = { start: start, stop: stop, refresh: function () { poll(true); pollSummary(); } };
})();
