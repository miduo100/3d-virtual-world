/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 管理后台 JavaScript

const API_BASE = '/api';
let currentPortalId = null;

// 检查管理员登录状态
function adminLoginUrl() {
  const destination = ['#mcp', '#gameplay', '#admin/gameplay'].includes(location.hash) ? location.hash : '';
  return '/admin_login.html' + destination;
}

function checkAuth() {
  const token = localStorage.getItem('adminToken');
  if (!token) {
    window.location.href = adminLoginUrl();
    return false;
  }
  return true;
}

// API请求封装 - 使用管理员token
async function apiRequest(endpoint, options = {}) {
  const token = localStorage.getItem('adminToken');
  const headers = {
    'Content-Type': 'application/json',
    ...(token && { 'Authorization': `Bearer ${token}` }),
    ...options.headers
  };

  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers
  });

  if (response.status === 401 || response.status === 403) {
    alert('管理员权限不足或登录已过期，请重新登录');
    localStorage.removeItem('adminToken');
    localStorage.removeItem('adminUser');
    window.location.href = adminLoginUrl();
    throw new Error('Unauthorized');
  }

  // An old server may return an HTML 404 here. Distinguish it from a network
  // failure so the editor cannot silently discard a newly entered translation.
  if (response.status === 404 && endpoint === '/admin/translations/settings') {
    throw new Error('TRANSLATION_SERVER_OUTDATED');
  }
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || '请求失败');
  }
  return data;
}

// HTML 转义工具：防止联邦握手字段进入 innerHTML 造成 XSS
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

window.addEventListener('DOMContentLoaded', checkAuth);

// 切换标签页
function switchTab(tab) {
  // 更新标签按钮
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  event.target.classList.add('active');

  // 更新内容
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
  document.getElementById(`tab-${tab}`).classList.add('active');
  
  // 如果切换到配置页面，加载配置
  if (tab === 'config' && typeof loadSystemConfig === 'function') {
    loadSystemConfig();
  }
  
  // 如果切换到建筑管理页面，加载建筑
  if (tab === 'buildings' && typeof loadBuildings === 'function') {
    loadBuildings();
  }
  
  // 如果切换到联邦页面，加载统计数据
  if (tab === 'federation' && typeof loadWorldStats === 'function') {
    loadWorldStats();
  }
}
// switchSubTab 已在 admin.html 内联脚本中定义，此处不重复覆盖

// ==================== 传送门管理 ====================

// Keep an open form intact during language changes. The source language is
// independent of the administrator's own interface language.
const portalEditor = (() => {
  const t = PortalLocale.t;
  const form = document.getElementById('portalForm');
  const get = key => document.getElementById('portal-' + key);
  const source = get('source-locale');
  const target = () => source.value === 'zh-CN' ? 'en-US' : 'zh-CN';
  const lock = get('translation-lock');
  const draft = get('translation-draft');
  const review = get('translation-review');
  const status = get('translation-status');
  const save = form.querySelector('button[type=submit]');
  const fields = ['name', 'description'];
  const translated = field => get('translated-' + field);
  const infer = () => /[\u3400-\u9fff]/.test(get('name').value + get('description').value) ? 'zh-CN' : 'en-US';
  const copy = Array.from(form.querySelectorAll('[data-portal-en]'), el => [el, el.textContent, el.dataset.portalEn]);
  const updateRequired = () => t('此服务器尚未支持传送门译文。请更新并重启服务后再保存译文。', 'This server does not support portal translations yet. Update and restart the server before saving translations.');
  let state;

  function stale(field) {
    return !!translated(field).value.trim() && state.basedOn[field] !== get(field).value;
  }

  function render() {
    for (const [node, zh, en] of copy) {
      if (node.textContent !== t(zh, en)) node.textContent = t(zh, en);
    }
    get('target-name-manual').placeholder = t('梦幻世界', 'Dream World');
    if (!state) return;
    get('translation-title').textContent = target() === 'en-US'
      ? t('英文译文（选填）', 'English translation (optional)')
      : t('中文译文（选填）', 'Chinese translation (optional)');
    for (const field of fields) translated(field).lang = target();
    const outdated = fields.some(stale);
    const enabled = state.settings?.enabled;
    draft.disabled = !enabled || lock.checked || state.busy || !get('name').value.trim();
    draft.style.opacity = draft.disabled ? '.55' : '1';
    draft.style.cursor = draft.disabled ? 'not-allowed' : 'pointer';
    review.style.display = outdated ? 'inline-block' : 'none';
    status.style.color = outdated || state.warning || state.unsupported ? '#ffcc89' : '#aabbcc';
    const info = [];
    if (state.busy) info.push(t('正在生成译文…', 'Generating a draft…'));
    if (state.warning) info.push(state.warning);
    if (outdated) info.push(t('原文已改，旧译文需确认。确认前该项显示原文。', 'The source changed. Until you review the old translation, players see the original.'));
    if (state.unsupported) info.push(updateRequired());
    else if (!enabled) info.push(t('可手填，留空时显示原文。AI 翻译未启用或暂不可用。', 'Enter a translation or leave it blank to show the original. AI translation is off or unavailable.'));
    else if (lock.checked) info.push(t('手动编辑已受保护，解锁后可生成新译文。', 'Protected. Unlock to generate a new draft.'));
    else if (state.settings.auto) info.push(t('保存时自动补译，失败时保留原文。', 'Saving fills in missing translations. If it fails, the original is kept.'));
    else info.push(t('未填写的部分将显示原文。', 'Untranslated fields show the original.'));
    status.textContent = info.join(' ');
  }

  async function open(portal = {}) {
    document.getElementById('portalModalTitle').dataset.i18n = portal.id ? 'adminFed.fedPortalModalTitleEdit' : 'adminFed.fedPortalModalTitle';
    source.value = portal.source_locale || (portal.name ? infer() : PortalLocale.locale());
    const previous = portal.translations?.[target()] || {};
    const current = state = {
      portal, manualLanguage: !!portal.id, basedOn: {}, edits: 0, busy: false,
      lastSource: source.value, settings: null, warning: ''
    };
    for (const field of fields) {
      translated(field).value = previous[field] || '';
      state.basedOn[field] = previous.needs_review?.[field] ? null : get(field).value;
    }
    lock.checked = !!previous.locked;
    save.disabled = false;
    render();
    current.ready = apiRequest('/admin/translations/settings', {
      cache: 'no-store', signal: window.AbortSignal?.timeout?.(5000)
    }).then(settings => { current.settings = settings; })
      .catch(error => { current.unsupported = error.message === 'TRANSLATION_SERVER_OUTDATED'; })
      .finally(() => { if (state === current) render(); });
    await current.ready;
  }

  form.addEventListener('input', event => {
    if (!state) return;
    state.edits++;
    state.warning = '';
    const field = fields.find(key => event.target === translated(key));
    if (field) {
      state.basedOn[field] = get(field).value;
      if (translated(field).value.trim()) lock.checked = true;
      state.manualLanguage = true;
    }
    if (event.target === source) {
      state.manualLanguage = true;
      if (fields.some(key => translated(key).value.trim()) && source.value !== state.lastSource) {
        // Do not silently relabel existing text as the other language.
        source.value = state.lastSource;
        state.warning = t('切换原文语言前请先清空译文。', 'Clear the translation before changing the source language.');
      }
    } else if (!state.manualLanguage && fields.some(key => get(key).value.trim())) {
      source.value = infer();
    }
    state.lastSource = source.value;
    render();
  });

  review.onclick = () => {
    if (!state) return;
    state.edits++;
    for (const field of fields) state.basedOn[field] = get(field).value;
    lock.checked = true;
    render();
  };

  async function generate(automatic) {
    const current = state;
    const edits = current.edits;
    if (draft.disabled) return true;
    // Fill gaps first. An explicit second request can replace a complete,
    // unlocked translation, but only after the editor confirms.
    const nonEmpty = fields.filter(key => get(key).value.trim());
    const missing = nonEmpty.filter(key => !translated(key).value.trim() || stale(key));
    const fill = automatic || missing.length ? missing : nonEmpty;
    if (!fill.length) return true;
    if (!automatic && fill.some(key => translated(key).value.trim()) &&
        !confirm(t('生成后将替换未锁定的译文，继续吗？', 'Replace the unlocked translation with an AI draft?'))) return false;
    current.busy = true;
    current.warning = '';
    save.disabled = true;
    render();
    try {
      const result = await apiRequest('/admin/translations/draft', {
        method: 'POST',
        body: JSON.stringify({ name: get('name').value, description: get('description').value, sourceLocale: source.value })
      });
      if (state !== current || edits !== current.edits || lock.checked) return false;
      if (fill.some(field => typeof result[field] !== 'string' || !result[field].trim() ||
          result[field].length > translated(field).maxLength)) throw new Error('INVALID_OUTPUT');
      for (const field of fill) {
        translated(field).value = result[field];
        current.basedOn[field] = get(field).value;
      }
      current.manualLanguage = true;
      return true;
    } catch (error) {
      if (state !== current || edits !== current.edits) return false;
      current.warning = error.message === 'DAILY_LIMIT'
        ? t('今日 AI 翻译次数已用完。', 'Daily translation limit reached.')
        : t('生成失败，可手动填写。', 'Could not generate a draft. You can enter it manually.');
      if (automatic) alert(current.warning + ' ' + t('将保存原文并保留现有译文。', 'The original and existing translations will be saved.'));
      return automatic;
    } finally {
      if (state === current) {
        current.busy = false;
        save.disabled = false;
        if (edits !== current.edits) current.warning = t('表单已修改，已忽略旧请求。请重新保存。', 'The form changed. The previous draft was ignored. Save again.');
        render();
      }
    }
  }
  draft.onclick = () => generate(false);

  async function attach(data) {
    const current = state;
    if (!current || current.busy) return false;
    const edits = current.edits;
    await current.ready;
    if (state !== current || current.busy || current.edits !== edits) return false;
    if (current.unsupported && fields.some(key => translated(key).value.trim())) {
      alert(updateRequired());
      return false;
    }
    if (current.settings?.enabled && current.settings.auto && !lock.checked) {
      if (!await generate(true) || state !== current) return false;
    }
    const entry = { locked: lock.checked, needs_review: {}, reviewed: {} };
    for (const field of fields) {
      entry[field] = translated(field).value.trim();
      if (stale(field)) entry.needs_review[field] = true;
      else entry.reviewed[field] = true;
    }
    data.source_locale = source.value;
    data.translations = { [target()]: entry };
    data.text_revision = current.portal.text_revision;
    return true;
  }

  return { open, attach, render, close() { state = null; save.disabled = false; } };
})();

