/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * 维护工具页面 JS
 * 管理后台"维护工具"菜单的前端交互逻辑
 * 
 * 负责任务：加载脚本列表、执行脚本、展示执行日志
 * 文件行数: ~400 行，符合 ≤500 行规范
 */

window.MaintenancePage = (function() {
  'use strict';

  const API_BASE = '/api/admin/maintenance';
  const recordCleanup = new Set(['cleanup_invalid_model_path', 'cleanup_orphan_objects']);
  const pendingCleanup = new Set();

  function actionLabel(id) {
    if (recordCleanup.has(id)) return adminText('预览清理', 'Preview cleanup');
    return mtT('adminMaintenance.mtRunNow', '▶ 立即执行');
  }

  // 带认证的 fetch 封装（与 admin.js apiRequest 保持一致的认证逻辑）
  function authFetch(url, options = {}) {
    const token = localStorage.getItem('adminToken');
    return fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token && { 'Authorization': 'Bearer ' + token }),
        ...options.headers,
      },
    }).then(res => {
      if (res.status === 401 || res.status === 403) {
        alert(mtT('adminMaintenance.mtUnauthorized', '管理员权限不足或登录已过期，请重新登录'));
        localStorage.removeItem('adminToken');
        localStorage.removeItem('adminUser');
        window.location.href = '/admin_login.html';
        throw new Error('Unauthorized');
      }
      return res;
    });
  }

  // ==================== i18n 翻译辅助（仅翻译取值，缺失时回退原中文，不影响功能） ====================

  const MT_CARD_KEYS = {
    cleanup_invalid_model_path: 'mtCleanupInvalidModelPath',
    check_broken_references: 'mtCheckBrokenReferences',
    cleanup_orphan_uploads: 'mtCleanupOrphanUploads',
    cleanup_orphan_objects: 'mtCleanupOrphanObjects',
    cleanup_orphan_char_models: 'mtCleanupOrphanCharModels',
    cleanup_orphan_char_anims: 'mtCleanupOrphanCharAnims',
    refresh_geometry_buildings: 'mtRefreshGeometryBuildings',
    verify_db_schema: 'mtVerifyDbSchema',
  };

  // 取翻译；翻译 key 缺失（i18n.t 返回 key 本身）时回退 fallback
  function mtT(key, fallback) {
    try {
      if (window.i18n && typeof window.i18n.t === 'function') {
        const v = window.i18n.t(key);
        if (typeof v === 'string' && v !== key) return v;
      }
    } catch (e) { /* 忽略 i18n 异常，回退原文 */ }
    return fallback !== undefined ? fallback : key;
  }

  // 带占位符参数替换的翻译；缺失时回退 fallback
  function mtTp(key, params, fallback) {
    try {
      if (window.i18n && typeof window.i18n.tp === 'function') {
        const v = window.i18n.tp(key, params);
        if (typeof v === 'string' && v !== key) return v;
      }
    } catch (e) { /* 忽略 i18n 异常，回退原文 */ }
    return fallback !== undefined ? fallback : key;
  }

  // 卡片 label/desc 翻译；MT_CARD_KEYS 缺失或翻译缺失时回退原中文字段
  function mtCardText(card, field) {
    if (field === 'desc' && card.id === 'cleanup_orphan_objects') {
      return adminText('预览将清空的失效建筑引用和将删除的孤立几何体对象，确认后生效。', 'Preview broken building references to clear and orphaned geometry objects to delete. Confirmation required.');
    }
    if (field === 'desc' && card.id === 'cleanup_invalid_model_path') {
      return adminText('预览建筑和世界对象中将清空的无效模型路径，确认后生效。', 'Preview invalid model paths to clear in buildings and world objects. Confirmation required.');
    }
    const base = MT_CARD_KEYS[card.id];
    if (!base) return card[field];
    const key = 'adminMaintenance.' + base + (field === 'desc' ? 'Desc' : '');
    return mtT(key, card[field]);
  }

  // ==================== 脚本卡片配置 ====================

  const scriptCards = [
    {
      id: 'cleanup_invalid_model_path', label: '清理无效 model_path',
      category: 'cleanup', icon: '🧹',
      desc: '扫描并清理指向不存在文件或无效几何类型（如 geometry:village）的 model_path',
      color: '#f0a030',
    },
    {
      id: 'check_broken_references', label: '检查文件引用完整性',
      category: 'check', icon: '🔍',
      desc: '检查 buildings/characters/weapons/world_objects 中所有文件引用是否有效',
      color: '#58a6ff',
    },
    {
      id: 'cleanup_orphan_uploads', label: '清理孤立上传文件',
      category: 'cache', icon: '🗑️',
      desc: '扫描 uploads/ 目录，找出未被数据库引用的文件。先预览再确认删除',
      color: '#f85149',
    },
    {
      id: 'cleanup_orphan_objects', label: '清理孤立世界对象',
      category: 'cleanup', icon: '🪣',
      desc: '清理 world_objects 中引用不存在的 building_id/character_id 的记录',
      color: '#f0a030',
    },
    {
      id: 'cleanup_orphan_char_models', label: '清理未引用角色模型',
      category: 'cleanup', icon: '🧍',
      desc: '扫描 character-templates 目录，清理已删除模板残留的 char-* 角色模型/缩略图。先预览再确认删除',
      color: '#f85149',
    },
    {
      id: 'cleanup_orphan_char_anims', label: '清理未引用角色动画',
      category: 'cleanup', icon: '🎬',
      desc: '扫描 anim-library 与 character-templates，清理未被任何模板/动作库引用的动画文件。先预览再确认删除',
      color: '#f85149',
    },
    {
      id: 'refresh_geometry_buildings', label: '重新初始化基础几何体',
      category: 'repair', icon: '🔄',
      desc: '确保 14 种基础几何体建筑（box/sphere/cylinder 等）存在于 buildings 表',
      color: '#56d364',
    },
    {
      id: 'verify_db_schema', label: '数据库完整性验证',
      category: 'check', icon: '✅',
      desc: '检查关键表结构、必填字段、种子数据是否完整',
      color: '#58a6ff',
    },
  ];

  // ==================== 页面初始化 ====================

  function init() {
    const container = document.getElementById('maintenance-scripts-grid');
    if (!container) return;

    // 渲染脚本卡片
    let html = '';
    scriptCards.forEach((sc) => {
      html += `
        <div class="card maintenance-card" id="card-${sc.id}">
          <div class="card-header" style="display:flex;align-items:center;gap:10px;">
            <span style="font-size:22px;">${sc.icon}</span>
            <div style="flex:1;">
              <div class="card-title" style="font-size:14px;">${mtCardText(sc, 'label')}</div>
            </div>
            <span class="badge" style="background:${sc.color}22;color:${sc.color};font-size:11px;padding:2px 8px;border-radius:10px;">
              ${getCategoryLabel(sc.category)}
            </span>
          </div>
          <div style="padding:0 18px 8px;">
            <p style="font-size:12px;color:#aaa;margin:0 0 8px 0;line-height:1.5;">${mtCardText(sc, 'desc')}</p>
            <div id="status-${sc.id}" style="font-size:11px;color:var(--muted);margin-bottom:6px;"></div>
          </div>
          <div style="padding:8px 18px 14px;display:flex;gap:8px;">
            <button class="btn btn-sm" id="btn-run-${sc.id}"
              onclick="MaintenancePage.runScript('${sc.id}')"
              style="flex:1;background:${sc.color};border-color:${sc.color};">
              ${actionLabel(sc.id)}
            </button>
            <button class="btn btn-sm btn-secondary" id="btn-log-${sc.id}"
              onclick="MaintenancePage.showScriptLogs('${sc.id}')"
              style="font-size:11px;" title="${mtT('adminMaintenance.mtLogTitleAttr', '查看此脚本的历史日志')}">
              ${mtT('adminMaintenance.mtLogBtn', '📋 日志')}
            </button>
          </div>
        </div>`;
    });
    container.innerHTML = html;
    for (const id of pendingCleanup) setCardRunning(id, true);

    // 加载最近执行状态
    loadLastRunStatus();
    refreshLogs();
  }

  function getCategoryLabel(cat) {
    const map = {
      cleanup: mtT('adminMaintenance.mtCatCleanup', '清理'),
      check: mtT('adminMaintenance.mtCatCheck', '检查'),
      cache: mtT('adminMaintenance.mtCatCache', '缓存'),
      repair: mtT('adminMaintenance.mtCatRepair', '修复'),
    };
    return map[cat] || cat;
  }

  // ==================== 加载上次执行状态 ====================

  async function loadLastRunStatus() {
    try {
      const res = await authFetch(`${API_BASE}/scripts-list`);
      const data = await res.json();
      if (!data.scripts) return;

      data.scripts.forEach((s) => {
        const statusEl = document.getElementById('status-' + s.id);
        if (!statusEl) return;

        if (!s.lastRun) {
          statusEl.innerHTML = '<span style="color:var(--muted);">' + mtT('adminMaintenance.mtNeverRun', '从未执行') + '</span>';
          return;
        }

        const st = s.lastRun;
        const icon = st.status === 'success' ? '✅' : st.status === 'error' ? '❌' : '⏳';
        const color = st.status === 'success' ? 'var(--green)' : st.status === 'error' ? '#f85149' : 'var(--muted)';

        const time = new Date(st.started_at);
        const timeStr = time.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

        statusEl.innerHTML = `<span style="color:${color}">${icon} ${mtTp('adminMaintenance.mtLastRun', { time: timeStr }, '上次: ' + timeStr)}</span>
          <div style="font-size:11px;color:${color};margin-top:3px;">${escapeHtml(st.result_summary || '')}</div>`;
      });
    } catch (e) {
      console.error('加载脚本状态失败:', e);
    }
  }

  // ==================== 执行脚本 ====================

  function confirmRecords(card, preview) {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-labelledby', 'maintenance-preview-title');
    dialog.style.cssText = 'margin:auto;max-width:min(560px,95vw);max-height:85vh;padding:22px;border:1px solid var(--border);border-radius:12px;background:var(--sidebar-bg);color:var(--text);font-size:14px;line-height:1.6';
    const append = (tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      dialog.appendChild(el);
      return el;
    };
    append('h3', mtCardText(card, 'label')).id = 'maintenance-preview-title';
    append('p', adminText('仅预览，尚未修改。每类最多显示 5 个样例。', 'Preview only. Up to 5 examples per action. No changes yet.'));
    const groups = [
      [adminText('将清空的引用', 'References to clear'), preview.clearCount, preview.samples.clear],
      [adminText('将删除的世界对象', 'World objects to delete'), preview.deleteCount, preview.samples.remove]
    ];
    for (const [title, count, samples] of groups) {
      append('h4', title + ' · ' + count).style.marginTop = '12px';
      for (const row of samples) {
        const item = append('div', [row.field + ' #' + row.id, row.name, row.value || '—'].filter(Boolean).join(' · '));
        item.style.cssText = 'font-size:12px;overflow-wrap:anywhere;color:var(--muted)';
      }
    }
    const hasChanges = preview.clearCount + preview.deleteCount > 0;
    if (hasChanges) {
      append('p', adminText('确认后无法撤销。预览 5 分钟内有效，数据变化后需重新预览。', 'This cannot be undone. Preview again after 5 minutes or if data changes.')).style.cssText = 'color:var(--red);margin-top:18px';
    }
    const form = append('form', '');
    form.method = 'dialog';
    form.style.cssText = 'display:flex;gap:12px;justify-content:flex-end;margin-top:18px';
    const cancel = document.createElement('button');
    cancel.className = 'btn btn-secondary';
    cancel.autofocus = true;
    cancel.value = 'cancel';
    cancel.textContent = hasChanges ? adminText('取消', 'Cancel') : adminText('关闭', 'Close');
    form.appendChild(cancel);
    if (hasChanges) {
      const confirm = document.createElement('button');
      confirm.className = 'btn btn-danger';
      confirm.value = 'apply';
      confirm.textContent = adminText('确认清理', 'Confirm cleanup');
      form.appendChild(confirm);
    }
    document.body.appendChild(dialog);
    return new Promise(resolve => {
      dialog.onclose = () => {
        dialog.remove();
        resolve(hasChanges && dialog.returnValue === 'apply');
      };
      dialog.showModal();
    });
  }

  async function previewRecords(card) {
    const id = card.id;
    if (pendingCleanup.has(id)) return;
    pendingCleanup.add(id);
    setCardRunning(id, true);
    const request = async previewId => {
      const url = API_BASE + '/' + id.replace(/_/g, '-');
      const res = previewId
        ? await authFetch(url, { method: 'POST', body: JSON.stringify({ confirm: true, previewId }) })
        : await authFetch(url + '/preview', { cache: 'no-store' });
      if (res.status === 409) throw new Error(adminText('预览已过期或数据已变化，请重新预览。', 'Preview expired or data changed. Preview again.'));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    };
    try {
      const preview = await request();
      if (!preview.dryRun || !preview.samples || ((preview.clearCount || preview.deleteCount) && !preview.previewId)) {
        throw new Error(adminText('预览不可用', 'Preview unavailable'));
      }
      if (!await confirmRecords(card, preview)) return;
      const result = await request(preview.previewId);
      if (!result.success || result.dryRun !== false) throw new Error(adminText('未确认执行结果', 'Unable to verify the result'));
      alert(adminText('已清空 ' + result.clearCount + ' 条引用，删除 ' + result.deleteCount + ' 个世界对象。',
        'Cleared ' + result.clearCount + ' references and deleted ' + result.deleteCount + ' world objects.'));
      refreshLogs();
    } catch (error) {
      alert(adminText('维护操作未完成，请核对执行日志。', 'Could not verify cleanup. Check the execution log.') + '\n' + error.message);
    } finally {
      pendingCleanup.delete(id);
      setCardRunning(id, false);
      loadLastRunStatus();
    }
  }

  async function runScript(scriptId, confirmReal = false) {
    const card = scriptCards.find((s) => s.id === scriptId);
    if (!card) return;
    if (recordCleanup.has(scriptId)) return previewRecords(card);

    // 危险操作需要二次确认
    const dangerous = ['cleanup_orphan_uploads', 'cleanup_orphan_char_models', 'cleanup_orphan_char_anims'].includes(scriptId);
    if (dangerous && !confirmReal) {
      const confirmed = confirm(
        mtTp('adminMaintenance.mtConfirmDanger', { label: card.label }, '⚠️ 危险操作确认\n\n"' + card.label + '" 将删除孤立文件。\n\n是否先预览模式查看？\n\n点击"确定"进入预览模式，点击"取消"放弃操作。')
      );
      if (!confirmed) return;
    }

    // 更新 UI 为执行中
    setCardRunning(scriptId, true);

    try {
      const body = dangerous ? { confirm: confirmReal === true } : {};
      const res = await authFetch(`${API_BASE}/${scriptId.replace(/_/g, '-')}`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const data = await res.json();

      if (!res.ok) {
        alert(mtTp('adminMaintenance.mtRunFail', { message: data.error || '未知错误' }, '❌ 执行失败\n\n' + (data.error || '未知错误')));
        return;
      }

      // 危险脚本两段式：预览发现孤儿后，再次确认真删
      if (dangerous && data.dryRun === true && (data.orphanCount || 0) > 0 && !confirmReal) {
        const sample = (data.orphans || []).slice(0, 10).map(o => o.rel || o).join('\n');
        const more = (data.orphans || []).length > 10 ? '\n...' : '';
        const ok = confirm(
          mtTp('adminMaintenance.mtConfirmRealDelete', { count: data.orphanCount, list: sample + more },
            '🔍 预览发现 ' + data.orphanCount + ' 个孤立文件：\n\n' + sample + more + '\n\n确定永久删除吗？\n点击"确定"永久删除，点击"取消"保留文件。')
        );
        setCardRunning(scriptId, false);
        if (ok) { await runScript(scriptId, true); }
        return;
      }

      alert(mtTp('adminMaintenance.mtRunOk', { message: data.message || '操作成功' }, '✅ 执行完成\n\n' + (data.message || '操作成功')));
    } catch (e) {
      alert(mtTp('adminMaintenance.mtNetError', { message: e.message }, '❌ 网络错误\n\n' + e.message));
    } finally {
      setCardRunning(scriptId, false);
      loadLastRunStatus();
      refreshLogs();
    }
  }

  function setCardRunning(scriptId, isRunning) {
    const btn = document.getElementById('btn-run-' + scriptId);
    const statusEl = document.getElementById('status-' + scriptId);

    if (btn) {
      btn.disabled = isRunning;
      btn.textContent = isRunning ? mtT('adminMaintenance.mtRunning', '⏳ 执行中...') : actionLabel(scriptId);
    }
    if (statusEl && isRunning) {
      statusEl.innerHTML = '<span style="color:var(--blue);">' + mtT('adminMaintenance.mtRunningLong', '⏳ 正在执行...') + '</span>';
    }
  }

  // ==================== 执行日志 ====================

  async function refreshLogs() {
    const container = document.getElementById('maintenance-logs');
    if (!container) return;

    try {
      const res = await authFetch(`${API_BASE}/logs?limit=30`);
      const data = await res.json();

      if (!data.logs || data.logs.length === 0) {
        container.innerHTML = '<div style="text-align:center;padding:30px;color:var(--muted);">' + mtT('adminMaintenance.mtNoLogs', '暂无执行记录') + '</div>';
        return;
      }

      let html = '';
      data.logs.forEach((log) => {
        const icon = log.status === 'success' ? '✅' : log.status === 'error' ? '❌' : '⏳';
        const bgColor = log.status === 'error' ? 'rgba(248,81,73,0.06)' : 'transparent';
        const time = new Date(log.started_at);
        const timeStr = time.toLocaleString('zh-CN');

        // 影响行数提示（保持 affected_rows > 0 判断不变，仅提取为变量避免嵌套模板）
        const affectedRowHtml = log.affected_rows > 0
          ? '<div style="color:var(--muted);font-size:11px;">' + mtTp('adminMaintenance.mtAffectedRows', { count: log.affected_rows }, '影响: ' + log.affected_rows + ' 条') + '</div>'
          : '';

        html += `
          <div class="log-row" style="padding:10px 16px;display:flex;align-items:flex-start;gap:10px;
            border-bottom:1px solid var(--border);background:${bgColor};font-size:13px;">
            <span style="width:20px;">${icon}</span>
            <div style="flex:1;">
              <div style="font-weight:600;">${escapeHtml(log.script_label || log.script_id)}</div>
              <div style="color:var(--muted);font-size:12px;margin-top:2px;">
                ${escapeHtml(log.result_summary || (log.status === 'error' ? escapeHtml(log.error_message || '') : ''))}
              </div>
              ${affectedRowHtml}
            </div>
            <div style="font-size:11px;color:var(--muted);white-space:nowrap;">${timeStr}</div>
          </div>`;
      });
      container.innerHTML = html;
    } catch (e) {
      console.error('加载日志失败:', e);
      container.innerHTML = '<div style="text-align:center;padding:30px;color:#f85149;">' + mtT('adminMaintenance.mtLogLoadFail', '加载日志失败') + '</div>';
    }
  }

  /** 查看指定脚本的详细日志 */
  async function showScriptLogs(scriptId) {
    try {
      const res = await authFetch(`${API_BASE}/logs?script_id=${scriptId}&limit=10`);
      const data = await res.json();
      if (!data.logs || data.logs.length === 0) {
        alert(mtT('adminMaintenance.mtNoScriptLogs', '该脚本暂无执行记录'));
        return;
      }

      const card = scriptCards.find((s) => s.id === scriptId);
      let msg = mtTp('adminMaintenance.mtLogHeader', { label: card ? mtCardText(card, 'label') : scriptId }, '📋 ' + (card ? mtCardText(card, 'label') : scriptId) + ' - 最近 10 条记录\n\n');
      data.logs.forEach((log, i) => {
        const icon = log.status === 'success' ? '✅' : log.status === 'error' ? '❌' : '⏳';
        const time = new Date(log.started_at).toLocaleString('zh-CN');
        msg += `${icon} ${time}\n   ${log.result_summary || log.error_message || mtT('adminMaintenance.mtNoDetail', '无详情')}\n\n`;
      });
      alert(msg);
    } catch (e) {
      alert(mtTp('adminMaintenance.mtLogFetchFail', { message: e.message }, '获取日志失败: ' + e.message));
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ==================== 导出 ====================

  return {
    init,
    runScript,
    refreshLogs,
    showScriptLogs,
  };
})();
