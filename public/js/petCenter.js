/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * petCenter.js —— 个人中心「我的宠物」页签 + 可复用上传弹层
 *
 * - 列表：状态胶囊 / 三步进度 / 驳回原因 / 操作（改名字·复制坐标XYZ·删除·驳回重传·副本收起）
 * - 上传：按角度槽位（顶/左45/正★/右45/左/右/背，无底图），XHR 进度条
 * - window.PetUpload.open(resubmitPetId?) 供个人中心与世界 NPC 入口共用同一上传框
 * - 微信二维码小链接弹层（读取后台「宠物管理」上传的全局二维码 /api/pets/wechat-qr）
 */
(function () {
  'use strict';

  var SLOTS = [
    { key: 'front', label: '正图', req: true },
    { key: 'top', label: '顶图', req: false },
    { key: 'left45', label: '左45°图', req: false },
    { key: 'right45', label: '右45°图', req: false },
    { key: 'left', label: '左图', req: false },
    { key: 'right', label: '右图', req: false },
    { key: 'back', label: '背图', req: false }
  ];
  var STATUS_TEXT = { pending: '待审', building: '正在建模型', ready: '已上线', rejected: '已驳回' };
  var STATUS_CLS = { pending: 'st-pending', building: 'st-building', ready: 'st-ready', rejected: 'st-rej' };

  function token() { try { return localStorage.getItem('token') || ''; } catch (_) { return ''; } }

  function authHeaders(extra) {
    var h = { 'Authorization': 'Bearer ' + token() };
    if (extra) for (var k in extra) h[k] = extra[k];
    return h;
  }

  async function api(path, opts) {
    opts = opts || {};
    var res = await fetch(path, {
      method: opts.method || 'GET',
      headers: authHeaders(opts.headers),
      body: opts.body || undefined
    });
    var data;
    try { data = await res.json(); } catch (_) { data = {}; }
    if (!res.ok) { data.__status = res.status; }
    return data;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(msg) {
    var t = document.getElementById('pet-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'pet-toast';
      t.style.cssText = 'position:fixed;left:50%;bottom:34px;transform:translateX(-50%) translateY(20px);background:#15241d;border:1px solid rgba(61,220,151,.45);color:#dff3e9;font-size:13px;padding:9px 16px;border-radius:10px;opacity:0;pointer-events:none;transition:all .25s;z-index:99999;max-width:80vw;';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    t.style.transform = 'translateX(-50%) translateY(0)';
    clearTimeout(t.__to);
    t.__to = setTimeout(function () { t.style.opacity = '0'; t.style.transform = 'translateX(-50%) translateY(20px)'; }, 2600);
  }

  // ==================== 列表渲染 ====================
  async function loadList() {
    var root = document.getElementById('pet-center-root');
    if (!root) return;
    var data = await api('/api/pets/mine');
    if (!data || !data.success) {
      root.innerHTML = '<div style="color:#66837a;font-size:12px;padding:12px 0">' + PlayerText.t("加载失败") + (data && data.error ? '：' + esc(PlayerText.message(data.error, data.code)) : '') + '</div>';
      return;
    }
    var pets = data.pets || [];
    canDescribe = !!data.can_auto_describe;
    renderList(root, pets);
  }

  function stepBar(status, rejectReason) {
    if (status === 'rejected') {
      return '<div class="rej-reason">' + PlayerText.labelHtml('驳回原因：') + (rejectReason ? esc(rejectReason) : PlayerText.labelHtml('未说明')) + '</div>';
    }
    var idx = { pending: 0, building: 1, ready: 2 }[status] || 0;
    var steps = ['已提交', '正在建模型', '已上线'];
    var html = '<div class="steps">';
    for (var i = 0; i < 3; i++) {
      var cls = 's';
      if (i === idx) cls += ' on' + (i === 1 ? ' blue' : '');
      else if (i < idx) cls += ' done';
      html += '<div class="' + cls + '"><i></i>' + PlayerText.labelHtml(steps[i]) + '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderList(root, pets) {
    var html = '';
    html += '<div class="hd" style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px">';
    html += '<div><h2 style="font-size:15px;margin:0;color:#eaf7f0" data-pt="我的宠物">' + PlayerText.t("我的宠物") + '</h2>';
    html += '<p style="font-size:11px;color:#66837a;margin:3px 0 0" data-pt="审核通过后会出现在世界里（照片先上线，模型建好后升级成 3D）">' + PlayerText.t("审核通过后会出现在世界里（照片先上线，模型建好后升级成 3D）") + '</p></div>';
    html += '<div style="display:flex;align-items:center;gap:8px;flex-shrink:0">';
    html += '<span style="font-size:11px;color:#8aa79c;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:999px;padding:3px 9px">' + PlayerText.labelHtml('已上传') + ' ' + pets.length + '/5</span>';
    html += '<button class="pet-up-btn" data-act="upload" ' + (pets.length >= 5 ? 'disabled style="opacity:.4;cursor:not-allowed"' : '') + ' data-pt="＋ 上传宠物">' + PlayerText.t("＋ 上传宠物") + '</button>';
    html += '</div></div>';

    html += '<div style="display:flex;align-items:center;gap:8px;background:rgba(61,220,151,.06);border:1px solid rgba(61,220,151,.22);border-radius:9px;padding:8px 11px;font-size:11px;color:#a9c9b8;margin-bottom:14px">';
    html += '<span>✨</span><span data-pt="想让它更好看些？">' + PlayerText.t("想让它更好看些？") + '</span>';
    html += '<a data-act="qr" style="color:#34e39b;margin-left:auto;cursor:pointer;white-space:nowrap" data-pt="想升级模型？加微信 ›">' + PlayerText.t("想升级模型？加微信 ›") + '</a></div>';

    if (pets.length === 0) {
      html += '<div style="text-align:center;padding:48px 0;color:#66837a">';
      html += '<div style="font-size:40px;margin-bottom:10px">🐾</div><div style="font-size:13px;margin-bottom:14px" data-pt="还没有宠物">' + PlayerText.t("还没有宠物") + '</div>';
      html += '<button class="pet-up-btn" data-act="upload" style="display:inline-flex" data-pt="＋ 上传宠物">' + PlayerText.t("＋ 上传宠物") + '</button></div>';
    } else {
      html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,215px),1fr));gap:12px">';
      for (var i = 0; i < pets.length; i++) {
        html += cardHtml(pets[i]);
      }
      html += '</div>';
    }
    root.innerHTML = html;
    root.querySelectorAll('[data-pet-sound]').forEach(function (node) {
      const pet = pets.find(p => p.id === node.dataset.petSound);
      if (pet) window.PetAudio?.mount(node, pet.sound_profile, async function (sound_profile) {
        const result = await api('/api/pets/' + pet.id, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sound_profile })
        });
        if (!result.success) throw Error(PlayerText.message(result.error, result.code) || PlayerText.t("保存声音失败"));
        pet.sound_profile = sound_profile;
        window.WorldPets?.refresh?.();
      });
    });

    root.querySelectorAll('[data-act]').forEach(function (el) {
      el.addEventListener('click', function () {
        var act = el.getAttribute('data-act');
        var id = el.getAttribute('data-id');
        if (act === 'upload') PetUpload.open();
        else if (act === 'qr') openQr();
        else if (act === 'profile') openUpload(null, pets.find(p => p.id === id));
        else if (act === 'gosee') goSee(el);
        else if (act === 'delete') removePet(id);
        else if (act === 'resubmit') openUpload(id, pets.find(p => p.id === id));
        else if (act === 'fold') foldPet(id);
      });
    });
  }

  function cardHtml(p) {
    var front = (p.photos || []).find(function (x) { return x.slot === 'front'; }) || (p.photos || [])[0];
    var cover = front && front.thumb
      ? '<div style="position:absolute;inset:0;background-size:contain;background-repeat:no-repeat;background-position:center;background-color:rgba(0,0,0,.25);background-image:url(\'' + esc(front.thumb) + '\')"></div>'
      : '<div style="font-size:40px">🐾</div>';
    var st = PlayerText.labelHtml(STATUS_TEXT[p.status] || p.status);
    var originTag = p.origin_world_name ? ' <span style="font-size:9px;color:#b58cff;border:1px solid rgba(181,140,255,.4);border-radius:4px;padding:0 4px">' + PlayerText.labelHtml('来自') + ' ' + esc(p.origin_world_name) + '</span>' : '';

    var acts = '';
    var isCopy = !!(p.visiting || p.origin_world_name);
    if (p.status === 'rejected') {
      acts = '<button class="mini primary" data-act="resubmit" data-id="' + p.id + '" data-pt="重新上传">' + PlayerText.t("重新上传") + '</button>' +
        '<button class="mini danger" data-act="delete" data-id="' + p.id + '" data-pt="删除">' + PlayerText.t("删除") + '</button>';
    } else if (isCopy) {
      acts = '<button class="mini" data-act="fold" data-id="' + p.id + '" data-pt="收起">' + PlayerText.t("收起") + '</button>';
    } else {
      acts = '<button class="mini" data-act="profile" data-id="' + p.id + '" data-pt="编辑资料">' + PlayerText.t("编辑资料") + '</button>';
      if (p.status === 'building' || p.status === 'ready') acts += '<button class="mini" data-act="gosee" data-id="' + p.id + '" data-x="' + (p.pos_x == null ? '' : p.pos_x) + '" data-y="' + (p.pos_y == null ? '' : p.pos_y) + '" data-z="' + (p.pos_z == null ? '' : p.pos_z) + '" data-pt="📋 复制坐标">' + PlayerText.t("📋 复制坐标") + '</button>';
      acts += '<button class="mini danger" data-act="delete" data-id="' + p.id + '" data-pt="删除">' + PlayerText.t("删除") + '</button>';
    }

    var progress = stepBar(p.status, p.reject_reason);
    const publicProfile = !p.hidden && (p.status === 'building' || p.status === 'ready');
    const display = value => publicProfile ? PlayerText.contentHtml('pet', value) : esc(value);
    var msg = p.message ? display(p.message) : '<span style="color:#5f776c" data-pt="（未写寄语）">' + PlayerText.t("（未写寄语）") + '</span>';

    return '<div style="background:#0c1511;border:1px solid rgba(255,255,255,.06);border-radius:12px;overflow:hidden;display:flex;flex-direction:column">' +
      '<div style="height:96px;position:relative;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#3b2f1e,#6b4f2a)">' + cover +
      '<span class="' + (STATUS_CLS[p.status] || 'st-pending') + '" style="position:absolute;top:8px;left:8px;font-size:10px;font-weight:700;border-radius:999px;padding:2px 8px;background:rgba(0,0,0,.5);color:#dfeee6">' + st + '</span></div>' +
      '<div style="padding:9px 11px 11px">' +
      '<div style="font-size:13px;font-weight:700;color:#eaf7f0;overflow-wrap:anywhere">' + display(p.name) + originTag + '</div>' +
      '<div style="font-size:11px;color:#7e978b;margin-top:3px;overflow-wrap:anywhere">' + msg + '</div>' +
      (p.owner_alias ? '<div style="font-size:11px;color:#a9c9b8;margin-top:5px;overflow-wrap:anywhere">' + PlayerText.labelHtml('主人') + ' · ' + esc(p.owner_alias) + '</div>' : '') +
      (p.appearance ? '<div style="font-size:12px;color:#c8ddd4;margin-top:5px;line-height:1.5;overflow-wrap:anywhere">' + display(p.appearance) + '</div>' : '') +
      progress +
      (isCopy ? '' : '<div style="margin-top:9px" data-pet-sound="' + esc(p.id) + '"></div>') +
      '<div style="display:flex;gap:6px;margin-top:9px;flex-wrap:wrap">' + acts + '</div></div></div>';
  }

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
  function goSee(el) {
    var x = el.getAttribute('data-x'), y = el.getAttribute('data-y'), z = el.getAttribute('data-z');
    const pos = window.WorldPets?.positionOf?.(el.dataset.id);
    var s = pos ? fmtCoord(pos.x, pos.y ?? y, pos.z) : fmtCoord(x, y, z);
    copyText(s);
    var tip = PlayerText.t("已复制坐标") + ' ' + s + PlayerText.t("，可直接粘到传送门");
    if (window.UI && window.UI.showNotification) window.UI.showNotification('🐾 ' + PlayerText.t("复制坐标"), tip, 4000);
    else toast(tip);
  }

  async function removePet(id) {
    if (!confirm(PlayerText.t("确定删除这只宠物吗？照片和模型会一起清除。"))) return;
    var data = await api('/api/pets/' + id, { method: 'DELETE' });
    if (data.success) { window.WorldPets?.onVisitChange?.({ removed: [id] }); toast(PlayerText.t("已删除")); loadList(); }
    else toast(PlayerText.t("失败：") + (PlayerText.message(data.error, data.code) || data.__status));
  }

  async function foldPet(id) {
    var data = await api('/api/pets/' + id + '/hide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hidden: true }) });
    if (data.success) { window.WorldPets?.onVisitChange?.({ removed: [id] }); toast(PlayerText.t("已收起")); loadList(); }
    else toast(PlayerText.t("失败：") + (PlayerText.message(data.error, data.code) || data.__status));
  }

  // ==================== 二维码弹层 ====================
  async function openQr() {
    var m = document.createElement('div');
    m.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:99998;display:flex;align-items:center;justify-content:center;cursor:pointer';
    m.innerHTML = '<div style="background:#0f1814;border:1px solid rgba(61,220,151,.3);border-radius:14px;padding:22px 26px;text-align:center;cursor:default">' +
      '<div style="font-size:14px;color:#eaf7f0;font-weight:700;margin-bottom:6px" data-pt="想升级成更好看的模型？">' + PlayerText.t("想升级成更好看的模型？") + '</div>' +
      '<div style="font-size:11px;color:#66837a;margin-bottom:14px" data-pt="加微信，聊聊你想要的宠物效果">' + PlayerText.t("加微信，聊聊你想要的宠物效果") + '</div>' +
      '<div id="pet-qr-body" style="width:180px;height:180px;border-radius:10px;background:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;color:#888" data-pt="加载中…">' + PlayerText.t("加载中…") + '</div>' +
      '</div>';
    m.addEventListener('click', function (e) { if (e.target === m) m.remove(); });
    document.body.appendChild(m);

    var url = null;
    try { var d = await fetch('/api/pets/wechat-qr', { cache: 'no-store' }).then(function (r) { return r.json(); }); url = d && d.url; } catch (_) {}
    var body = document.getElementById('pet-qr-body');
    if (!body || !m.parentNode) return;
    if (url) {
      body.innerHTML = '';
      var img = document.createElement('img');
      img.src = url;
      img.style.cssText = 'width:180px;height:180px;border-radius:10px;background:#fff;object-fit:contain';
      img.onerror = function () { body.textContent = PlayerText.t("二维码加载失败"); };
      body.appendChild(img);
    } else {
      body.textContent = PlayerText.t("二维码尚未上传");
    }
  }

  // ==================== 上传弹层（可复用） ====================
  var uploadFiles = {};  // slot -> File
  var resubmitId = null;
  let editingId = null, canDescribe = false, submitting = false;

  function profileFields() {
    return '<div class="pet-profile">' +
      '<label for="pet-up-owner">' + PlayerText.labelHtml('主人公开称呼') + '</label>' +
      '<input id="pet-up-owner" maxlength="20" data-pt-placeholder="留空则不公开主人" placeholder="' + PlayerText.t('留空则不公开主人') + '">' +
      '<label for="pet-up-appearance">' + PlayerText.labelHtml('外貌') + '</label>' +
      '<textarea id="pet-up-appearance" maxlength="120" rows="2" data-pt-placeholder="例如，橘白相间的小猫，尾巴有条纹（选填，最多 120 字）" placeholder="' + PlayerText.t('例如，橘白相间的小猫，尾巴有条纹（选填，最多 120 字）') + '"></textarea>' +
      '<p>' + PlayerText.labelHtml('宠物公开后，玩家和 AI 可以看到照片、名字、寄语、外貌和你填写的称呼。') + '</p>' +
      '<label id="pet-up-auto-row" hidden><input type="checkbox" id="pet-up-auto"> ' + PlayerText.labelHtml('将正面缩略图发送给本站配置的 AI 服务生成外貌描述，生成后可编辑。') + '</label>' +
      '</div>';
  }

  function buildUploadOverlay() {
    var o = document.createElement('div');
    o.id = 'pet-upload-overlay';
    o.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.72);z-index:99997;display:none;align-items:flex-start;justify-content:center;padding:34px 16px;overflow-y:auto';
    o.innerHTML =
      '<div style="width:100%;max-width:640px;background:#0f1814;border:1px solid rgba(61,220,151,.28);border-radius:14px;padding:20px 22px;box-shadow:0 20px 70px rgba(0,0,0,.6)">' +
      '<div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">' +
      '<button id="pet-up-back" style="width:28px;height:28px;border-radius:8px;border:1px solid rgba(255,255,255,.08);background:transparent;color:#8aa79c;cursor:pointer;font-size:14px">←</button>' +
      '<h3 style="font-size:16px;margin:0;color:#eaf7f0" data-pt="上传宠物">' + PlayerText.t("上传宠物") + '</h3>' +
      '<span id="pet-up-review" style="font-size:11px;color:#8aa79a" data-pt="提交后等后台审核，通过就会出现在世界里">' + PlayerText.t("提交后等后台审核，通过就会出现在世界里") + '</span></div>' +
      '<div class="pet-name-message">' +
      '<div><label style="font-size:11px;color:#66837a">' + PlayerText.labelHtml('宠物名字') + ' <b style="color:#ff6b6b">*</b></label><input id="pet-up-name" maxlength="20" data-pt-placeholder="最多 20 字，比如：豆豆" placeholder="' + PlayerText.t("最多 20 字，比如：豆豆") + '" style="width:100%;height:34px;background:rgba(0,0,0,.3);border:1px solid rgba(255,255,255,.08);border-radius:8px;color:#eaf7f0;padding:0 10px;font-size:12.5px;outline:none"></div>' +
      '<div><label style="font-size:11px;color:#66837a" data-pt="寄语">' + PlayerText.t("寄语") + '</label><input id="pet-up-msg" maxlength="60" data-pt-placeholder="一句话，别人点开宠物时能看到（选填）" placeholder="' + PlayerText.t("一句话，别人点开宠物时能看到（选填）") + '" style="width:100%;height:34px;background:rgba(0,0,0,.3);border:1px solid rgba(255,255,255,.08);border-radius:8px;color:#eaf7f0;padding:0 10px;font-size:12.5px;outline:none"></div></div>' +
      profileFields() +
      '<div id="pet-up-upload-fields"><div id="pet-up-sound" style="margin-bottom:12px"></div>' +
      '<div style="font-size:11px;color:#66837a;margin-bottom:6px" data-pt="照片 · 按角度上传，越全越容易建出好模型">' + PlayerText.t("照片 · 按角度上传，越全越容易建出好模型") + '</div>' +
      '<div id="pet-up-zone" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;justify-content:center;margin-bottom:8px"></div>' +
      '<div style="font-size:11px;color:#8aa79a;background:rgba(255,255,255,.025);border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:7px 10px;line-height:1.65;margin-bottom:10px">📸 ' + PlayerText.labelHtml("同一只宠物、同一背景光线，绕着它走一圈拍全身照；背景干净、和毛色反差大；别用滤镜。") + '<br>' + PlayerText.labelHtml("最少传 正图 + 任意其它角度 1 张（共 2 张）即可提交，多角度更利于建模型；底图不用传。") + '</div>' +
      '<label style="display:flex;align-items:flex-start;gap:8px;font-size:11.5px;color:#b7cbc0;margin-bottom:12px;cursor:pointer"><input type="checkbox" id="pet-up-agree" style="margin-top:2px;accent-color:#34e39b"><span data-pt="我确认照片是我本人拥有 / 有权上传，且照片里只有这只宠物、不含不当内容。">' + PlayerText.t("我确认照片是我本人拥有 / 有权上传，且照片里只有这只宠物、不含不当内容。") + '</span></label>' +
      '</div><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
      '<button id="pet-up-submit" disabled style="height:36px;padding:0 20px;border-radius:9px;border:0;background:#34e39b;color:#04150e;font-size:13px;font-weight:700;cursor:pointer" data-pt="提交审核">' + PlayerText.t("提交审核") + '</button>' +
      '<button id="pet-up-cancel" style="height:36px;padding:0 14px;border-radius:9px;border:1px solid rgba(255,255,255,.08);background:transparent;color:#9fb5aa;font-size:12px;cursor:pointer" data-pt="取消">' + PlayerText.t("取消") + '</button>' +
      '<div id="pet-up-upgrade" style="font-size:10.5px;color:#8aa79a;margin-left:auto;text-align:right">' + PlayerText.labelHtml("审核通过后立刻以照片态出现在世界；") + '<br>' + PlayerText.labelHtml("模型建好后变成 3D 模型。") + '</div></div>' +
      '<div id="pet-up-hint" style="font-size:11px;color:#ffb454;margin-top:8px;min-height:16px"></div>' +
      '<div id="pet-up-progress" style="display:none;margin-top:12px"><div style="height:6px;border-radius:99px;background:#16241e;overflow:hidden"><i id="pet-up-fill" style="display:block;height:100%;width:0;background:linear-gradient(90deg,#2bc984,#7df0bc)"></i></div><div id="pet-up-txt" style="font-size:10.5px;color:#8aa79a;margin-top:5px" data-pt="准备上传…">' + PlayerText.t("准备上传…") + '</div></div>' +
      '</div>';
    o.addEventListener('click', function (e) { if (e.target === o) closeUpload(); });
    document.body.appendChild(o);
    buildSlots();
    document.getElementById('pet-up-back').onclick = closeUpload;
    document.getElementById('pet-up-cancel').onclick = closeUpload;
    document.getElementById('pet-up-submit').onclick = submitUpload;
    document.getElementById('pet-up-name').addEventListener('input', validate);
    document.getElementById('pet-up-auto').onchange = function () {
      document.getElementById('pet-up-appearance').disabled = this.checked;
    };
    document.getElementById('pet-up-agree').addEventListener('change', validate);
  }

  function buildSlots() {
    var zone = document.getElementById('pet-up-zone');
    if (!zone) return;
    zone.innerHTML = '';
    SLOTS.forEach(function (s) {
      var d = document.createElement('div');
      d.className = 'pet-slot';
      d.dataset.slot = s.key;
      d.style.cssText = 'height:86px;border:1.5px dashed #2b463a;border-radius:10px;background:rgba(255,255,255,.015);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;cursor:pointer;color:#739085;font-size:10px;position:relative;transition:border-color .15s';
      if (s.req) d.style.cssText += ';border:2px dashed #ff8976;background:#321f1c;color:#fff1ec;font-size:13px;font-weight:700';
      d.innerHTML = (s.req ? '<span style="position:absolute;top:5px;right:6px;background:#ff8976;color:#32110b;padding:2px 7px;border-radius:5px;font-size:12px;line-height:16px">' + PlayerText.labelHtml('必传') + '</span>' : '') +
        '<span style="font-size:15px">🖼</span><span>' + PlayerText.labelHtml('上传') + PlayerText.labelHtml(s.label) + '</span>';
      d.addEventListener('click', function () { pickSlot(s.key); });
      zone.appendChild(d);
    });
  }

  function pickSlot(slot) {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/jpeg,image/png,image/webp';
    inp.onchange = function () {
      if (inp.files && inp.files[0]) {
        var f = inp.files[0];
        if (f.size > 8 * 1024 * 1024) { toast(PlayerText.t("单张照片不能超过 8MB")); return; }
        uploadFiles[slot] = f;
        renderSlot(slot);
        validate();
      }
    };
    inp.click();
  }

  function renderSlot(slot) {
    var d = document.querySelector('.pet-slot[data-slot="' + slot + '"]');
    if (!d) return;
    var f = uploadFiles[slot];
    var s = SLOTS.find(function (x) { return x.key === slot; });
    d.style.borderStyle = 'solid';
    d.style.borderColor = 'rgba(61,220,151,.55)';
    d.style.background = '#121d18';
    var url = URL.createObjectURL(f);
    d.innerHTML = '<img src="' + url + '" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:rgba(0,0,0,.25);border-radius:9px">' +
      '<span style="position:absolute;left:6px;bottom:5px;font-size:10px;background:rgba(0,0,0,.55);color:#dfeee6;padding:1px 6px;border-radius:5px">' + PlayerText.labelHtml(s.label) + '</span>' +
      '<span data-x style="position:absolute;top:4px;right:4px;width:18px;height:18px;border-radius:50%;background:rgba(0,0,0,.65);color:#fff;font-size:11px;line-height:18px;text-align:center;cursor:pointer;z-index:2">✕</span>';
    d.querySelector('[data-x]').addEventListener('click', function (e) {
      e.stopPropagation();
      delete uploadFiles[slot];
      buildSlots();
      validate();
    });
  }

  window.addEventListener('genesis:locale', () => {
    const overlay = document.getElementById('pet-upload-overlay');
    if (overlay?.style.display === 'flex' && document.getElementById('pet-up-progress')?.style.display !== 'block') validate();
  });

  function validate() {
    var name = document.getElementById('pet-up-name');
    var agree = document.getElementById('pet-up-agree');
    var submit = document.getElementById('pet-up-submit');
    var hint = document.getElementById('pet-up-hint');
    var hasFront = !!uploadFiles['front'];
    var n = Object.keys(uploadFiles).length;
    var missing = [];
    if (!name || !name.value.trim()) missing.push(PlayerText.t("宠物名字"));
    if (!editingId) {
      if (!hasFront) missing.push(PlayerText.t("正图（必填）"));
      if (n < 2) missing.push(PlayerText.t("至少再传") + ' ' + (2 - n) + ' ' + PlayerText.t("张照片（共 2 张起）"));
      if (!agree || !agree.checked) missing.push(PlayerText.t("授权确认"));
    }
    var ready = missing.length === 0;
    submit.disabled = submitting || !ready;
    if (hint) hint.textContent = ready ? '' : PlayerText.t("还不能提交：还差") + ' ' + missing.join(PlayerText.locale() === 'en-US' ? ', ' : '、');
  }

  function openUpload(petId, pet) {
    if (submitting) return;
    if (!document.getElementById('pet-upload-overlay')) buildUploadOverlay();
    uploadFiles = {};
    resubmitId = petId || null;
    editingId = !resubmitId && pet ? pet.id : null;
    document.getElementById('pet-up-name').value = pet?.name || '';
    document.getElementById('pet-up-msg').value = pet?.message || '';
    document.getElementById('pet-up-owner').value = pet?.owner_alias || '';
    document.getElementById('pet-up-appearance').value = resubmitId ? '' : pet?.appearance || '';
    document.getElementById('pet-up-appearance').disabled = false;
    document.getElementById('pet-up-auto').checked = false;
    document.getElementById('pet-up-auto-row').hidden = !canDescribe;
    for (const field of ['upload-fields', 'review', 'upgrade']) {
      document.getElementById('pet-up-' + field).hidden = !!editingId;
    }
    document.getElementById('pet-up-agree').checked = false;
    document.getElementById('pet-up-progress').style.display = 'none';
    document.getElementById('pet-up-fill').style.width = '0';
    if (!editingId) buildSlots();
    const sounds = document.getElementById('pet-up-sound');
    sounds.hidden = !!resubmitId;
    if (!resubmitId && !editingId) window.PetAudio?.mount(sounds, 'auto');
    const overlay = document.getElementById('pet-upload-overlay');
    PlayerText.bind(overlay.querySelector('h3'), editingId ? '编辑资料' : resubmitId ? '重新上传照片' : '上传宠物');
    PlayerText.bind(document.getElementById('pet-up-submit'), editingId ? '保存资料' : '提交审核');
    validate();
    overlay.style.display = 'flex';
    overlay.scrollTop = 0;
    // 世界中的入口也可直接打开表单，之前未必访问过个人中心。
    if (!canDescribe && token()) {
      api('/api/pets/mine').then(data => {
        canDescribe = !!data.can_auto_describe;
        document.getElementById('pet-up-auto-row').hidden = !canDescribe;
      }).catch(() => {});
    }
  }

  function closeUpload() {
    window.PetAudio?.stopPreview();
    var o = document.getElementById('pet-upload-overlay');
    if (o) o.style.display = 'none';
  }

  function finishSubmission(data, auto) {
    submitting = false;
    if (!data?.success) {
      validate();
      document.getElementById('pet-up-progress').style.display = 'none';
      toast(PlayerText.message(data?.error, data?.code) || PlayerText.t('上传失败，请检查网络'));
      return;
    }
    closeUpload();
    let note = editingId ? PlayerText.t('资料已保存') :
      resubmitId ? PlayerText.t('已重新提交审核') : PlayerText.t('已提交审核，等待后台通过～');
    if (auto) note += ' ' + (data.auto_describe_status === 'generated' ?
      PlayerText.t('已生成外貌描述') : PlayerText.t('未能生成外貌描述，可稍后编辑。'));
    toast(note);
    loadList();
    window.WorldPets?.refresh?.();
  }

  async function submitUpload() {
    var submit = document.getElementById('pet-up-submit');
    if (submit.disabled) return;
    var name = document.getElementById('pet-up-name').value.trim();
    var msg = document.getElementById('pet-up-msg').value.trim();
    const auto = canDescribe && document.getElementById('pet-up-auto').checked;
    const profile = {
      name, message: msg,
      owner_alias: document.getElementById('pet-up-owner').value.trim(),
      appearance: auto ? '' : document.getElementById('pet-up-appearance').value.trim(),
      auto_describe: auto
    };
    submit.disabled = submitting = true;
    if (editingId) {
      document.getElementById('pet-up-hint').textContent = auto ? PlayerText.t('正在识别外貌…') : PlayerText.t('保存中…');
      const data = await api('/api/pets/' + editingId, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile)
      }).catch(() => null);
      finishSubmission(data, auto);
      return;
    }

    var fd = new FormData();
    for (const [field, value] of Object.entries(profile)) fd.append(field, value);
    if (!resubmitId) fd.append('sound_profile', document.querySelector('#pet-up-sound select')?.value || 'auto');
    fd.append('agree', '1');
    for (var slot in uploadFiles) fd.append('slot_' + slot, uploadFiles[slot]);

    var url = resubmitId ? '/api/pets/' + resubmitId + '/resubmit' : '/api/pets';
    var prog = document.getElementById('pet-up-progress');
    var fill = document.getElementById('pet-up-fill');
    var txt = document.getElementById('pet-up-txt');
    prog.style.display = 'block';

    var xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', 'Bearer ' + token());
    xhr.upload.onprogress = function (e) {
      if (e.lengthComputable) {
        var p = Math.round(e.loaded / e.total * 100);
        fill.style.width = p + '%';
        txt.textContent = p < 100 ? (PlayerText.t("正在上传照片") + ' ' + p + '%…') :
          auto ? PlayerText.t('正在识别外貌…') : PlayerText.t("上传完成，提交审核…");
      }
    };
    xhr.onload = function () {
      var data = {};
      try { data = JSON.parse(xhr.responseText); } catch (_) {}
      finishSubmission(data, auto);
    };
    xhr.onerror = function () { finishSubmission(null, auto); };
    xhr.send(fd);
  }

  // ==================== 初始化 ====================
  function init() {
    var root = document.getElementById('pet-center-root');
    if (!root) return;
    loadList();
  }

  // 切页到「我的宠物」时刷新（监听 profile-nav 点击 page=3）
  function hookNav() {
    var nav = document.getElementById('profile-nav');
    if (!nav) return;
    nav.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-page]');
      if (btn && btn.getAttribute('data-page') === '3') loadList();
    });
  }

  window.PetUpload = {
    open: openUpload,
    close: closeUpload
  };
  window.PetCenter = { loadList: loadList };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { init(); hookNav(); });
  else { init(); hookNav(); }
})();