let portalRows;
let portalLogPage;
const portalLabels = new WeakMap();
function portalLabel(element, zh, en) {
  if (!element) return;
  portalLabels.set(element, [zh, en]);
  element.textContent = PortalLocale.t(zh, en);
}
window.addEventListener('genesis:locale', () => {
  portalEditor.render();
  if (portalRows) renderPortals(portalRows);
  if (portalLogPage) renderLogs(...portalLogPage);
  if (document.getElementById('portalModal').classList.contains('active')) {
    togglePortalTypeFields();
    for (const el of document.querySelectorAll('#portalForm option, #portal-scene-hint, #portal-target-world-hint')) {
      const label = portalLabels.get(el);
      if (label) el.textContent = PortalLocale.t(...label);
      if (el.dataset.sceneName) el.textContent = PortalLocale.scene(el.dataset.sceneName) + ' (' + el.value + ')';
    }
  }
});

async function loadPortals() {
  try {
    const portals = await apiRequest('/admin/portals');
    renderPortals(portals);
  } catch (error) {
    const msg = window.i18n ? window.i18n.tp('adminFed.fedPortalLoadFailed', { message: error.message }) : `加载失败: ${error.message}`;
    document.getElementById('portals-content').innerHTML = 
      `<div class="empty">${msg}</div>`;
  }
}

function renderPortals(portals) {
  portalRows = portals;
  const container = document.getElementById('portals-content');
  const t = (key) => window.i18n ? window.i18n.t(key) : key;
  const tp = (key, params) => window.i18n ? window.i18n.tp(key, params) : key;
  
  if (portals.length === 0) {
    container.innerHTML = `<div class="empty">${t('adminFed.fedNoPortals')}</div>`;
    return;
  }

  const html = `
    <table>
      <thead>
        <tr>
          <th>${t('adminWorld.colId')}</th>
          <th>${t('adminFed.fedColName')}</th>
          <th>${t('adminWorld.colType')}</th>
          <th>${t('adminFed.fedColPos')}</th>
          <th>${t('adminFed.fedColTarget')}</th>
          <th>${t('adminFed.fedColLevel')}</th>
          <th>${t('adminFed.fedColUses')}</th>
          <th>${t('adminWorld.colStatus')}</th>
          <th>${t('adminWorld.colActions')}</th>
        </tr>
      </thead>
      <tbody>
        ${portals.map(p => `
          <tr>
            <td>${p.id}</td>
            <td title="${escapeHtml(PortalLocale.field(p, 'description'))}">${escapeHtml(PortalLocale.field(p))}${p.description?.trim() ? '' : ' <span class="badge badge-inactive">' + PortalLocale.t('🤖 缺描述', '🤖 No description') + '</span>'}
              ${portalTranslationBadge(p)}</td>
            <td><span class="badge badge-${p.portal_type}">${p.portal_type === 'local' ? t('adminFed.fedLocal') : (p.portal_type === 'scene' ? PortalLocale.t('场景', 'Scene') : t('adminFed.fedRemote'))}</span></td>
            <td>${formatPosition(p.source_position)}</td>
            <td>${formatPortalTarget(p)}</td>
            <td>${p.required_level}</td>
            <td>${p.usage_count}</td>
            <td><span class="badge badge-${p.is_active ? 'active' : 'inactive'}">${p.is_active ? t('adminFed.fedActive') : t('adminFed.fedInactive')}</span></td>
            <td>
              <div class="action-btns">
                <button class="btn" onclick="editPortal('${p.id}')">${t('adminFed.fedEdit')}</button>
                <button class="btn btn-danger" onclick="deletePortal('${p.id}')">${t('adminFed.fedDelete')}</button>
              </div>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
  
  container.innerHTML = html;
}

