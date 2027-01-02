// Main-world pickups. The admin page owns the rule cache and all API calls.
window.AdminEconomyRules = (() => {
  'use strict';
  const t = (zh, en) => window.adminText(zh, en);
  const poolText = text => window.i18n.content('rewardPool', text);

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function button(label, onClick, cls = '') {
    const btn = node('button', 'eco-btn ' + cls, label);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
  }

  function locationLabel(rule) {
    if (rule.location_mode === 'fixed') {
      const count = rule.fixed_points?.length || 0;
      return t('固定点 × ' + count, 'Fixed points × ' + count);
    }
    if (rule.location_mode === 'circle') {
      return t('随机圆形 · 半径 ' + rule.radius + ' 米', 'Random circle · radius ' + rule.radius + ' m');
    }
    return t('随机矩形', 'Random rectangle');
  }

  function countLabel(label, value) {
    const group = node('div');
    group.append(node('dt', 'eco-muted', label), node('dd', '', value ?? 0));
    return group;
  }

  function extraActions(rule, row) {
    const actions = node('div', 'eco-actions');
    const name = poolText(rule.name);
    // Disable the whole row while a change is in flight. Keep disabled actions disabled.
    const run = fn => async () => {
      const buttons = row.querySelectorAll('button:enabled');
      buttons.forEach(btn => { btn.disabled = true; });
      try {
        await fn(rule.id);
      } finally {
        buttons.forEach(btn => { btn.disabled = false; });
      }
    };
    const now = button(t('立即发一轮', 'Start round now'), run(id => {
      if (rule.enabled && window.confirm(t(
        '立即为「' + name + '」发放新一轮？新一轮会清空上一轮未拾取的物品，并从现在起重新计算下次刷新时间。',
        'Start a new round for “' + name + '” now? This replaces unclaimed pickups and restarts the refresh interval.'
      ))) return window.pickupRuleRunNow(id);
    }));
    now.disabled = !rule.enabled;
    if (!rule.enabled) now.title = t('请先启用该规则', 'Enable this rule first');

    // Disable, clear and delete already ask for confirmation in the page handlers.
    const toggle = button(rule.enabled ? t('停用规则', 'Disable rule') : t('启用规则', 'Enable rule'), run(id => {
      if (rule.enabled || window.confirm(t(
        '启用「' + name + '」？系统将在 10 秒内尝试发放一轮，之后按设定间隔刷新。',
        'Enable “' + name + '”? The scheduler will attempt a round within 10 seconds, then refresh at the configured interval.'
      ))) return window.pickupRuleToggle(id);
    }));
    actions.append(toggle, now,
      button(t('清空场上', 'Clear active'), run(window.pickupRuleClear), 'danger'),
      button(t('删除规则', 'Delete rule'), run(window.pickupRuleDelete), 'danger'));
    return actions;
  }

  function ruleRow(rule, index, poolNames, dates) {
    const row = node('article', 'eco-row eco-rule');
    const main = node('div', 'eco-rule-main');
    const info = node('div', 'eco-rule-info');
    const title = node('div', 'eco-rule-heading');
    title.append(node('strong', '', poolText(rule.name)), rule.enabled
      ? node('span', 'eco-pill', t('已启用', 'Enabled'))
      : node('span', 'eco-pill off', t('已停用', 'Disabled')));
    const pools = (rule.pool_ids || []).map(id => poolNames.get(id) ||
      t('未知奖池 ', 'Unknown pool ') + String(id).slice(0, 8));
    info.append(title,
      node('div', 'eco-muted', t('奖池 ', 'Pools ') + (pools.join(' → ') || '—')),
      node('div', 'eco-muted', locationLabel(rule)));

    const schedule = node('div', 'eco-rule-info');
    const round = rule.current_round || 0;
    const count = rule.per_round_count;
    const interval = window.prFmtSec(rule.refresh_interval_sec);
    const next = rule.enabled && rule.next_round_at ? dates.format(new Date(rule.next_round_at)) : '—';
    schedule.append(
      node('strong', '', t('第 ' + round + ' 轮 · 每轮 ' + count + ' 个', 'Round ' + round + ' · ' + count + ' per round')),
      node('div', 'eco-muted', t('每 ' + interval + ' 刷新', 'Every ' + interval)),
      node('div', 'eco-muted', t('下次刷新 ', 'Next refresh ') + next));
    const counts = node('dl', 'eco-rule-counts');
    counts.append(countLabel(t('当前在场', 'Active'), rule.active_count),
      countLabel(t('累计领取', 'Total claimed'), rule.picked_count));

    const details = node('div', 'eco-rule-extra');
    details.id = 'eco-rule-extra-' + index;
    details.hidden = true;
    const limit = n => n > 0 ? n : t('不限', 'Unlimited');
    details.append(node('div', 'eco-muted', [
      t('每人每轮限领 ', 'Per player per round ') + limit(rule.per_user_per_round),
      t('每人累计限领 ', 'Per player total ') + limit(rule.per_user_total),
      t('拾取物存活 ', 'Pickup lifetime ') + window.prFmtSec(rule.pickup_ttl_sec)
    ].join(' · ')), extraActions(rule, row));

    const actions = node('div', 'eco-actions eco-rule-actions');
    const more = button(t('更多', 'More'), () => {
      details.hidden = !details.hidden;
      more.setAttribute('aria-expanded', String(!details.hidden));
      more.textContent = details.hidden ? t('更多', 'More') : t('收起', 'Less');
    }, 'eco-rule-more');
    more.setAttribute('aria-controls', details.id);
    more.setAttribute('aria-expanded', 'false');
    actions.append(button(t('编辑', 'Edit'), () => window.pickupRuleEdit(rule.id)),
      button(t('轮次记录', 'Round history'), () => window.pickupRuleView(rule.id)), more);
    main.append(info, schedule, counts, actions);
    row.append(main, details);
    return row;
  }

  function render(box, rules, pools) {
    if (!rules.length) {
      box.replaceChildren(node('div', 'eco-row eco-muted', t(
        '暂无发放规则。新建规则，选择奖池并指定主世界的发放地点。',
        'No distribution rules yet. Create a rule to choose a pool and location in the main world.'
      )));
      return;
    }
    const poolNames = new Map((pools || []).map(p => [p.id, poolText(p.pool_name)]));
    const dates = new Intl.DateTimeFormat(window.i18n.getCurrentLocale(), {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    box.replaceChildren(...rules.map((rule, i) => ruleRow(rule, i, poolNames, dates)));
  }

  return { render };
})();
