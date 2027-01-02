/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * adminPets.js —— 后台「🐾 宠物管理」页面（自注入，仿 adminScenesGames.js）
 *
 * 状态筛选 + 列表 + 详情弹层（照片预览 + 下载全部 +
 * 通过/驳回 + GLB 建模 + 坐标 + 下线/隐藏/删除）+ 行为轮播设置卡片。
 * 容器 #page-pets 由 admin.html 提供（空壳），本文件只注入内容。
 */
(function () {
  'use strict';
  var API = '/api/admin/pets';
  var PAGE_SIZE = 50; // P2-c 后台分页每页条数
  var state = { tab: 'pending', pets: [], behavior: null, qr: null, detailId: null, detail: null, anims: [], page: 1, total: 0, statusCounts: null };

  function adminToken() { return localStorage.getItem('adminToken') || ''; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }
  function fmtTime(t) { if (!t) return '-'; try { return new Date(t).toLocaleString(); } catch (e) { return String(t); } }
  // 统一坐标格式 X:x Y:y Z:z —— 与传送门粘贴助手（adminPortalPaste.js）/编辑器一致，可直接 Ctrl+V 粘进传送门
  function fmtCoord(x, y, z) {
    var n = function (v) { return Number.isFinite(Number(v)) ? Number(Number(v).toFixed(2)) : 0; };
    return 'X:' + n(x) + ' Y:' + n(y) + ' Z:' + n(z);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }
  function copyCoord(x, y, z) {
    var s = fmtCoord(x, y, z);
    copyText(s);
    if (window.showToast) window.showToast((adminText("已复制坐标", "Coordinates copied") + ' ') + s + adminText("，可直接粘到传送门", ". Paste them into the portal form."), 'success');
    else window.alert(adminText("已复制坐标：", "Coordinates copied: ") + s + adminText('\n可直接粘贴到传送门 X/Y/Z 输入框', "\nPaste directly into the portal XYZ fields."));
    return s;
  }
  const statuses = {
    all: ['全部', 'All', 'grid'],
    pending: ['待审', 'Pending', 'clock'],
    building: ['建模中', 'Modeling', 'cube'],
    ready: ['已上线', 'Live', 'check'],
    rejected: ['已驳回', 'Rejected', 'cross']
  };
  const icons = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    cube: '<path d="M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5m-9 5v10"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    cross: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/>',
    refresh: '<path d="M20 5v5h-5M4 19v-5h5M4 9a8.5 8.5 0 0 1 16 1M4 14a8.5 8.5 0 0 0 16 1"/>',
    copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1"/>',
    upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
    cycle: '<path d="m15 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h13M9 22l-4-4 4-4m12-1v2a3 3 0 0 1-3 3H5"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h4v4m0-7v.1M14 17v4h3M6.5 6.5h.1m10.9 0h.1m-11.1 11h.1"/>',
    bin: '<path d="M3 6h18m-12 0V3h6v3M5 6l1 14q0 1 2 1h8q2 0 2-1v-1l1-13M10 10v7m4-7v7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="m5 5 14 14M19 5 5 19"/>',
    paw: '<ellipse cx="5" cy="10" rx="2" ry="2.6"/><ellipse cx="9.5" cy="5.5" rx="1.8" ry="2.5"/><ellipse cx="15" cy="5.5" rx="1.8" ry="2.5"/><ellipse cx="19.5" cy="10.5" rx="2" ry="2.6"/><path d="M6 17c1-2 3-6 6-6s5 4 6 6c1 3-1 5-4 4l-2-.5-2 .5c-3 1-5-1-4-4Z"/>'
  };
  function icon(name) {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
  }
  function statusBadge(s) {
    const label = statuses[s];
    return label ? `<span class="pet-status pet-${s}">${adminLabel(label[0], label[1])}</span>` : esc(s);
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ 'Accept': 'application/json' }, opts.headers || {});
    headers['Authorization'] = 'Bearer ' + adminToken();
    var init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined && !(opts.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    } else if (opts.body instanceof FormData) {
      init.body = opts.body;
    }
    var res = await fetch(path, init);
    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok || (data && data.success === false)) {
      throw new Error((data && data.error) || ((adminText("请求失败 HTTP", "Request failed HTTP") + ' ') + res.status));
    }
    return data || {};
  }

  // ==================== 页面骨架 ====================
  function ensureSkeleton() {
    const page = document.getElementById('page-pets');
    if (!page) return false;
    if (page.dataset.ready === '1') return true;
    page.dataset.ready = '1';
    page.innerHTML = `
      <section class="pet-panel" id="pets-review">
        <div class="pet-toolbar">
          <div id="pets-tabs" role="group" aria-label="${adminText('审核状态', 'Review status')}"></div>
          <button type="button" id="pets-refresh">${icon('refresh')}${adminLabel('刷新', 'Refresh')}</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr>
              <th>${adminLabel('宠物', 'Pet')}</th>
              <th>${adminLabel('上传者 / 来源', 'Uploader / origin')}</th>
              <th>${adminLabel('照片 / 模型', 'Photos / model')}</th>
              <th>${adminLabel('世界坐标', 'Coordinates')}</th>
              <th>${adminLabel('状态', 'Status')}</th>
              <th>${adminLabel('提交时间', 'Submitted')}</th>
              <th>${adminLabel('操作', 'Actions')}</th>
            </tr></thead>
            <tbody id="pets-tbody"></tbody>
          </table>
        </div>
        <div class="pet-foot">
          <div class="pet-note">${icon('info')}${adminLabel('审核通过后先展示照片。上传带动画的 GLB 并标记完成后，宠物将以 3D 模型展示。', 'Approval publishes the photo. Upload an animated GLB and mark it complete to display the 3D model.')}</div>
          <div id="pets-pager"></div>
        </div>
      </section>
      <div class="pet-settings">
        <section class="pet-panel" id="pets-behavior"></section>
        <section class="pet-panel" id="pets-qr"></section>
      </div>
      <dialog id="pets-mask" aria-labelledby="pt-title"></dialog>`;
    page.querySelector('#pets-refresh').addEventListener('click', loadList);
    page.querySelector('#pets-mask').addEventListener('close', () => window.PetAudio?.stopPreview());
    return true;
  }

  // 切换列表时保留未保存的轮播设置和已选择的二维码。
  function load() {
    if (!ensureSkeleton()) return;
    return Promise.all([loadList(), loadQr(), loadBehavior()]);
  }

  let listRequest = 0;
  async function loadList() {
    const request = ++listRequest;
    const review = document.getElementById('pets-review');
    review.setAttribute('aria-busy', 'true');
    state.listError = false;
    const query = new URLSearchParams({ page: state.page, limit: PAGE_SIZE });
    if (state.tab !== 'all') query.set('status', state.tab);
    try {
      const d = await api(API + '?' + query);
      if (request !== listRequest) return;
      // 首次进入优先待审。待审为零且有其他记录时，直接展示全部。
      if (!state.statusCounts && state.tab === 'pending' && !d.total && d.statusCounts?.all > 0) {
        state.tab = 'all';
        return loadList();
      }
      if (!d.pets?.length && state.page > 1 && d.total > 0) {
        const last = Math.ceil(d.total / PAGE_SIZE);
        if (last < state.page) {
          state.page = last;
          return loadList();
        }
      }
      state.pets = d.pets || [];
      state.total = d.total || 0;
      if (d.statusCounts) state.statusCounts = d.statusCounts;
    } catch (e) {
      if (request !== listRequest) return;
      state.listError = true;
      state.pets = [];
      state.total = 0;
    }
    review.setAttribute('aria-busy', 'false');
    renderTabs();
    renderList();
    renderPager();
  }

  function renderTabs() {
    const tabs = document.getElementById('pets-tabs');
    if (!tabs) return;
    const focused = tabs.contains(document.activeElement);
    tabs.innerHTML = Object.entries(statuses).map(([key, [zh, en, symbol]]) =>
      `<button type="button" data-t="${key}" aria-pressed="${state.tab === key}">
        ${icon(symbol)}${adminLabel(zh, en)}<span class="pet-count">${esc(state.statusCounts?.[key] ?? '–')}</span>
      </button>`).join('');
    if (focused) tabs.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    tabs.querySelectorAll('[data-t]').forEach(button => {
      button.onclick = () => {
        state.tab = button.dataset.t;
        state.page = 1;
        loadList();
      };
    });
  }

  function renderPager() {
    const el = document.getElementById('pets-pager');
    const pages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
    const total = adminText(`共 ${state.total} 只`, `${state.total} pets`);
    el.innerHTML = state.listError ? '' : total;
    if (pages <= 1) return;
    el.innerHTML += `
      <button data-pg="prev" ${state.page <= 1 ? 'disabled' : ''}>${adminLabel('上一页', 'Previous')}</button>
      ${state.page} / ${pages}
      <button data-pg="next" ${state.page >= pages ? 'disabled' : ''}>${adminLabel('下一页', 'Next')}</button>`;
    el.querySelectorAll('[data-pg]').forEach(button => {
      button.onclick = () => {
        state.page += button.dataset.pg === 'prev' ? -1 : 1;
        loadList();
      };
    });
  }

  function modelSummary(p) {
    if (!p.model_url) return adminLabel('未上传 GLB', 'No GLB');
    const size = p.model_size == null ? 'GLB' : fmtBytes(p.model_size);
    return size + ' · ' + Number(p.model_anim_count || 0) + adminText(' 段动画映射', ' mapped clips');
  }

  // 待审、驳回和隐藏的资料保留提交原文，避免同名的公开译文影响审核。
  function publicProfile(p) {
    return !p.hidden && (p.status === 'building' || p.status === 'ready');
  }

  function petRow(p) {
    const display = value => esc(publicProfile(p) ? PlayerText.content('pet', value) : value);
    const message = display(p.message);
    const front = p.photos?.find(photo => photo.slot === 'front') || p.photos?.[0];
    const thumb = front?.thumb ? `<img src="${esc(front.thumb)}" alt="" loading="lazy">` : icon('paw');
    const origin = p.origin_world_name ? esc(p.origin_world_name) : adminLabel('本地', 'Local');
    const coord = p.pos_x == null ? adminLabel('未分配', 'Unassigned') : `
      <button class="pet-coord" data-op="copyCoord" title="${adminText('点击复制坐标，可粘贴到传送门', 'Copy coordinates for the portal')}">
        ${fmtCoord(p.pos_x, p.pos_y, p.pos_z)} ${icon('copy')}
      </button>`;
    const date = new Date(p.created_at);
    const time = p.created_at && !isNaN(date)
      ? `${date.toLocaleDateString()}<small>${date.toLocaleTimeString()}</small>` : '—';
    const hidden = p.hidden ? `<small>${adminLabel('已隐藏', 'Hidden')}</small>` : '';
    const action = (op, label, cls = '') => `<button data-op="${op}" class="${cls}">${label}</button>`;
    let ops;
    if (p.status === 'pending') {
      ops = action('detail', adminLabel('审核', 'Review'), 'pet-primary');
    } else if (p.status === 'building') {
      ops = action('detail', p.model_url ? adminLabel('管理 GLB', 'Manage GLB') : icon('upload') + adminLabel('上传 GLB', 'Upload GLB'), 'pet-accent');
    } else if (p.status === 'ready') {
      ops = action('detail', adminLabel('管理 GLB', 'Manage GLB')) + action('offline', adminLabel('下线', 'Unpublish'));
    } else {
      ops = action('detail', adminLabel('查看', 'View')) + action('del', adminLabel('删除', 'Delete'), 'pet-danger');
    }
    return `<tr data-id="${esc(p.id)}">
      <td><button class="pet-cell" data-op="detail" title="${adminText('查看详情', 'View details')}">
        <span class="pet-thumb">${thumb}</span>
        <span class="pet-bio"><strong>${display(p.name)}</strong><small title="${message}">${message || adminLabel('暂无寄语', 'No message')}</small></span>
      </button></td>
      <td><span class="pet-mobile-label">${adminLabel('上传者 / 来源', 'Uploader / origin')}</span>${esc(p.uploader_nickname || p.uploader_username || '—')}<small>${origin}</small></td>
      <td><span class="pet-mobile-label">${adminLabel('照片 / 模型', 'Photos / model')}</span>${Number(p.photo_count)}${adminText(' 张照片', ' photos')}<small>${modelSummary(p)}</small></td>
      <td><span class="pet-mobile-label">${adminLabel('世界坐标', 'Coordinates')}</span>${coord}</td>
      <td>${statusBadge(p.status)}${hidden}</td>
      <td>${time}</td>
      <td><div class="pet-actions">${ops}</div></td>
    </tr>`;
  }

  function renderList() {
    const tb = document.getElementById('pets-tbody');
    if (!state.pets.length) {
      const text = state.listError ? adminLabel('列表加载失败，请点击刷新重试', 'Could not load pets. Select Refresh to retry.')
        : !state.statusCounts?.all ? adminLabel('还没有宠物提交', 'No pets submitted yet')
        : state.tab === 'pending' ? adminLabel('暂无待审核的宠物', 'No pets awaiting review')
        : adminLabel('此状态下暂无宠物', 'No pets with this status');
      tb.innerHTML = `<tr class="pet-empty"><td colspan="7"><div role="status">${icon(state.listError ? 'info' : 'paw')}${text}</div></td></tr>`;
      return;
    }
    tb.innerHTML = state.pets.map(petRow).join('');
    tb.querySelectorAll('[data-op]').forEach(el => {
      el.onclick = () => {
        const op = el.dataset.op, id = el.closest('tr').dataset.id;
        if (op === 'detail') openDetail(id);
        else if (op === 'offline') offline(id);
        else if (op === 'del') del(id);
        else if (op === 'copyCoord') {
          const pet = state.pets.find(x => String(x.id) === id);
          if (pet) copyCoord(pet.pos_x, pet.pos_y, pet.pos_z);
        }
      };
    });
  }

  // ==================== 详情弹层 ====================
  async function openDetail(id) {
    var mask = document.getElementById('pets-mask');
    if (!mask) return;
    try {
      var d = await api(API + '/' + id);
      state.detailId = id;
      state.detail = d.pet;
      state.anims = [];
      renderDetail(mask);
      mask.showModal();
      mask.scrollTop = 0;
    } catch (e) { window.alert(adminText("加载详情失败：", "Could not open details: ") + e.message); }
  }

  function renderDetail(mask) {
    const p = state.detail;
    const display = value => publicProfile(p) ? PlayerText.contentHtml('pet', value) : esc(value);
    const photos = p.photos || [];
    const big = photos[0];
    const isCopy = !!(p.origin_pet_id || p.origin_world_name);
    const thumbs = photos.map((ph, i) =>
      `<button class="pt-th" data-i="${i}" aria-pressed="${i === 0}" aria-label="${adminText('照片', 'Photo')} ${i+1}"><img src="${esc(ph.thumb)}" alt=""></button>`).join('');
    let workflow = '';
    if (p.status === 'pending') {
      workflow = `
        <section class="pt-workflow">
          <h3>${adminLabel('照片审核', 'Review photos')}</h3>
          <p>${adminLabel('通过后照片立即上线，宠物进入建模阶段。', 'Approving publishes the photo and starts modeling.')}</p>
          <label>${adminLabel('驳回原因（驳回时必填，用户可见）', 'Rejection reason (required for rejection, visible to the user)')}
            <textarea id="pt-reject-reason" rows="2"></textarea>
          </label>
          <div class="pet-actions">
            <button class="pet-primary" data-op="approve">${adminLabel('通过并展示照片', 'Approve and publish photo')}</button>
            <button class="pet-danger" data-op="reject">${adminLabel('驳回', 'Reject')}</button>
          </div>
        </section>`;
    } else if (p.status === 'building' || p.status === 'ready') {
      workflow = `
        <section class="pt-workflow">
          <h3>${adminLabel('GLB 建模', 'GLB model')}</h3>
          <p>${adminLabel('请上传带动画的 GLB 文件，大小不超过 10 MB。', 'Use an animated GLB file up to 10 MB.')}</p>
          <div class="pet-actions">
            <input id="pt-glb-file" type="file" accept=".glb" hidden>
            <button class="pet-accent" data-op="pickGlb">${icon('upload')}${adminLabel('上传 GLB', 'Upload GLB')}</button>
            <span id="pt-glb-name" role="status">${p.model_url && p.model_size != null ? esc(p.model_url.split('/').pop()) + ' · ' : ''}${modelSummary(p)}</span>
          </div>
          <div id="pt-anims"></div>
          <div class="pet-actions">
            <button class="pet-primary" data-op="markReady" ${p.model_url ? '' : 'disabled'}>${adminLabel('标记完成并上线模型', 'Mark complete and publish')}</button>
            <button data-op="delGlb" ${p.model_url ? '' : 'disabled'}>${adminLabel('删除 GLB', 'Delete GLB')}</button>
          </div>
        </section>`;
    } else if (p.reject_reason) {
      workflow = `<section class="pt-workflow"><h3>${adminLabel('驳回原因', 'Rejection reason')}</h3><p>${esc(p.reject_reason)}</p></section>`;
    }

    const coordinates = ['x', 'y', 'z'].map(axis =>
      `<label>${axis.toUpperCase()}<input id="pt-pos-${axis}" value="${esc(p['pos_' + axis])}" inputmode="decimal"></label>`).join('');
    mask.innerHTML = `
      <div class="pt-head">
        <h2 id="pt-title">${display(p.name)}</h2>${statusBadge(p.status)}
        <button data-op="close" aria-label="${adminText('关闭', 'Close')}" autofocus>${icon('close')}</button>
      </div>
      <div class="pt-body">
        <section class="pt-media">
          <div id="pt-big">${big ? `<img src="${esc(big.full)}" alt="" aria-labelledby="pt-title">` : icon('paw')}</div>
          <div id="pt-thumbs">${thumbs}</div>
          <div class="pt-stats">
            <button data-op="dlAll" ${photos.length ? '' : 'disabled'}>${adminLabel('下载全部照片', 'Download all photos')}</button>
            <small>${adminLabel('点赞', 'Likes')} ${esc(p.like_count)} · ${adminLabel('抚摸', 'Pats')} ${esc(p.pet_count)}</small>
          </div>
          <p>${p.message ? display(p.message) : adminLabel('暂无寄语', 'No message')}</p>
          ${p.appearance ? `<p>${adminLabel('外貌', 'Appearance')} · ${display(p.appearance)}</p>` : ''}
          <small>${esc(p.uploader_nickname || p.uploader_username || '—')} · ${isCopy ? esc(p.origin_world_name) || adminLabel('外来副本', 'Remote copy') : adminLabel('本地', 'Local')} · ${esc(fmtTime(p.created_at))}</small>
        </section>
        <section class="pt-controls">
          ${workflow}
          <h3>${adminLabel('世界坐标', 'World coordinates')}</h3>
          <p>${adminLabel('留空时审核通过后自动分配。坐标可复制到传送门。', 'Blank coordinates are assigned on approval. Copy coordinates to use in a portal.')}</p>
          <div class="pt-xyz">${coordinates}</div>
          <div class="pet-actions">
            <button data-op="savePos">${adminLabel('保存坐标', 'Save coordinates')}</button>
            <button data-op="copyDetailCoord">${icon('copy')}${adminLabel('复制坐标', 'Copy coordinates')}</button>
          </div>
          ${isCopy ? '' : '<div id="pt-sound"></div>'}
          <div class="pet-actions pt-bottom">
            ${p.status === 'ready' ? `<button data-op="offline">${adminLabel('下线并恢复照片', 'Revert to photo')}</button>` : ''}
            ${isCopy ? `<button data-op="hide">${p.hidden ? adminLabel('取消隐藏', 'Unhide') : adminLabel('隐藏外来副本', 'Hide remote copy')}</button>` : ''}
            <button class="pet-danger" data-op="del">${icon('bin')}${adminLabel('删除宠物及文件', 'Delete pet and files')}</button>
          </div>
        </section>
      </div>`;

    if (!isCopy) window.PetAudio?.mount(mask.querySelector('#pt-sound'), p.sound_profile, async function (sound_profile) {
      await api(API + '/' + p.id + '/sound', { method: 'PUT', body: { sound_profile } });
      p.sound_profile = sound_profile;
    });

    mask.querySelectorAll('[data-op]').forEach(function (el) {
      el.addEventListener('click', function () {
        var op = el.getAttribute('data-op');
        if (op === 'close') closeDetail();
        else if (op === 'approve') approve();
        else if (op === 'reject') reject();
        else if (op === 'pickGlb') pickGlb();
        else if (op === 'markReady') markReady();
        else if (op === 'delGlb') delGlb();
        else if (op === 'savePos') savePos();
        else if (op === 'copyDetailCoord') {
          var vx = document.getElementById('pt-pos-x').value;
          var vy = document.getElementById('pt-pos-y').value;
          var vz = document.getElementById('pt-pos-z').value;
          if (vx === '' || vz === '') { window.alert(adminText("尚未分配坐标，审核通过后再复制", "Coordinates will be available after approval.")); return; }
          copyCoord(vx, vy === '' ? 0 : vy, vz);
        }
        else if (op === 'offline') offline(state.detailId);
        else if (op === 'hide') toggleHide();
        else if (op === 'del') del(state.detailId);
        else if (op === 'dlAll') dlAll();
      });
    });
    mask.querySelectorAll('.pt-th').forEach(function (th) {
      th.addEventListener('click', function () {
        var i = Number(th.getAttribute('data-i'));
        var ph = photos[i];
        if (!ph) return;
        document.querySelector('#pt-big img').src = ph.full;
        mask.querySelectorAll('.pt-th').forEach(x => x.setAttribute('aria-pressed', x === th));
      });
    });
    renderAnimSelects(p);
  }

  function renderAnimSelects(p) {
    const box = document.getElementById('pt-anims');
    if (!box) return;
    if (!state.anims.length) {
      box.textContent = Object.entries(p.model_anims || {}).map(([key, name]) => `${key} → ${name}`).join(' · ');
      return;
    }
    function select(key, label) {
      const opts = state.anims.map(a => `<option value="${esc(a.name)}" ${p.model_anims?.[key] === a.name ? 'selected' : ''}>${esc(a.name)} (${a.duration ? a.duration.toFixed(1) + 's' : '?'})</option>`);
      return `<label>${label}<select id="pt-anim-${key}">${opts.join('')}</select></label>`;
    }
    box.innerHTML = `<p>${adminLabel('检出动画', 'Detected clips')} ${state.anims.length} · ${state.anims.map(a => esc(a.name)).join(' · ')}</p>
      <div class="pt-xyz">${select('idle', adminLabel('待机动画', 'Idle animation'))}${select('run', adminLabel('走动动画', 'Run animation'))}</div>`;
  }

  function closeDetail() {
    document.getElementById('pets-mask')?.close();
  }

  function pickGlb() {
    var f = document.getElementById('pt-glb-file');
    if (!f) return;
    var pet = state.detail;
    f.value = '';
    f.onchange = function () {
      if (!f.files || !f.files[0]) return;
      var file = f.files[0];
      if (file.size > 10 * 1024 * 1024) { window.alert(adminText("GLB 不能超过 10MB", "Maximum GLB size is 10 MB.")); return; }
      var info = document.getElementById('pt-glb-name');
      var original = info.textContent;
      info.textContent = adminText("上传中…", "Uploading…");
      var controls = Array.from(info.closest('.pt-workflow').querySelectorAll('button:enabled'));
      controls.forEach(button => { button.disabled = true; });
      var fd = new FormData();
      fd.append('model', file);
      api(API + '/' + pet.id + '/model', { method: 'POST', body: fd }).then(function (d) {
        loadList();
        if (pet !== state.detail || !document.getElementById('pets-mask').open) return;
        state.anims = d.anims || [];
        state.detail.model_url = d.model_url;
        state.detail.model_size = file.size;
        state.detail.model_anims = d.model_anims;
        state.detail.status = d.status;
        state.detail.model_anim_count = d.model_anims ? Object.keys(d.model_anims).length : 0;
        renderDetail(document.getElementById('pets-mask'));
        window.alert((adminText("GLB 已上传，检出", "GLB uploaded with ") + ' ') + state.anims.length + (' ' + adminText("段动画", " clips")));
      }).catch(function (e) {
        controls.forEach(button => { button.disabled = false; });
        info.textContent = original;
        window.alert(adminText("上传失败：", "Upload failed: ") + e.message);
      });
    };
    f.click();
  }

  function markReady() {
    var idle = document.getElementById('pt-anim-idle');
    var run = document.getElementById('pt-anim-run');
    var animMap = {};
    if (idle) animMap.idle = idle.value;
    if (run) animMap.run = run.value;
    var body = { ready: '1' };
    if (Object.keys(animMap).length) body.animMap = JSON.stringify(animMap);
    api(API + '/' + state.detailId + '/model', { method: 'POST', body: body }).then(function () {
      window.alert(adminText("已标记完成并上线（模型态）", "Model published."));
      closeDetail();
      loadList();
    }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function delGlb() {
    if (!window.confirm(adminText("确定删除 GLB？宠物会回到照片态。", "Delete the GLB and revert to the photo?"))) return;
    api(API + '/' + state.detailId + '/model', { method: 'DELETE' }).then(function () {
      window.alert(adminText("已删除 GLB", "GLB deleted"));
      closeDetail();
      loadList();
    }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function approve() {
    api(API + '/' + state.detailId + '/approve', { method: 'POST', body: {} }).then(function () {
      window.alert(adminText("已通过，进入「正在建模型」，照片态立刻上线", "Approved. Photo published while the model is in progress."));
      closeDetail();
      loadList();
    }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function reject() {
    var reason = (document.getElementById('pt-reject-reason') || {}).value || '';
    if (!reason.trim()) { window.alert(adminText("驳回原因必填", "Enter a reason for rejection.")); return; }
    api(API + '/' + state.detailId + '/reject', { method: 'POST', body: { reason: reason.trim() } }).then(function () {
      window.alert(adminText("已驳回", "Rejected"));
      closeDetail();
      loadList();
    }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function savePos() {
    var x = document.getElementById('pt-pos-x').value;
    var yEl = document.getElementById('pt-pos-y');
    var y = yEl ? yEl.value : '';
    var z = document.getElementById('pt-pos-z').value;
    if (x === '' || z === '' || !isFinite(Number(x)) || !isFinite(Number(z))) { window.alert(adminText("坐标 X/Z 必填数字", "X and Z must be numbers.")); return; }
    if (y !== '' && !isFinite(Number(y))) { window.alert(adminText("坐标 Y 必填数字", "Y must be a number.")); return; }
    var body = { x: Number(x), z: Number(z) };
    if (y !== '') body.y = Number(y);
    api(API + '/' + state.detailId + '/pos', { method: 'PUT', body: body }).then(function () {
      window.alert(adminText("坐标已更新", "Coordinates updated"));
      loadList();
    }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function offline(id) {
    if (!window.confirm(adminText("确定下线？宠物回到照片态。", "Unpublish the model and revert to the photo?"))) return;
    api(API + '/' + id + '/offline', { method: 'POST', body: {} }).then(function () { closeDetail(); loadList(); }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function toggleHide() {
    var p = state.detail;
    api(API + '/' + state.detailId + '/hide', { method: 'POST', body: { hidden: !p.hidden } }).then(function () { closeDetail(); loadList(); }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function del(id) {
    if (!window.confirm(adminText("确定删除这只宠物？照片和 GLB 会一起清除，不可恢复。", "Permanently delete this pet, its photos and GLB?"))) return;
    api(API + '/' + id, { method: 'DELETE' }).then(function () { closeDetail(); loadList(); }).catch(function (e) { window.alert(adminText("失败：", "Failed: ") + e.message); });
  }

  function dlAll() {
    var p = state.detail;
    var photos = p.photos || [];
    if (!photos.length) { window.alert(adminText("没有照片", "No photos")); return; }
    photos.forEach(function (ph, i) {
      var a = document.createElement('a');
      a.href = ph.full;
      a.download = p.name + '_' + ph.slot + '.webp';
      a.target = '_blank';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    });
  }

  // ==================== 微信二维码 ====================
  async function loadQr() {
    var box = document.getElementById('pets-qr');
    if (!box) return;
    try { var d = await api(API + '/wechat-qr'); state.qr = d; } catch (e) { state.qr = { url: null }; }
    renderQr(box);
  }

  function renderQr(box) {
    const url = state.qr?.url;
    box.innerHTML = `
      <header><h2>${icon('qr')}${adminLabel('微信二维码', 'WeChat QR code')}</h2>
        ${url ? `<button class="pet-danger" data-op="clearQr">${adminLabel('清除', 'Clear')}</button>` : ''}
      </header>
      <div class="pet-qr-body">
        <p>${adminLabel('展示在前台「想升级模型？加微信」弹窗中。', 'Shown in the WeChat prompt for model upgrades.')}</p>
        <label class="pet-qr-picker">
          <input type="file" id="pets-qr-file" accept="image/png,image/jpeg,image/webp">
          <span id="pets-qr-preview">
            ${url ? `<img src="${esc(url)}" alt="${adminText('当前二维码', 'Current QR code')}">` : icon('qr')}
          </span>
          <strong>${url ? adminLabel('更换图片', 'Change image') : adminLabel('选择二维码图片', 'Choose a QR image')}</strong>
          <small>PNG / JPG / WEBP · ≤ 2 MB</small>
        </label>
        <div id="pets-qr-msg" role="status"></div>
        <small>${adminLabel('所有宠物共用一张，上传后立即替换原图。', 'Uploading replaces the code for all pets immediately.')}</small>
        <button class="pet-accent" data-op="uploadQr" disabled>${icon('upload')}${adminLabel('上传二维码', 'Upload QR code')}</button>
      </div>`;
    const input = box.querySelector('#pets-qr-file');
    const upload = box.querySelector('[data-op="uploadQr"]');
    const msg = box.querySelector('#pets-qr-msg');
    const preview = box.querySelector('#pets-qr-preview');
    const initial = preview.innerHTML;
    input.onchange = () => {
      const file = input.files[0];
      preview.innerHTML = initial;
      upload.disabled = true;
      msg.textContent = '';
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) {
        msg.textContent = adminText('图片不能超过 2 MB', 'Maximum image size is 2 MB.');
        return;
      }
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        msg.textContent = adminText('请选择 PNG、JPG 或 WEBP 图片', 'Choose a PNG, JPG or WEBP image.');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (input.files[0] !== file) return;
        const image = new Image();
        image.src = reader.result;
        image.alt = file.name;
        preview.replaceChildren(image);
        msg.textContent = file.name;
        upload.disabled = false;
      };
      reader.readAsDataURL(file);
    };
    const clear = box.querySelector('[data-op="clearQr"]');
    async function update(method) {
      const body = new FormData();
      if (method === 'POST') {
        body.append('qr', input.files[0]);
        msg.textContent = adminText('上传中…', 'Uploading…');
      }
      if (clear) clear.disabled = true;
      input.disabled = upload.disabled = true;
      try {
        const d = await api(API + '/wechat-qr', { method, body: method === 'POST' ? body : undefined });
        state.qr = method === 'POST' ? d : { url: null };
        renderQr(box);
        box.querySelector('#pets-qr-msg').textContent = method === 'POST'
          ? adminText('二维码已更新', 'QR code updated') : adminText('二维码已清除', 'QR code cleared');
      } catch (e) {
        msg.textContent = e.message;
        input.disabled = false;
        upload.disabled = !input.files.length;
        if (clear) clear.disabled = false;
      }
    }
    upload.onclick = () => update('POST');
    if (clear) clear.onclick = () => {
      if (window.confirm(adminText('清除所有宠物共用的微信二维码？', 'Clear the WeChat QR code for all pets?'))) update('DELETE');
    };
  }

  // ==================== 行为轮播 ====================
  async function loadBehavior() {
    var box = document.getElementById('pets-behavior');
    if (!box) return;
    try { var d = await api(API + '/behavior'); state.behavior = d.behavior; } catch (e) { state.behavior = null; }
    renderBehavior(box);
  }

  function renderBehavior(box) {
    const b = state.behavior;
    if (!b?.cfg) {
      box.innerHTML = `<header><h2>${icon('cycle')}${adminLabel('行为轮播加载失败', 'Could not load behavior')}</h2>
        <button>${adminLabel('重试', 'Retry')}</button></header>`;
      box.querySelector('button').onclick = loadBehavior;
      return;
    }
    const cfg = b.cfg;
    const current = cfg.enabled ? `
      <span class="pb-current">${adminLabel('当前', 'Now')} · ${esc(b.name || b.phaseType)}</span>
      ${b.nextSwitchAt ? `<small title="${esc(fmtTime(b.nextSwitchAt))}">${adminLabel('下次切换', 'Next change')} ${new Date(b.nextSwitchAt).toLocaleTimeString()}</small>` : ''}`
      : `<small>${adminLabel('已停用', 'Off')}</small>`;
    function setting(id, label, value, unit, min, max, step, help) {
      return `<label><span>${label}</span>
        <span class="pb-value"><input type="number" id="${id}" min="${min}" max="${max}" step="${step}" value="${esc(value)}">${unit}</span>
        <small>${help}</small>
      </label>`;
    }
    box.innerHTML = `
      <header>
        <h2>${icon('cycle')}${adminLabel('行为阶段轮播', 'Behavior cycle')}</h2>
        <div class="pb-now">${current}</div>
        <div class="pb-switches">
          <label><input type="checkbox" role="switch" id="pb-enabled" ${cfg.enabled ? 'checked' : ''}>${adminLabel('启用轮播', 'Enable cycle')}</label>
          <label><input type="checkbox" role="switch" id="pb-random" ${cfg.randomOrder ? 'checked' : ''}>${adminLabel('随机顺序', 'Shuffle')}</label>
        </div>
      </header>
      <div class="pb-fields">
        ${setting('pb-roam-radius', adminLabel('漫游半径', 'Roaming radius'), cfg.roamRadius ?? 400, adminLabel('米','m'), 20, 1000, 10, adminLabel('全世界逛的活动范围，20–1000 米', 'World roaming range, 20–1000 m'))}
        ${setting('pb-gather-max', adminLabel('聚集上限', 'Group limit'), cfg.gatherMax ?? 60, adminLabel('只','pets'), 1, 60, 1, adminLabel('每个聚集点最多容纳 1–60 只', 'Capacity per gathering point, 1–60 pets'))}
        ${setting('pb-gather-radius', adminLabel('聚集半径', 'Group radius'), cfg.gatherRadius ?? 60, adminLabel('米','m'), 10, 60, 5, adminLabel('范围 10–60 米，超出上限的宠物向外散开', '10–60 m. Extra pets spread outside this area.'))}
      </div>
      <div class="pb-columns" aria-hidden="true">
        <span></span><span>${adminLabel('阶段名称', 'Phase name')}</span>
        <span>${adminLabel('行为类型', 'Behavior')}</span>
        <span>${adminLabel('持续时间', 'Duration')}</span>
        <span>${adminLabel('聚集坐标', 'Gather point')} (X / Z)</span>
      </div>
      <div id="pb-phases"></div>
      <div class="pet-foot">
        <button data-op="addPhase">${icon('plus')}${adminLabel('添加阶段', 'Add phase')}</button>
        <button class="pet-primary" data-op="saveBehavior">${adminLabel('保存设置', 'Save settings')}</button>
      </div>`;
    renderPhaseRows();
    box.querySelector('[data-op="saveBehavior"]').onclick = saveBehavior;
    box.querySelector('[data-op="addPhase"]').onclick = () => {
      cfg.phases.push({ key: 'phase' + Date.now(), name: adminText('新阶段', 'New phase'), type: 'free', duration_min: 10 });
      renderPhaseRows();
      box.querySelector('.pb-row:last-child [data-f="name"]').select();
    };
  }

  function renderPhaseRows() {
    const box = document.getElementById('pb-phases');
    if (!box || !state.behavior) return;
    const { cfg, phaseKey } = state.behavior;
    const types = { free: ['散落', 'Spread out'], groups: ['三三两两', 'Small groups'], gather: ['聚集', 'Gather'], roam: ['全世界逛', 'Roam the world'] };
    box.innerHTML = cfg.phases.map((ph, i) => {
      const options = Object.entries(types).map(([key, label]) =>
        `<option value="${key}" ${ph.type === key ? 'selected' : ''}>${adminText(...label)}</option>`).join('');
      const coord = ph.type === 'gather' ? ['x', 'z'].map(axis =>
        `<input data-f="gather_${axis}" data-i="${i}" inputmode="decimal" value="${esc(ph['gather_' + axis])}" placeholder="${axis.toUpperCase()}" aria-label="${adminText('聚集坐标', 'Gather point')} ${axis.toUpperCase()}">`).join('') : '—';
      const remove = adminText('删除阶段', 'Remove phase') + ' ' + (i + 1);
      return `<div class="pb-row" ${cfg.enabled && ph.key === phaseKey ? 'aria-current="step"' : ''}>
        <span class="pb-num">${i + 1}</span>
        <input data-f="name" data-i="${i}" value="${esc(ph.name)}" aria-label="${adminText('阶段名称', 'Phase name')}">
        <select data-f="type" data-i="${i}" aria-label="${adminText('行为类型', 'Behavior')}">${options}</select>
        <span class="pb-value"><input data-f="duration" data-i="${i}" type="number" min="0" max="120" value="${esc(ph.duration_min ?? 10)}" aria-label="${adminText('持续分钟数', 'Duration in minutes')}">${adminLabel('分钟', 'min')}</span>
        <div class="pb-gather">${coord}</div>
        <button data-op="delPhase" data-i="${i}" title="${remove}" aria-label="${remove}">${icon('bin')}</button>
      </div>`;
    }).join('');

    box.querySelectorAll('[data-f="type"]').forEach(function (sel) {
      sel.addEventListener('change', function () { state.behavior.cfg.phases[Number(sel.getAttribute('data-i'))].type = sel.value; renderPhaseRows(); });
    });
    box.querySelectorAll('[data-op="delPhase"]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.behavior.cfg.phases.splice(Number(b.getAttribute('data-i')), 1);
        renderPhaseRows();
      });
    });
    // 回写文本/数值字段（input 事件）
    box.querySelectorAll('[data-f]').forEach(function (inp) {
      if (inp.getAttribute('data-f') === 'type') return;
      inp.addEventListener('input', function () {
        var ph = state.behavior.cfg.phases[Number(inp.getAttribute('data-i'))];
        var f = inp.getAttribute('data-f');
        if (f === 'duration') ph.duration_min = parseInt(inp.value, 10) || 0;
        else if (f === 'name') ph.name = inp.value;
        else ph[f] = inp.value === '' ? null : parseFloat(inp.value);
      });
    });
  }

  function saveBehavior() {
    var cfg = state.behavior.cfg;
    cfg.enabled = document.getElementById('pb-enabled').checked;
    cfg.randomOrder = document.getElementById('pb-random').checked;
    var radiusEl = document.getElementById('pb-roam-radius');
    var roamRadius = radiusEl ? Number(radiusEl.value) : cfg.roamRadius;
    var gmaxEl = document.getElementById('pb-gather-max');
    var grEl = document.getElementById('pb-gather-radius');
    var gatherMax = gmaxEl ? Number(gmaxEl.value) : cfg.gatherMax;
    var gatherRadius = grEl ? Number(grEl.value) : cfg.gatherRadius;
    api(API + '/behavior', { method: 'PUT', body: { enabled: cfg.enabled, randomOrder: cfg.randomOrder, roamRadius: roamRadius, gatherMax: gatherMax, gatherRadius: gatherRadius, phases: cfg.phases } }).then(function () {
      window.alert(adminText("已保存行为轮播设置", "Behavior saved"));
      loadBehavior();
    }).catch(function (e) { window.alert(adminText("保存失败：", "Save failed: ") + e.message); });
  }

  window.addEventListener('genesis:locale', function () {
    if (!document.getElementById('pets-tabs')) return;
    renderTabs();
    renderList();
    renderPager();
    renderPhaseRows();
  });
  window.AdminPets = { load: load };

  // 若页面已在加载后（defer 脚本），骨架即时准备，等待 showPage 调 load
  document.addEventListener('DOMContentLoaded', function () {
    ensureSkeleton();
  });
  if (document.readyState !== 'loading') ensureSkeleton();
})();