function portalTranslationBadge(p) {
  const target = p.source_locale === 'en-US' ? 'zh-CN' : 'en-US';
  const entry = p.translations?.[target];
  const stale = entry?.needs_review?.name || entry?.needs_review?.description;
  const missing = !entry?.name || (p.description?.trim() && !entry?.description);
  const label = stale ? PortalLocale.t('译文待确认', 'Review translation')
    : missing ? PortalLocale.t('待补译', 'Translation missing') : PortalLocale.t('双语', 'Bilingual');
  return '<span class="badge badge-' + (stale || missing ? 'inactive' : 'active') + '">' + label + '</span>';
}

function formatPosition(pos) {
  if (!pos) return '-';
  if (typeof pos === 'string') pos = JSON.parse(pos);
  return `(${pos.x}, ${pos.y}, ${pos.z})`;
}

/**
 * 列表「目标」列：
 *   本地门 → 坐标
 *   跨服门 + 有坐标 → 「千鹤展厅 @ (0, 1, 0)」
 *   跨服门 + NULL   → 「千鹤展厅（出生点）」
 */
function formatPortalTarget(p) {
  if (p.portal_type === 'scene') return PortalLocale.t('场景：', 'Scene: ') + escapeHtml(p.target_scene_slug || PortalLocale.t('(未绑定场景)', '(no scene linked)'));
  if (p.portal_type !== 'remote') return formatPosition(p.target_position);
  const name = escapeHtml(p.target_world_name || p.target_world_url || PortalLocale.t('(未配置目标世界)', '(no destination world)'));
  const pos = formatPosition(p.target_position);
  return pos === '-' ? name + PortalLocale.t('（出生点）', ' (spawn)') : `${name} @ ${pos}`;
}

function showCreatePortalModal() {
  currentPortalId = null;
  document.getElementById('portalModalTitle').textContent = window.i18n ? window.i18n.t('adminFed.fedPortalModalTitle') : '创建传送门';
  document.getElementById('portalForm').reset();
  portalEditor.open();
  document.getElementById('portal-id').value = '';
  document.getElementById('portal-show-in-list').value = '1';
  // 新建默认：跨服门的落点 = 对方出生点
  document.getElementById('portal-landing-mode').value = 'spawn';
  syncPortalManualMode(false);   // 手输兜底先收起，loadPortalTargetWorlds 视列表情况再决定
  document.getElementById('portalModal').classList.add('active');
  togglePortalTypeFields();
  // 预拉已握手世界列表（即使当前选的是本地门，切到跨服时也已经有数据）
  loadPortalTargetWorlds();
  loadPortalScenes('');
}

/**
 * 加载「目标作品」下拉：/api/scene/list 全部列出（2026-12-21 取消作品类型二选一）。
 * selectedSlug：编辑老门时回填当前值（即使该作品已停用/被删也保留，避免保存即丢）。
 */
async function loadPortalScenes(selectedSlug) {
  const sel = document.getElementById('portal-scene-slug');
  const hint = document.getElementById('portal-scene-hint');
  if (!sel) return;
  sel.innerHTML = '<option value=""></option>';
  portalLabel(sel.options[0], '加载中…', 'Loading…');
  portalLabel(hint, '', '');
  try {
    const data = await apiRequest('/scene/list');
    // 2026-12-21：取消作品类型二选一，任何已上传作品都能绑到创世门（后端本就不校验 kind）
    const scenes = ((data && data.scenes) || []);
    if (!scenes.length) {
      portalLabel(sel.options[0], '（还没有上传 AI 作品）', 'No creations uploaded');
      portalLabel(hint, '先到「AI 作品接入」页把一个 zip 作品接进来，再回来建门。', 'Upload a zip on the AI Creations page before creating the portal.');
    } else {
      sel.innerHTML = '<option value=""></option>' + scenes.map(s => {
        const slug = escapeHtml(s.slug || '');
        const name = escapeHtml(PortalLocale.scene(s.name || s.slug || ''));
        return `<option value="${slug}" data-scene-name="${escapeHtml(s.name || s.slug || '')}">${name} (${slug})</option>`;
      }).join('');
      portalLabel(sel.options[0], '请选择目标作品…', 'Choose a creation…');
    }
    if (selectedSlug) {
      const has = Array.from(sel.options).some(o => o.value === selectedSlug);
      if (!has) {
        const opt = document.createElement('option');
        opt.value = selectedSlug;
        portalLabel(opt, selectedSlug + '（当前绑定，可能已停用或删除）', selectedSlug + ' (linked, possibly disabled or deleted)');
        sel.appendChild(opt);
      }
      sel.value = selectedSlug;
    }
  } catch (e) {
    portalLabel(sel.options[0], '加载失败：' + e.message, 'Could not load: ' + e.message);
    if (selectedSlug) {
      const opt = document.createElement('option');
      opt.value = selectedSlug;
      opt.textContent = selectedSlug;
      sel.appendChild(opt);
      sel.value = selectedSlug;
    }
  }
}

function closePortalModal() {
  portalEditor.close();
  document.getElementById('portalModal').classList.remove('active');
}

/**
 * 切换「本地 / 跨服」两套字段的显示。
 * 跨服门的落点有两种：spawn = 对方世界出生点（DB 存 NULL）；position = 指定坐标。
 */
function togglePortalTypeFields() {
  const type = document.getElementById('portal-type').value;
  const isRemote = type === 'remote';
  const isScene = type === 'scene';

  // local-fields 已退化成空壳（仅保留 id，防止 admin.html 内联旧代码引用报错）
  document.getElementById('remote-fields').style.display = isRemote ? 'block' : 'none';
  const sceneBlock = document.getElementById('scene-fields');
  if (sceneBlock) sceneBlock.style.display = isScene ? 'block' : 'none';

  const modeEl = document.getElementById('portal-landing-mode');
  const mode = modeEl ? modeEl.value : 'spawn';
  // 场景门没有独立落点（退出回主世界原位）；本地门必填坐标；跨服门看落点模式
  const showTargetPos = !isScene && (!isRemote || mode === 'position');

  const block = document.getElementById('target-position-block');
  if (block) block.style.display = showTargetPos ? 'block' : 'none';

  const label = document.getElementById('target-position-label');
  if (label) label.textContent = isRemote ? PortalLocale.t('落地坐标 (x, y, z)', 'Arrival coordinates (x, y, z)') : PortalLocale.t('目标位置 (x, y, z)', 'Destination (x, y, z)');

  const hint = document.getElementById('target-position-hint');
  if (hint) hint.style.display = isRemote && showTargetPos ? 'block' : 'none';
}

