// Economy page. Keep pool snapshots separate from open forms and their selected targets.
window.AdminEconomy = (() => {
  'use strict';
  const id = name => document.getElementById(name);
  const t = (zh, en) => window.adminText(zh, en);
  const poolText = text => window.i18n.content('rewardPool', text);
  const node = (tag, cls, value) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (value != null) el.textContent = value;
    return el;
  };
  const button = (text, action, cls = '') => {
    const el = node('button', 'eco-btn ' + cls, text);
    el.type = 'button';
    el.onclick = action;
    return el;
  };
  const number = value => Number(value || 0).toLocaleString(i18n.getCurrentLocale());
  let importPool = null;
  let previousFocus;
  function open(name) {
    const modal = id(name);
    previousFocus = document.activeElement;
    modal.classList.add('is-open');
    modal.querySelector('.eco-window').scrollTop = 0;
    modal.querySelector('input:not([type=hidden])')?.focus({preventScroll:true});
  }
  function close(name) {
    const modal = id(name);
    if (modal.getAttribute('aria-busy') === 'true') return false;
    if (name === 'eco-import-modal') {
      if (id('import-codes-text').value.trim() && !confirm(t('放弃本次尚未导入的兑换码？', 'Discard the codes you have not imported yet?'))) return false;
      id('eco-import-form').reset();
      importPool = null;
    }
    modal.classList.remove('is-open');
    if (previousFocus?.isConnected) previousFocus.focus({preventScroll:true});
    return true;
  }
  // Keep tab navigation inside the open editor. Esc and the close button use the same handler.
  for (const modal of document.querySelectorAll('.eco-modal')) {
    modal.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        modal.querySelector('.eco-x').click();
      } else if (e.key === 'Tab') {
        const els = [...modal.querySelectorAll('button,input,select,textarea,summary')].filter(el => !el.disabled && el.getClientRects().length);
        if (e.shiftKey && e.target === els[0]) { e.preventDefault(); els.at(-1)?.focus(); }
        else if (!e.shiftKey && e.target === els.at(-1)) { e.preventDefault(); els[0]?.focus(); }
      }
    });
    for (const field of modal.querySelectorAll('input[id],textarea[id],select[id]')) {
      const label = field.parentElement.querySelector(':scope > label');
      if (label && !label.htmlFor) label.htmlFor = field.id;
    }
  }

  function poolRow(pool, index) {
    const row = node('article', 'eco-row');
    const grid = node('div', 'eco-pool-grid');
    const title = node('div');
    const name = poolText(pool.pool_name);
    title.append(node('strong', '', name));
    if (pool.description) title.append(node('div', 'eco-muted', poolText(pool.description)));
    const total = number(pool.total_codes), claimed = number(pool.claimed_codes);
    title.append(node('div', 'eco-muted', t('共 ' + total + ' 张 · 已领 ' + claimed + ' 张', total + ' total · ' + claimed + ' claimed')));
    // Expires and reserved drops mean "available" cannot be inferred from total - claimed.
    const remaining = Number(pool.available_codes || 0);
    const ratio = pool.total_codes > 0 ? Math.min(100, 100 * remaining / pool.total_codes) : 0;
    const stock = node('div');
    const line = node('div', 'eco-balance' + (remaining ? '' : ' low'));
    const percent = ratio > 0 && ratio < 1 ? '<1%' : (ratio < 100 && ratio > 99 ? '>99%' : Math.round(ratio) + '%');
    line.append(node('strong','',t('可用 ' + number(remaining) + ' 张', number(remaining) + ' available')),
      node('small','',remaining ? percent : t('待补充','Refill')));
    const track = node('div','eco-track');
    const fill = node('div');
    fill.style.width = ratio + '%';
    track.append(fill);
    stock.append(line, track);
    const actions = node('div','eco-actions');
    const menu = node('div','eco-actions eco-pool-more');
    menu.id = 'eco-pool-actions-' + index;
    menu.hidden = true;
    const more = button('•••', () => {
      menu.hidden = !menu.hidden;
      more.setAttribute('aria-expanded',String(!menu.hidden));
    });
    more.setAttribute('aria-controls',menu.id);
    more.setAttribute('aria-expanded','false');
    more.setAttribute('aria-label', t('更多操作 · ','More actions · ') + name);
    actions.append(
      button(t('查看码', 'View codes'), () => AdminListViews.details('codes',pool.id,t('兑换码 · ','Codes · ') + name), 'link'),
      button(t('导入兑换码','Import codes'), () => openImport(pool)),
      button(t('配置发放','Set up distribution'), () => showPickupRuleModal(pool.id)), more);
    const del = button(t('删除奖励池','Delete pool'), async () => {
      if (!confirm(t('删除「' + name + '」将移除池内全部 ' + total + ' 张兑换码、对应的玩家背包记录，以及绑定此池的 AI 作品奖励规则和领取记录。此操作无法撤销，确认删除？',
          'Delete “' + name + '”? This permanently removes all ' + total + ' codes, related inventory entries, and linked AI content reward rules and claims.'))) return;
      del.disabled = true;
      try {
        const r = await fetch('/api/inventory/pools/' + pool.id, { method:'DELETE' });
        if (!r.ok) {
          showToast(r.status === 409 ? t('玩法任务正在使用该奖励池，无法删除','A quest uses this reward pool. It cannot be deleted.') :
            t('删除奖励池失败','Could not delete the reward pool.'), 'error');
          return;
        }
        showToast(t('已删除奖励池','Pool deleted'), 'success');
        await loadRewards();
      } catch (e) { showToast(t('请求失败','Request failed'), 'error'); }
      finally { del.disabled = false; }
    }, 'danger');
    menu.append(del);
    grid.append(title, stock, actions);
    row.append(grid, menu);
    return row;
  }
  function renderPools(pools) {
    id('eco-pool-count').textContent = pools.length;
    const box = id('pools-content');
    if (pools.length) box.replaceChildren(...pools.map(poolRow));
    else box.replaceChildren(node('div','empty',t('先新建奖励池，再导入兑换码。','Create a reward pool to import codes.')));
  }

  async function createPool() {
    const name = id('pool-name').value.trim();
    if (!name) { id('pool-name').focus(); return showToast(t('请填写奖励池名称','Enter a pool name'), 'error'); }
    const save = id('eco-create'), modal = id('pool-modal');
    if (save.disabled) return;
    save.disabled = true;
    modal.setAttribute('aria-busy','true');
    try {
      const r = await fetch('/api/inventory/pools', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({poolName:name,description:id('pool-desc').value.trim() || null})});
      const data = await r.json();
      if (!r.ok || !data.id) throw new Error(data.error || t('创建失败','Creation failed'));
      modal.removeAttribute('aria-busy');
      close('pool-modal');
      openImport({id:data.id,pool_name:name,available_codes:0});
      showToast(t('奖励池已创建，可继续导入或稍后再导入','Pool created. Import codes now or later.'), 'success');
      loadPools();
    } catch (e) { showToast(e.message, 'error'); }
    finally { save.disabled = false; modal.removeAttribute('aria-busy'); }
  }
  function openImport(pool) {
    importPool = pool;
    id('eco-import-form').reset();
    id('eco-import-options').open = false;
    id('import-result').textContent = '';
    id('eco-configure').hidden = true;
    renderImportTarget();
    updatePreview();
    open('eco-import-modal');
  }
  function renderImportTarget() {
    id('eco-target').textContent = t('目标奖池 · ','Target pool · ') + poolText(importPool.pool_name);
  }
  function lines() {
    return id('import-codes-text').value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  }
  function updatePreview() {
    const batch = lines(), distinct = new Set(batch).size;
    const duplicates = batch.length - distinct;
    const label = id('eco-import-summary');
    label.textContent = t('非空 ' + batch.length + ' 条 · 本批重复 ' + duplicates + ' 条 · 去重后 ' + distinct + ' 条',
      batch.length + ' nonempty · ' + duplicates + ' repeated · ' + distinct + ' distinct');
    label.style.color = duplicates ? 'var(--eco-amber)' : '';
    id('eco-dedupe').hidden = !duplicates;
    id('eco-import-submit').disabled = !distinct || !id('import-reward-name').value.trim();
  }
  const form = id('eco-import-form');
  id('eco-dedupe').onclick = () => {
    const textarea = id('import-codes-text');
    textarea.value = [...new Set(lines())].join('\n');
    textarea.dispatchEvent(new Event('input', {bubbles:true}));
    textarea.focus();
  };
  form.oninput = () => {
    id('import-result').textContent = '';
    id('eco-configure').hidden = true;
    updatePreview();
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const target = importPool;
    const modal = id('eco-import-modal');
    if (!target || id('eco-import-submit').disabled || modal.hasAttribute('aria-busy')) return;
    const rewardName = id('import-reward-name').value.trim();
    const rewardDesc = id('import-reward-desc').value.trim() || null;
    const platformUrl = id('import-platform-url').value.trim() || null;
    const expiresAt = id('import-expires-at').value || null;
    const codes = lines().map(code => ({code,rewardName,rewardDesc,platformUrl,expiresAt}));
    if (!rewardName || !codes.length) return;
    const repeats = codes.length - new Set(codes.map(c => c.code)).size;
    if (repeats && !confirm(t('本批有 ' + repeats + ' 条重复码，继续将按原列表提交，重复码可能多次入库。确认继续？',
      'This batch has ' + repeats + ' repeated codes. Submitting the full list may add duplicates. Continue?'))) return;
    const output = id('import-result');
    output.className = 'eco-muted';
    output.textContent = t('正在导入…','Importing…');
    modal.setAttribute('aria-busy','true');
    const fields = form.querySelectorAll('input,textarea,button');
    fields.forEach(field=>field.disabled=true);
    try {
      const res = await fetch('/api/inventory/pools/' + target.id + '/import', {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({codes})});
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('导入失败','Import failed'));
      output.className = data.imported ? 'eco-ok' : 'eco-error';
      output.textContent = t('导入成功 ' + data.imported + ' 条，跳过 ' + data.skipped + ' 条',
        data.imported + ' imported, ' + data.skipped + ' skipped');
      if (data.imported) {
        id('import-codes-text').value = '';
        id('eco-configure').hidden = false;
      }
      loadPools();
    } catch (err) { output.className = 'eco-error'; output.textContent = err.message; }
    finally {
      fields.forEach(field=>field.disabled=false);
      modal.removeAttribute('aria-busy');
      updatePreview();
      output.scrollIntoView({block:'center'});
    }
  };
  id('eco-configure').onclick = () => {
    const pool = importPool;
    close('eco-import-modal');
    if (pool && !importPool) showPickupRuleModal(pool.id);
  };
  function showClaims() {
    const modal = id('eco-claims');
    modal.showModal();
    modal.scrollTop = 0;
    AdminListViews.load('issued');
  }
  function ruleSummary() {
    const summary = id('eco-rule-summary');
    const enabled = id('pr-enabled').value === '1';
    const current = _pickupRules.find(r => r.id === _prEditId);
    const count = Number(id('pr-count').value);
    const interval = Number(id('pr-interval').value);
    let note = enabled
      ? (current?.enabled ? t('启用中','Enabled') : t('启用后 10 秒内尝试首轮发放','First attempt within 10 seconds of enabling'))
      : t('停用会清空当前未拾取的奖励并停止刷新','Disabling clears active pickups and stops future rounds');
    if (enabled && count && interval) note += t(' · 每 ' + prFmtSec(interval) + ' 发放 ' + count + ' 个',' · ' + count + ' every ' + prFmtSec(interval));
    let warn = !enabled;
    if (id('pr-location-mode').value === 'fixed') {
      const points = id('pr-fixed-points').value.split(/\r?\n/).filter(s=>s.trim()).length;
      note += t(' · 已填 ' + points + ' 个点',' · ' + points + ' points entered');
      if (points && (points < count || points > 50)) {
        warn = true;
        note += t('（点数须不少于每轮数量且最多 50 个）',' (use at least one point per pickup and at most 50 points)');
      }
    }
    summary.textContent = note;
    summary.classList.toggle('warn', warn);
  }
  id('pickup-rule-modal').addEventListener('input', ruleSummary);
  window.addEventListener('genesis:locale', () => {
    if (importPool) {
      renderImportTarget();
      if (!id('eco-import-modal').hasAttribute('aria-busy')) updatePreview();
    }
    if (id('pickup-rule-modal').classList.contains('is-open')) {
      const select = id('pr-pool-add');
      const selected = select.value;
      prFillPoolSelect();
      select.value = selected;
      prRenderPools();
      ruleSummary();
    }
  });
  return { open,close,renderPools,createPool,showClaims,ruleSummary };
})();
