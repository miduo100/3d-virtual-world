/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 管理后台 JavaScript

const API_BASE = '/api';
let currentPortalId = null;

// 检查管理员登录状态
function checkAuth() {
  const token = localStorage.getItem('adminToken');
  if (!token) {
    window.location.href = '/admin_login.html';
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
    window.location.href = '/admin_login.html';
    throw new Error('Unauthorized');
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

// 初始化
window.addEventListener('DOMContentLoaded', async () => {
  if (!checkAuth()) return;
  
  // 优先加载关键数据，避免同时发起过多请求
  try {
    await loadStats();
  } catch (e) {
    console.error('加载统计失败:', e);
  }
  
  // 其他数据延迟加载
  setTimeout(() => {
    try {
      loadUsers();
    } catch (e) {}
  }, 100);
  
  setTimeout(() => {
    try {
      loadPortals();
    } catch (e) {}
  }, 200);
  
  setTimeout(() => {
    try {
      loadWorlds();
    } catch (e) {}
  }, 300);
  
  // 日志最后加载或按需加载
});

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

// ==================== 统计信息 ====================

/** 秒 → 人类可读（45s / 3m 20s / 1h 12m） */
function fmtDuration(sec) {
  if (!sec || sec < 0) return '—';
  if (sec < 60) return sec + 's';
  const m = Math.floor(sec / 60);
  if (m < 60) return m + 'm ' + (sec % 60) + 's';
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
}

/**
 * 访客访问统计（口径：真的进了世界才算一次访问）
 * 当前在线取 WS 内存，其余按北京时间切日聚合
 */
async function loadVisitorStats() {
  try {
    const vs = await apiRequest('/admin/visitor-stats?days=7');
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    const online = vs.online || { total: 0, guest: 0, user: 0 };
    set('stat-online', online.total);
    set('stat-online-sub', `游客 ${online.guest} · 用户 ${online.user}`);

    const today = vs.today || { uv: 0, guest_uv: 0, user_uv: 0, sessions: 0 };
    set('stat-visitors', today.uv);
    set('stat-visitors-sub', `游客 ${today.guest_uv} · 登录 ${today.user_uv} · 会话 ${today.sessions}`);

    const avg = vs.avg || { guest: {}, user: {} };
    set('stat-avg-stay', fmtDuration(avg.guest && avg.guest.avgSec));
    set('stat-avg-stay-sub', `游客中位 ${fmtDuration(avg.guest && avg.guest.medianSec)} · 登录 ${fmtDuration(avg.user && avg.user.avgSec)}`);

    const ratio = today.uv ? Math.round((today.guest_uv / today.uv) * 100) : null;
    set('stat-guest-ratio', ratio === null ? '—' : ratio + '%');
    set('stat-guest-ratio-sub', `近 ${vs.windowDays || 7} 天已结束 ${(avg.guest && avg.guest.closed) || 0} 场游客会话`);
  } catch (error) {
    console.error('加载访客统计失败:', error);
  }
}

async function loadStats() {
  try {
    const stats = await apiRequest('/admin/stats');
    document.getElementById('stat-users').textContent = stats.users.count;
    document.getElementById('stat-characters').textContent = stats.characters.count;
    document.getElementById('stat-buildings').textContent = stats.buildings.count;
    document.getElementById('stat-portals').textContent = stats.portals.count;
    document.getElementById('stat-worlds').textContent = stats.remoteWorlds.count;
    document.getElementById('stat-teleports').textContent = stats.totalTeleports.count;
    document.getElementById('stat-today').textContent = stats.todayTeleports.count;
  } catch (error) {
    console.error('加载统计失败:', error);
  }

  // 访客统计单独兜底：即使上面 /admin/stats 挂了，在线和停留也能显示
  loadVisitorStats();
}

// ==================== 传送门管理 ====================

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
            <td>${escapeHtml(p.name)}${p.description && String(p.description).trim() ? '' : ' <span class="badge badge-inactive" title="未填描述：AI 读不到这个传送门的用途（编辑器弹窗里可补）">🤖 未填</span>'}</td>
            <td><span class="badge badge-${p.portal_type}">${p.portal_type === 'local' ? t('adminFed.fedLocal') : (p.portal_type === 'scene' ? '场景' : t('adminFed.fedRemote'))}</span></td>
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
  if (p.portal_type === 'scene') return '场景：' + escapeHtml(p.target_scene_slug || '(未绑定场景)');
  if (p.portal_type !== 'remote') return formatPosition(p.target_position);
  const name = escapeHtml(p.target_world_name || p.target_world_url || '(未配置目标世界)');
  const pos = formatPosition(p.target_position);
  return pos === '-' ? `${name}（出生点）` : `${name} @ ${pos}`;
}

function showCreatePortalModal() {
  currentPortalId = null;
  document.getElementById('portalModalTitle').textContent = window.i18n ? window.i18n.t('adminFed.fedPortalModalTitle') : '创建传送门';
  document.getElementById('portalForm').reset();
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
  sel.innerHTML = '<option value="">加载中…</option>';
  if (hint) hint.textContent = '';
  try {
    const data = await apiRequest('/scene/list');
    // 2026-12-21：取消作品类型二选一，任何已上传作品都能绑到创世门（后端本就不校验 kind）
    const scenes = ((data && data.scenes) || []);
    if (!scenes.length) {
      sel.innerHTML = '<option value="">（还没有上传 AI 作品）</option>';
      if (hint) hint.textContent = '先到「AI 作品接入」页把一个 zip 作品接进来，再回来建门。';
    } else {
      sel.innerHTML = '<option value="">请选择目标作品…</option>' + scenes.map(s => {
        const slug = escapeHtml(s.slug || '');
        const name = escapeHtml(s.name || s.slug || '');
        return `<option value="${slug}">${name}（${slug}）</option>`;
      }).join('');
    }
    if (selectedSlug) {
      const has = Array.from(sel.options).some(o => o.value === selectedSlug);
      if (!has) {
        const opt = document.createElement('option');
        opt.value = selectedSlug;
        opt.textContent = selectedSlug + '（当前绑定，可能已停用或删除）';
        sel.appendChild(opt);
      }
      sel.value = selectedSlug;
    }
  } catch (e) {
    sel.innerHTML = '<option value="">加载失败：' + escapeHtml(e.message || '') + '</option>';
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
  if (label) label.textContent = isRemote ? '落地坐标 (x, y, z)' : '目标位置 (x, y, z)';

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

  sel.innerHTML = '<option value="">加载中…</option>';
  if (hint) hint.textContent = '';

  try {
    const data = await apiRequest('/federation/worlds');
    const worlds = (data && Array.isArray(data.worlds)) ? data.worlds : [];
    _portalTargetWorlds = worlds;

    if (!worlds.length) {
      sel.innerHTML = '<option value="">（没有已握手的世界）</option>';
      if (hint) hint.textContent = '还没有和任何世界建立信任。请先到「联邦与传送 → 受信任世界」握手，再回来建跨服门。';
      syncPortalManualMode(true);
      return;
    }

    sel.innerHTML = '<option value="">请选择目标世界…</option>' + worlds.map(w => {
      const url = escapeHtml(w.worldUrl || '');
      const name = escapeHtml(w.worldName || w.worldUrl || '');
      return `<option value="${url}" data-name="${escapeHtml(w.worldName || '')}">${name} — ${url}</option>`;
    }).join('');
    syncPortalManualMode(false);
  } catch (e) {
    sel.innerHTML = '<option value="">加载失败</option>';
    if (hint) hint.textContent = '加载已握手世界失败：' + e.message + '（可临时在下方手填 URL）';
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

  if (!sel.value) { hint.textContent = ''; return; }

  // 选中了已握手世界 → 收起手输兜底，避免两处值打架
  syncPortalManualMode(false);
  document.getElementById('portal-target-url-manual').value = '';
  document.getElementById('portal-target-name-manual').value = '';

  const w = _portalTargetWorlds.find(x => x.worldUrl === sel.value);
  hint.textContent = (w && w.identityChanged)
    ? '⚠️ 对方世界自报的 worldId 与本地记录不一致，建议先到联邦面板点「重新绑定」，否则传送会验签失败。'
    : '';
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
          hint.textContent = '⚠️ 这扇门指向的世界已不在信任列表（可能已解绑或改了地址）。原值已保留，可直接保存；要正常传送请先重新握手。';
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
      alert('传送门位置必须填完整的 X / Y / Z（数字）');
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
        alert('场景传送门必须选择一个目标场景。');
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
        alert('本地传送门必须填完整的目标位置 X / Y / Z');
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
          if (!confirm('这个目标世界还没握手，传送时会验签失败（点门进不去）。\n确定要这样保存吗？（建议先到联邦面板握手）')) return;
        }
      }

      if (!worldUrl) {
        alert('请选择目标世界（下拉里只列出已握手的世界）。列表为空的话，先到「联邦与传送 → 受信任世界」握手，或在下方手填 URL。');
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
          alert('落地方式选了「指定坐标」，就必须填完整的 X / Y / Z。想落到对方出生点，请把落地方式改成「对方世界出生点」。');
          return;
        }
        data.target_position = tp;
      } else {
        // 出生点模式：DB 里存 NULL，目标世界用自己的 world_spawn_point
        data.target_position = null;
      }
    }

    const portalId = document.getElementById('portal-id').value;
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
    loadStats();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('adminFed.fedPortalSaveFailed', { message: error.message }) : '保存失败: ' + error.message);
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
    loadStats();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('adminFed.fedPortalDeleteFailed', { message: error.message }) : '删除失败: ' + error.message);
  }
}