/**
 * 已握手世界缓存（loadPortalTargetWorlds 填充）
 */
let _portalTargetWorlds = [];

/**
 * 「未握手兜底」手输入端显隐。
 * 只在两种情况下展开：① 一个已握手世界都没有 ② 编辑的老门指向的世界已不在信任列表。
 * 手填能建门，但联邦传送会因验签失败走不通，所以默认收起。
 */
function syncPortalManualMode(show) {
  const box = document.getElementById('portal-manual-url-box');
  if (!box) return;
  box.style.display = show ? 'block' : 'none';
}

/**
 * 加载「目标世界」下拉。
 * 数据源：GET /api/federation/worlds —— 内存里的 trustedWorlds（启动时从 trusted_worlds 表载入）。
 * ⚠️ 不要改用 /api/admin/worlds：那是 SELECT DISTINCT target_world_url FROM portals，
 *    从「已有门」反推世界列表 —— 第一次建门时它必然是空的（这也是之前只能手打 URL 的原因）。
 */
async function loadPortalTargetWorlds() {
  const sel = document.getElementById('portal-target-world');
  const hint = document.getElementById('portal-target-world-hint');
  if (!sel) return;

  sel.innerHTML = '<option value=""></option>';
  portalLabel(sel.options[0], '加载中…', 'Loading…');
  portalLabel(hint, '', '');

  try {
    const data = await apiRequest('/federation/worlds');
    const worlds = (data && Array.isArray(data.worlds)) ? data.worlds : [];
    _portalTargetWorlds = worlds;

    if (!worlds.length) {
      portalLabel(sel.options[0], '（没有已握手的世界）', 'No trusted worlds');
      portalLabel(hint, '还没有和任何世界建立信任。请先到「联邦与传送 → 受信任世界」握手，再回来建跨服门。', 'Connect a world under Federation → Trusted Worlds before creating a cross-world portal.');
      syncPortalManualMode(true);
      return;
    }

    sel.innerHTML = '<option value=""></option>' + worlds.map(w => {
      const url = escapeHtml(w.worldUrl || '');
      const name = escapeHtml(w.worldName || w.worldUrl || '');
      return `<option value="${url}" data-name="${escapeHtml(w.worldName || '')}">${name} — ${url}</option>`;
    }).join('');
    portalLabel(sel.options[0], '请选择目标世界…', 'Choose a world…');
    syncPortalManualMode(false);
  } catch (e) {
    portalLabel(sel.options[0], '加载失败', 'Could not load');
    portalLabel(hint, '加载已握手世界失败：' + e.message + '（可临时在下方手填 URL）', 'Could not load connected worlds: ' + e.message + ' (you can enter a URL below)');
    syncPortalManualMode(true);
  }
}

/**
 * 选中目标世界后：把对方的身份异常提示出来（worldId 变了要先重新绑定）
 */
function onPortalTargetWorldChange() {
  const sel = document.getElementById('portal-target-world');
  const hint = document.getElementById('portal-target-world-hint');
  if (!hint || !sel) return;

  if (!sel.value) { portalLabel(hint, '', ''); return; }

  // 选中了已握手世界 → 收起手输兜底，避免两处值打架
  syncPortalManualMode(false);
  document.getElementById('portal-target-url-manual').value = '';
  document.getElementById('portal-target-name-manual').value = '';

  const w = _portalTargetWorlds.find(x => x.worldUrl === sel.value);
  if (w && w.identityChanged) portalLabel(hint, '⚠️ 对方世界自报的 worldId 与本地记录不一致，建议先到联邦面板点「重新绑定」，否则传送会验签失败。', '⚠️ The remote world ID changed. Rebind it in Federation before teleporting.');
  else portalLabel(hint, '', '');
}

async function editPortal(id) {
  try {
    const portals = await apiRequest('/admin/portals');
    const portal = portals.find(p => p.id === id);
    
    if (!portal) return;

    currentPortalId = id;
    document.getElementById('portalModalTitle').textContent = window.i18n ? window.i18n.t('adminFed.fedPortalModalTitleEdit') : '编辑传送门';
    document.getElementById('portal-id').value = id;
    document.getElementById('portal-name').value = portal.name;
    document.getElementById('portal-type').value = portal.portal_type;
    document.getElementById('portal-position-x').value = portal.source_position.x;
    document.getElementById('portal-position-y').value = portal.source_position.y;
    document.getElementById('portal-position-z').value = portal.source_position.z;
    
    // 目标坐标：本地门必定有；跨服门「指定坐标」模式才有，NULL = 对方出生点模式
    let tp = portal.target_position;
    if (typeof tp === 'string') {
      try { tp = JSON.parse(tp); } catch (_) { tp = null; }
    }
    document.getElementById('portal-target-x').value = tp ? tp.x : '';
    document.getElementById('portal-target-y').value = tp ? tp.y : '';
    document.getElementById('portal-target-z').value = tp ? tp.z : '';

    if (portal.portal_type === 'scene') {
      document.getElementById('portal-landing-mode').value = 'spawn';
      await loadPortalScenes(portal.target_scene_slug || '');
    } else if (portal.portal_type === 'remote') {
      document.getElementById('portal-landing-mode').value = tp ? 'position' : 'spawn';

      await loadPortalTargetWorlds();
      const sel = document.getElementById('portal-target-world');
      // 按「忽略 http/https + 忽略尾斜杠」匹配，兼容老门里手打的 URL
      const norm = (u) => String(u || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
      const want = norm(portal.target_world_url);
      const hit = Array.from(sel.options).find((o) => o.value && norm(o.value) === want);

      if (hit) {
        sel.value = hit.value;
        onPortalTargetWorldChange();
      } else if (portal.target_world_url) {
        // 老门指向的世界已不在信任列表：切到手输兜底并回填原值，
        // 否则一编辑一保存就把 target_world_url 清空了。
        sel.value = '';
        document.getElementById('portal-target-url-manual').value = portal.target_world_url;
        document.getElementById('portal-target-name-manual').value = portal.target_world_name || '';
        syncPortalManualMode(true);
        const hint = document.getElementById('portal-target-world-hint');
        if (hint) {
          portalLabel(hint, '⚠️ 这扇门指向的世界已不在信任列表（可能已解绑或改了地址）。原值已保留，可直接保存；要正常传送请先重新握手。', '⚠️ This destination is no longer trusted. Its address is preserved. Reconnect it before teleporting.');
        }
      } else {
        onPortalTargetWorldChange();
      }
    } else {
      document.getElementById('portal-landing-mode').value = 'spawn';
    }
    
    document.getElementById('portal-level').value = portal.required_level;
    document.getElementById('portal-cooldown').value = portal.cooldown_seconds;
    document.getElementById('portal-description').value = portal.description || '';
    portalEditor.open(portal);
    document.getElementById('portal-active').value = portal.is_active ? '1' : '0';
    document.getElementById('portal-show-in-list').value = portal.show_in_list === false ? '0' : '1';
    
    togglePortalTypeFields();
    document.getElementById('portalModal').classList.add('active');
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('adminFed.fedPortalLoadFailed', { message: error.message }) : '加载传送门信息失败: ' + error.message);
  }
}

document.getElementById('portalForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  
  try {
    const type = document.getElementById('portal-type').value;

    // 空字符串 → NaN（直接 parseFloat('') 会得到 NaN，JSON.stringify 后变 null，
    // 后端就会存进一个「看起来像坐标其实缺轴」的对象，所以在提交前先卡住）
    const num = (id) => {
      const v = document.getElementById(id).value;
      return (v === '' || v === null || v === undefined) ? NaN : parseFloat(v);
    };
    const readTriple = (prefix) => ({ x: num(prefix + 'x'), y: num(prefix + 'y'), z: num(prefix + 'z') });
    const isTriple = (p) => [p.x, p.y, p.z].every(Number.isFinite);

    const position = {
      x: num('portal-position-x'),
      y: num('portal-position-y'),
      z: num('portal-position-z')
    };
    if (!isTriple(position)) {
      alert(PortalLocale.t('传送门位置必须填完整的 X / Y / Z（数字）', 'Enter numbers for all three portal coordinates (X, Y and Z).'));
      return;
    }

    const data = {
      name: document.getElementById('portal-name').value,
      portal_type: type,
      position: position,
      required_level: parseInt(document.getElementById('portal-level').value),
      cooldown_seconds: parseInt(document.getElementById('portal-cooldown').value),
      description: document.getElementById('portal-description').value,
      is_active: document.getElementById('portal-active').value === '1',
      show_in_list: document.getElementById('portal-show-in-list').value === '1',
      target_scene_slug: null
    };

    if (type === 'scene') {
      const sceneSlug = (document.getElementById('portal-scene-slug').value || '').trim();
      if (!sceneSlug) {
        alert(PortalLocale.t('场景传送门必须选择一个目标场景。', 'Choose a destination scene.'));
        return;
      }
      data.target_scene_slug = sceneSlug;
      data.target_position = null;
      data.target_world_url = null;
      data.target_world_name = null;
    } else if (type === 'local') {
      const tp = {
        x: num('portal-target-x'),
        y: num('portal-target-y'),
        z: num('portal-target-z')
      };
      if (!isTriple(tp)) {
        alert(PortalLocale.t('本地传送门必须填完整的目标位置 X / Y / Z', 'Enter all three destination coordinates (X, Y and Z).'));
        return;
      }
      data.target_position = tp;
      data.target_world_url = null;
      data.target_world_name = null;
    } else {
      const sel = document.getElementById('portal-target-world');
      const opt = sel && sel.selectedOptions && sel.selectedOptions[0];
      let worldUrl = (sel && sel.value) ? sel.value : '';
      let worldName = (opt && opt.dataset && opt.dataset.name) || '';

      // 手输兜底优先（编辑「已不在信任列表」的老门时，下拉是空值）
      const manualBox = document.getElementById('portal-manual-url-box');
      if (manualBox && manualBox.style.display !== 'none') {
        const mu = (document.getElementById('portal-target-url-manual').value || '').trim();
        const mn = (document.getElementById('portal-target-name-manual').value || '').trim();
        if (mu) {
          worldUrl = mu;
          worldName = mn || worldName;
          if (!confirm(PortalLocale.t('这个目标世界还没握手，传送时会验签失败（点门进不去）。\n确定要这样保存吗？（建议先到联邦面板握手）', 'This world is not trusted yet. Teleportation will fail until you connect it. Save anyway?'))) return;
        }
      }

      if (!worldUrl) {
        alert(PortalLocale.t('请选择目标世界（下拉里只列出已握手的世界）。列表为空的话，先到「联邦与传送 → 受信任世界」握手，或在下方手填 URL。', 'Select a trusted world. If the list is empty, connect a world in Federation or enter its URL below.'));
        return;
      }
      data.target_world_url = worldUrl;
      data.target_world_name = worldName;

      const mode = document.getElementById('portal-landing-mode').value;
      if (mode === 'position') {
        const tp = {
          x: num('portal-target-x'),
          y: num('portal-target-y'),
          z: num('portal-target-z')
        };
        if (!isTriple(tp)) {
          alert(PortalLocale.t('落地方式选了「指定坐标」，就必须填完整的 X / Y / Z。想落到对方出生点，请把落地方式改成「对方世界出生点」。', 'Enter X, Y and Z or select World spawn.'));
          return;
        }
        data.target_position = tp;
      } else {
        // 出生点模式：DB 里存 NULL，目标世界用自己的 world_spawn_point
        data.target_position = null;
      }
    }

    const portalId = document.getElementById('portal-id').value;
    if (!await portalEditor.attach(data)) return;
    if (portalId) {
      await apiRequest(`/admin/portals/${portalId}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
      alert(window.i18n ? window.i18n.t('adminFed.fedPortalUpdated') : '传送门更新成功！');
    } else {
      await apiRequest('/admin/portals', {
        method: 'POST',
        body: JSON.stringify(data)
      });
      alert(window.i18n ? window.i18n.t('adminFed.fedPortalCreated') : '传送门创建成功！');
    }

    closePortalModal();
    loadPortals();
  } catch (error) {
    const message = error.message === 'PORTAL_UPDATED'
      ? PortalLocale.t('传送门已被其他人修改，请重新打开后再编辑。', 'This portal changed. Reopen it before editing.')
      : error.message;
    alert(window.i18n ? window.i18n.tp('adminFed.fedPortalSaveFailed', { message }) : '保存失败: ' + message);
  }
});

function parsePosition(str) {
  const parts = str.split(',').map(s => parseFloat(s.trim()));
  if (parts.length !== 3 || parts.some(isNaN)) {
    throw new Error(window.i18n ? window.i18n.t('adminFed.fedPosParseError') : '位置格式错误，应为: x, y, z');
  }
  return { x: parts[0], y: parts[1], z: parts[2] };
}

async function deletePortal(id) {
  if (!confirm(window.i18n ? window.i18n.t('adminFed.fedPortalDeleteConfirm') : '确定要删除这个传送门吗？')) return;
  
  try {
    await apiRequest(`/admin/portals/${id}`, { method: 'DELETE' });
    alert(window.i18n ? window.i18n.t('adminFed.fedPortalDeleted') : '传送门删除成功！');
    loadPortals();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('adminFed.fedPortalDeleteFailed', { message: error.message }) : '删除失败: ' + error.message);
  }
}

// ==================== 用户管理 ====================

const userPage = {page: 1, pageSize: 20, version: 0};
let userTimer;
function filterUsers(immediate = false) {
  clearTimeout(userTimer);
  ++userPage.version;
  userPage.page = 1;
  if (immediate) loadUsers();
  else userTimer = setTimeout(loadUsers, 220);
}

async function loadUsers() {
  clearTimeout(userTimer);
  const version = ++userPage.version;
  const box = document.getElementById('users-content');
  const params = new URLSearchParams({
    page:userPage.page, pageSize:userPage.pageSize,
    q:document.getElementById('user-search').value.trim(),
    role:document.getElementById('user-role-filter').value
  });
  box.setAttribute('aria-busy','true');
  try {
    const data = await apiRequest('/admin/users?' + params);
    if (version !== userPage.version) return;
    userPage.page = data.page;
    box.className = 'table-wrap';
    renderUsers(data.users,box);
    AdminPagination.mount(box, {
      page:data.page, pageSize:data.pageSize, total:data.total,
      onChange(page, pageSize) { Object.assign(userPage,{page,pageSize}); loadUsers(); }
    });
  } catch (error) {
    if (version !== userPage.version) return;
    AdminPagination.clear(box);
    box.className = 'empty';
    box.textContent = window.i18n.tp('admin.usersLoadFailed',{message:error.message});
  } finally {
    if (version === userPage.version) box.removeAttribute('aria-busy');
  }
}

function renderUsers(users,box) {
  const t = key => window.i18n.t('admin.'+key);
  if (!users.length) {
    box.innerHTML = '<div class="empty">' + t('usersNoUsers') + '</div>';
    return;
  }
  const headers = ['Id','Username','Email','CharacterName','Level','Role','Registered','Actions'];
  box.innerHTML = `<table><thead><tr>${headers.map(h=>'<th>'+t('usersCol'+h)+'</th>').join('')}</tr></thead>
    <tbody>${users.map(u=>{
      const admin = u.role === 'admin';
      return `<tr>
        <td><details class="ap-id"><summary>${escapeHtml(String(u.id).slice(0,8))}…</summary>${escapeHtml(u.id)}</details></td>
        <td>${escapeHtml(u.username)}</td><td>${escapeHtml(u.email || '—')}</td>
        <td>${u.character_id ? '<button type="button" class="ap-detail" data-action="detail">'+escapeHtml(u.character_name || t('usersCharDetails'))+'</button>' : '—'}</td>
        <td>${escapeHtml(u.character_level ?? '—')}</td>
        <td><span class="badge ${admin?'badge-blue':'badge-gray'}">${t(admin?'usersAdminBadge':'usersUserBadge')}</span></td>
        <td>${new Date(u.created_at).toLocaleDateString(window.i18n.getCurrentLocale())}</td>
        <td><div class="action-btns">
          <button class="btn btn-sm btn-secondary" data-action="role">${t(admin?'usersSetAsUser':'usersSetAsAdmin')}</button>
          <button class="btn btn-sm btn-danger" data-action="delete">${t('usersDelete')}</button>
        </div></td>
      </tr>`;
    }).join('')}</tbody></table>`;
  box.onclick = event => {
    const action = event.target.closest('button[data-action]');
    if (!action || box.getAttribute('aria-busy') === 'true') return;
    const u = users[action.closest('tr').sectionRowIndex];
    if (!u) return;
    if (action.dataset.action === 'detail') openCharacterModal(u.character_id,u.username);
    if (action.dataset.action === 'role') toggleUserRole(u.id,u.role,u.username);
    if (action.dataset.action === 'delete') deleteUser(u.id,u.username);
  };
}

async function toggleUserRole(userId, currentRole, username) {
  const newRole = currentRole === 'admin' ? 'user' : 'admin';
  const roleName = newRole === 'admin' 
    ? (window.i18n ? window.i18n.t('admin.usersAdminRole') : '管理员')
    : (window.i18n ? window.i18n.t('admin.usersNormalUser') : '普通用户');
  
  const confirmMsg = window.i18n 
    ? window.i18n.tp('admin.usersRoleChangeConfirm', { role: roleName })
    : `确定要将用户角色改为 ${roleName} 吗？`;
  if (!confirm(username + '\n' + confirmMsg)) return;
  
  try {
    await apiRequest(`/admin/users/${userId}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role: newRole })
    });
    alert(window.i18n ? window.i18n.t('admin.usersRoleUpdated') : '角色更新成功！');
    loadUsers();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('admin.usersUpdateFailed', { message: error.message }) : '更新失败: ' + error.message);
  }
}