// ==================== 用户管理 ====================

async function loadUsers() {
  try {
    const users = await apiRequest('/admin/users');
    renderUsers(users);
  } catch (error) {
    const msg = window.i18n ? window.i18n.tp('admin.usersLoadFailed', { message: error.message }) : `加载失败: ${error.message}`;
    document.getElementById('users-content').innerHTML = 
      `<div class="empty">${msg}</div>`;
  }
}

function renderUsers(users) {
  const container = document.getElementById('users-content');
  
  const userList = Array.isArray(users) ? users : (Array.isArray(users?.users) ? users.users : []);

  const t = (key) => window.i18n ? window.i18n.t(key) : key;
  const tp = (key, params) => window.i18n ? window.i18n.tp(key, params) : key;
  
  if (userList.length === 0) {
    container.innerHTML = `<div class="empty">${t('admin.usersNoUsers')}</div>`;
    return;
  }

  const html = `
    <table>
      <thead>
        <tr>
          <th>${t('admin.usersColId')}</th>
          <th>${t('admin.usersColUsername')}</th>
          <th>${t('admin.usersColEmail')}</th>
          <th>${t('admin.usersColCharacterName')}</th>
          <th>${t('admin.usersColLevel')}</th>
          <th>${t('admin.usersColRole')}</th>
          <th>${t('admin.usersColRegistered')}</th>
          <th>${t('admin.usersColActions')}</th>
        </tr>
      </thead>
      <tbody>
        ${userList.map(u => {
          const roleBadge = u.role === 'admin' ? t('admin.usersAdminBadge') : t('admin.usersUserBadge');
          const toggleBtn = u.role === 'admin' ? t('admin.usersSetAsUser') : t('admin.usersSetAsAdmin');
          return `
          <tr>
            <td>${u.id}</td>
            <td>${escapeHtml(u.username)}</td>
            <td>${escapeHtml(u.email)}</td>
            <td>${escapeHtml(u.character_name || '-')}</td>
            <td>${u.level || '-'}</td>
            <td><span class="badge badge-${u.role}">${roleBadge}</span></td>
            <td>${new Date(u.created_at).toLocaleDateString()}</td>
            <td>
              <div class="action-btns">
                <button class="btn" onclick="toggleUserRole('${u.id}', '${u.role}')">${toggleBtn}</button>
                <button class="btn btn-danger" onclick="deleteUser('${u.id}')">${t('admin.usersDelete')}</button>
              </div>
            </td>
          </tr>
        `}).join('')}
      </tbody>
    </table>
  `;
  
  container.innerHTML = html;
}