async function deleteUser(userId, username) {
  if (!confirm(window.i18n ? window.i18n.tp('admin.usersDeleteConfirm', {name:username}) : '确定要删除这个用户吗？此操作不可恢复！')) return;
  
  try {
    await apiRequest(`/admin/users/${userId}`, { method: 'DELETE' });
    alert(window.i18n ? window.i18n.t('admin.usersUserDeleted') : '用户删除成功！');
    loadUsers();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('admin.usersDeleteFailed', { message: error.message }) : '删除失败: ' + error.message);
  }
}

// ==================== 受信任世界（联邦） ====================

function trustedWorldProtocols(w) {
  const t = PortalLocale.t;
  const entries = w.entrypoints || {};
  const mode = entries.policy === 'https' ? t('仅 HTTPS', 'HTTPS only') :
    entries.policy === 'http' ? t('HTTP 优先握手', 'HTTP handshake preferred') : t('自动检测', 'Automatic');
  const states = {
    online: t('可用', 'Available'), disabled: t('未启用', 'Disabled'),
    offline: t('不可用', 'Unavailable'), redirect: t('重定向', 'Redirect'),
    'identity-changed': t('身份异常', 'Identity mismatch')
  };
  const status = ['http', 'https'].map(scheme => {
    const value = w.protocols?.[scheme]?.status;
    const label = states[value] || (entries[scheme] ? states.online : t('未验证', 'Unverified'));
    return scheme.toUpperCase() + ' ' + label;
  }).join(' · ');
  return '<div style="font-size:12px;color:var(--text-secondary);line-height:1.6">' +
    escapeHtml(mode + ' · ' + status) + '</div>';
}

async function loadWorlds() {
  const container = document.getElementById('worlds-content');
  if (!container) return;
  container.innerHTML = '<div class="loading" data-i18n="adminWorld.loading">加载中...</div>';
  if (typeof applyAdminTranslations === 'function') applyAdminTranslations(container);
  try {
    const token = localStorage.getItem('adminToken');
    const keyword = (document.getElementById('worlds-search')?.value || '').trim().toLowerCase();
    const r = await fetch('/api/federation/worlds', { headers: { 'Authorization': `Bearer ${token}` } });
    const data = await r.json();
    if (!data.success) { container.innerHTML = `<div class="empty-state">${window.i18n.t('adminWorld.loadFailed').replace('{{message}}', data.error)}</div>`; return; }
    let worlds = data.worlds || [];
    if (keyword) worlds = worlds.filter(w => w.worldName?.toLowerCase().includes(keyword) || w.worldUrl?.toLowerCase().includes(keyword));
    if (!worlds.length) { container.innerHTML = '<div class="empty-state" data-i18n="adminWorld.noTrustedWorlds">暂无已信任的世界，点击右上角"➕ 添加世界"发起握手</div>'; if (typeof applyAdminTranslations === 'function') applyAdminTranslations(container); return; }
    // 【2026-10-31】端点重复统计：同一地址（忽略 http/https）出现多条 = 历史遗留，标黄提示人工删
    const endpointCount = new Map();
    worlds.forEach(w => {
      const k = w.endpointKey || w.worldUrl || w.worldId;
      endpointCount.set(k, (endpointCount.get(k) || 0) + 1);
    });
    container.innerHTML = `
      <table class="data-table">
        <thead><tr><th data-i18n="adminWorld.worldName">世界名称</th><th data-i18n="adminWorld.worldURL">世界URL</th><th data-i18n="adminWorld.worldID">世界ID</th><th data-i18n="adminWorld.colActions">操作</th></tr></thead>
        <tbody>${worlds.map(w => {
          const epKey = w.endpointKey || w.worldUrl || w.worldId;
          const isDup = (endpointCount.get(epKey) || 0) > 1;
          const dupBadge = isDup
            ? `<span style="background:#f59e0b;color:#fff;border-radius:4px;padding:1px 6px;font-size:11px;margin-right:6px" title="${escapeHtml(epKey)}">${window.i18n.t('adminWorld.duplicate')}</span>`
            : '';
          const identityBadge = w.identityChanged
            ? `<span style="background:#ef4444;color:#fff;border-radius:4px;padding:1px 6px;font-size:11px;margin-right:6px">${window.i18n.t('adminWorld.identityChanged')}</span>`
            : '';
          return `
          <tr>
            <td>${dupBadge}${identityBadge}${escapeHtml(w.worldName) || window.i18n.t('adminWorld.unknown')}</td>
            <td><a href="${escapeHtml(w.worldUrl)}" target="_blank" style="color:var(--blue)">${escapeHtml(w.worldUrl)}</a>${trustedWorldProtocols(w)}</td>
            <td style="font-size:11px;color:var(--text-secondary)">${escapeHtml(w.worldId)}</td>
            <td>
              <button class="btn btn-sm" onclick="rebindTrustedWorld('${escapeHtml(w.worldId)}')" data-i18n="adminWorld.rebind">重新绑定</button>
              <button class="btn btn-sm btn-danger" onclick="removeTrustedWorld('${escapeHtml(w.worldId)}')" data-i18n="adminWorld.remove">移除</button>
            </td>
          </tr>`;
        }).join('')}
        </tbody>
      </table>`;
    if (typeof applyAdminTranslations === 'function') applyAdminTranslations(container);
  } catch(e) { container.innerHTML = `<div class="empty-state">${window.i18n.t('adminWorld.loadFailed').replace('{{message}}', e.message)}</div>`; }
}