async function toggleUserRole(userId, currentRole) {
  const newRole = currentRole === 'admin' ? 'user' : 'admin';
  const roleName = newRole === 'admin' 
    ? (window.i18n ? window.i18n.t('admin.usersAdminRole') : '管理员')
    : (window.i18n ? window.i18n.t('admin.usersNormalUser') : '普通用户');
  
  const confirmMsg = window.i18n 
    ? window.i18n.tp('admin.usersRoleChangeConfirm', { role: roleName })
    : `确定要将用户角色改为 ${roleName} 吗？`;
  if (!confirm(confirmMsg)) return;
  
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

async function deleteUser(userId) {
  if (!confirm(window.i18n ? window.i18n.t('admin.usersDeleteConfirm') : '确定要删除这个用户吗？此操作不可恢复！')) return;
  
  try {
    await apiRequest(`/admin/users/${userId}`, { method: 'DELETE' });
    alert(window.i18n ? window.i18n.t('admin.usersUserDeleted') : '用户删除成功！');
    loadUsers();
    loadStats();
  } catch (error) {
    alert(window.i18n ? window.i18n.tp('admin.usersDeleteFailed', { message: error.message }) : '删除失败: ' + error.message);
  }
}

// ==================== 受信任世界（联邦） ====================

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
            <td><a href="${escapeHtml(w.worldUrl)}" target="_blank" style="color:var(--blue)">${escapeHtml(w.worldUrl)}</a></td>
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

let logsCurrentPage = 1;
let logsSearchTerm = '';   // 用户主动搜索词（防浏览器自动填充污染输入框）

async function loadLogs() {
  try {
    const searchTerm = logsSearchTerm;   // 不直接读 DOM 的 .value，避免浏览器自动填充
    const filter = document.getElementById('logs-filter')?.value || 'all';
    const page = logsCurrentPage;
    const limit = 50;
    
    const logs = await apiRequest(`/admin/portal-logs?limit=${limit}&page=${page}&search=${encodeURIComponent(searchTerm)}&filter=${filter}`);
    renderLogs(logs, page, limit);
  } catch (error) {
    document.getElementById('logs-content').innerHTML = 
      `<div class="empty">${window.i18n.t('adminWorld.loadFailed').replace('{{message}}', error.message)}</div>`;
  }
}

// 用户主动点击"搜索"时同步搜索词
function doLogSearch() {
  logsSearchTerm = document.getElementById('logs-search')?.value || '';
  logsCurrentPage = 1;
  loadLogs();
}

function renderLogs(logs, currentPage, limit) {
  const container = document.getElementById('logs-content');
  
  if (logs.length === 0) {
    container.innerHTML = '<div class="empty" data-i18n="adminWorld.logNoLogs">暂无传送日志</div>';
    if (typeof applyAdminTranslations === 'function') applyAdminTranslations(container);
    return;
  }

  const html = `
    <div style="margin-bottom: 15px;">
      <table>
        <thead>
          <tr>
            <th data-i18n="adminWorld.logTime">时间</th>
            <th data-i18n="adminWorld.logUser">用户</th>
            <th data-i18n="adminWorld.logCharacter">角色</th>
            <th data-i18n="adminWorld.logPortal">传送门</th>
            <th data-i18n="adminWorld.logType">类型</th>
          </tr>
        </thead>
        <tbody>
          ${logs.map(log => `
            <tr>
              <td>${new Date(log.used_at).toLocaleString()}</td>
              <td>${escapeHtml(log.username)}</td>
              <td>${escapeHtml(log.character_name)}</td>
              <td>${escapeHtml(log.portal_name)}</td>
              <td><span class="badge badge-${log.portal_type}">${log.portal_type === 'local' ? window.i18n.t('adminWorld.logLocal') : window.i18n.t('adminWorld.logRemote')}</span></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    <div style="display: flex; justify-content: center; align-items: center; gap: 10px; margin-top: 15px;">
      <button class="btn btn-sm" onclick="changePage(${parseInt(currentPage) - 1})" ${parseInt(currentPage) === 1 ? 'disabled' : ''} data-i18n="adminWorld.logPagePrev">上一页</button>
      <span>${window.i18n.t('adminWorld.logPageOf').replace('{{current}}', currentPage)}</span>
      <button class="btn btn-sm" onclick="changePage(${parseInt(currentPage) + 1})" data-i18n="adminWorld.logPageNext">下一页</button>
      <select id="logs-page" onchange="changePage(this.value)">
        ${Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}" ${i + 1 === parseInt(currentPage) ? 'selected' : ''}>${i + 1}</option>`).join('')}
      </select>
    </div>
  `;
  
  container.innerHTML = html;
  if (typeof applyAdminTranslations === 'function') applyAdminTranslations(container);
}

function changePage(page) {
  logsCurrentPage = parseInt(page) || 1;
  loadLogs();
}

// ==================== 世界统计 ====================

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