async function removeTrustedWorld(worldId) {
  if (!confirm(window.i18n.t('adminWorld.confirmRemoveWorld'))) return;
  const token = localStorage.getItem('adminToken');
  try {
    const r = await fetch(`/api/federation/worlds/${worldId}`, {
      method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await r.json();
    if (data.success) { showToast(window.i18n.t('adminWorld.worldRemoved')); loadWorlds(); }
    else showToast(window.i18n.t('adminWorld.removeFailed').replace('{{message}}', data.error), 'error');
  } catch(e) { showToast(window.i18n.t('adminWorld.operationFailed').replace('{{message}}', e.message), 'error'); }
}

// 【2026-10-31】重新绑定：向该地址取对方当前身份，原地改绑（旧 world_id 自动失效，不新增记录）
async function rebindTrustedWorld(worldId) {
  if (!confirm(window.i18n.t('adminWorld.rebindConfirm'))) return;
  const token = localStorage.getItem('adminToken');
  try {
    const r = await fetch(`/api/federation/worlds/${worldId}/rebind`, {
      method: 'POST', headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await r.json();
    if (data.success) {
      const msg = data.renamed
        ? window.i18n.t('adminWorld.rebindRenamed')
            .replace('{{oldId}}', data.oldWorldId)
            .replace('{{newId}}', data.newWorldId)
        : window.i18n.t('adminWorld.rebindUnchanged');
      showToast(msg);
      loadWorlds();
    } else {
      showToast(window.i18n.t('adminWorld.rebindFailed').replace('{{message}}', data.error || ''), 'error');
    }
  } catch(e) { showToast(window.i18n.t('adminWorld.operationFailed').replace('{{message}}', e.message), 'error'); }
}

function getStatusIcon(status) {
  switch (status) {
    case 'online': return window.i18n.t('adminWorld.statusOnline');
    case 'warning': return window.i18n.t('adminWorld.statusWarning');
    case 'offline': return window.i18n.t('adminWorld.statusOffline');
    default: return window.i18n.t('adminWorld.statusUnknown');
  }
}

async function checkWorldHealth(worldId) {
  try {
    await apiRequest(`/admin/worlds/${worldId}/health`);
    alert(window.i18n ? window.i18n.t('adminFed.fedHealthCheckDone') : '状态检查完成');
    loadWorlds();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('adminFed.fedHealthCheckFailed', { message: error.message }) : '检查失败: ' + error.message);
  }
}

async function removeWorld(worldId) {
  if (!confirm(window.i18n ? window.i18n.t('adminWorld.confirmRemoveWorld') : '确定要移除这个世界吗？')) return;
  
  try {
    await apiRequest(`/admin/worlds/${worldId}`, { method: 'DELETE' });
    alert(window.i18n ? window.i18n.t('adminWorld.worldRemoved') : '世界移除成功！');
    loadWorlds();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('adminWorld.removeFailed', { message: error.message }) : '移除失败: ' + error.message);
  }
}

// ==================== 传送日志 ====================

const logQuery = {page:1,pageSize:20,search:'',version:0};
async function loadLogs() {
  const container = document.getElementById('logs-content');
  const version = ++logQuery.version;
  const {page,pageSize,search} = logQuery;
  const params = new URLSearchParams({page,pageSize,search,filter:document.getElementById('logs-filter').value});
  container.setAttribute('aria-busy','true');
  try {
    const result = await apiRequest('/admin/portal-logs?' + params);
    if (version !== logQuery.version) return;
    logQuery.page = result.page;
    renderLogs(result.rows,result.page,result.pageSize,result.total);
  } catch (error) {
    if (version !== logQuery.version) return;
    portalLogPage = null;
    AdminPagination.clear(container);
    container.className='empty';
    container.textContent=adminText('加载失败，点击刷新重试','Loading failed. Refresh to retry.');
  } finally {
    if (version === logQuery.version) container.removeAttribute('aria-busy');
  }
}

function doLogSearch() {
  logQuery.search = document.getElementById('logs-search').value.trim();
  logQuery.page = 1;
  loadLogs();
}

function renderLogs(logs, currentPage, limit, total) {
  portalLogPage = [logs,currentPage,limit,total];
  const container = document.getElementById('logs-content');
  container.className = 'table-wrap';
  const label = key => window.i18n.t('adminWorld.' + key);
  const columns = ['logTime','logUser','logCharacter','logPortal','logType'];
  container.innerHTML = !logs.length ? '<div class="empty">'+label('logNoLogs')+'</div>' :
    `<table><thead><tr>${columns.map(col=>'<th>'+label(col)+'</th>').join('')}</tr></thead>
    <tbody>${logs.map(log => `<tr>
      <td>${new Date(log.used_at).toLocaleString(PortalLocale.locale())}</td>
      <td>${escapeHtml(log.username)}</td>
      <td>${escapeHtml(log.character_name)}</td>
      <td>${escapeHtml(PortalLocale.field({name:log.portal_name, translations:log.translations, portal_type:log.portal_type}))}</td>
      <td><span class="badge badge-blue">${log.portal_type === 'scene' ? PortalLocale.t('场景','Scene') : label(log.portal_type === 'local' ? 'logLocal' : 'logRemote')}</span></td>
    </tr>`).join('')}</tbody></table>`;
  AdminPagination.mount(container, {page:currentPage,pageSize:limit,total,
    onChange(page,pageSize){Object.assign(logQuery,{page,pageSize});loadLogs();}
  });
}

async function loadWorldStats() {
  try {
    const timeRange = document.getElementById('stats-time-range').value;
    const stats = await apiRequest(`/admin/federation-stats?days=${timeRange}`);
    renderWorldStats(stats);
  } catch (error) {
    document.getElementById('world-stats-content').innerHTML = 
      `<div class="empty">${window.i18n.t('adminWorld.loadFailed').replace('{{message}}', error.message)}</div>`;
  }
}

async function renderWorldStats(stats) {
  const container = document.getElementById('world-stats-content');
  
  const html = `
    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 20px; margin-bottom: 30px;">
      <div class="stat-card">
        <div class="value">${stats.totalTeleports || 0}</div>
        <div class="label" data-i18n="adminWorld.totalTeleports">总传送次数</div>
      </div>
      <div class="stat-card">
        <div class="value">${stats.totalUsers || 0}</div>
        <div class="label" data-i18n="adminWorld.activeUsers">活跃用户</div>
      </div>
      <div class="stat-card">
        <div class="value">${stats.totalWorlds || 0}</div>
        <div class="label" data-i18n="adminWorld.connectedWorlds">连接世界</div>
      </div>
      <div class="stat-card">
        <div class="value">${stats.averageTime || '0s'}</div>
        <div class="label" data-i18n="adminWorld.averageStayTime">平均停留时间</div>
      </div>
    </div>
    
    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 30px; margin-bottom: 30px;">
      <div class="chart-container">
        <h3 data-i18n="adminWorld.teleportTrend">传送量趋势</h3>
        <canvas id="teleport-trend-chart" height="250"></canvas>
      </div>
      <div class="chart-container">
        <h3 data-i18n="adminWorld.worldHeatRank">世界热度排行</h3>
        <canvas id="world-heat-chart" height="250"></canvas>
      </div>
    </div>
    
    <div class="chart-container">
      <h3 data-i18n="adminWorld.teleportFlowAnalysis">传送流向分析</h3>
      <canvas id="teleport-flow-chart" height="300"></canvas>
    </div>
  `;
  
  container.innerHTML = html;
  if (typeof applyAdminTranslations === 'function') applyAdminTranslations(container);
  
  // 先加载 Chart.js，再渲染图表
  if (typeof loadChartJS === 'function') {
    try {
      await loadChartJS();
    } catch (e) {
      console.error('加载 Chart.js 失败:', e);
      return;
    }
  }
  
  // 渲染图表
  renderTeleportTrendChart(stats.teleportTrend || []);
  renderWorldHeatChart(stats.worldHeat || []);
  renderTeleportFlowChart(stats.teleportFlow || []);
}

function renderTeleportTrendChart(data) {
  const ctx = document.getElementById('teleport-trend-chart').getContext('2d');
  
  new Chart(ctx, {
    type: 'line',
    data: {
      labels: data.map(item => item.date),
      datasets: [{
        label: window.i18n.t('adminWorld.teleportCount'),
        data: data.map(item => item.count),
        borderColor: '#00ff00',
        backgroundColor: 'rgba(0, 255, 0, 0.1)',
        borderWidth: 2,
        fill: true,
        tension: 0.4
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: {
          display: false
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: {
            color: 'rgba(0, 255, 0, 0.1)'
          },
          ticks: {
            color: '#e6edf3'
          }
        },
        x: {
          grid: {
            color: 'rgba(0, 255, 0, 0.1)'
          },
          ticks: {
            color: '#e6edf3'
          }
        }
      }
    }
  });
}

function renderWorldHeatChart(data) {
  const ctx = document.getElementById('world-heat-chart').getContext('2d');
  
  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: data.map(item => item.worldName),
      datasets: [{
        label: window.i18n.t('adminWorld.visitCount'),
        data: data.map(item => item.count),
        backgroundColor: '#00ff00',
        borderColor: '#00cc00',
        borderWidth: 1
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: {
          display: false
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: {
            color: 'rgba(0, 255, 0, 0.1)'
          },
          ticks: {
            color: '#e6edf3'
          }
        },
        x: {
          grid: {
            color: 'rgba(0, 255, 0, 0.1)'
          },
          ticks: {
            color: '#e6edf3'
          }
        }
      }
    }
  });
}

function renderTeleportFlowChart(data) {
  const ctx = document.getElementById('teleport-flow-chart').getContext('2d');
  
  new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: data.map(item => item.sourceWorld),
      datasets: [{
        data: data.map(item => item.count),
        backgroundColor: [
          '#00ff00',
          '#58a6ff',
          '#bc8cff',
          '#ff4444',
          '#ff8c00',
          '#ffd700'
        ],
        borderWidth: 1,
        borderColor: '#161b22'
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: {
          position: 'right',
          labels: {
            color: '#e6edf3'
          }
        }
      }
    }
  });
}














// ==================== 退出 ====================

function logout() {
  if (confirm('确定要退出管理后台吗？')) {
    localStorage.removeItem('token');
    localStorage.removeItem('adminToken');
    localStorage.removeItem('adminUser');
    window.location.href = '/admin_login.html';
  }
}
