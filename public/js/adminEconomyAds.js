// The admin page owns the slot cache and handles editing and deletion.
window.AdminEconomyAds = (() => {
  'use strict';
  const t = (zh, en) => window.adminText(zh, en);
  const hour = 3600000;
  const endingSoon = 72 * hour;

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function remaining(ms) {
    if (ms < 60000) return t('不足 1 分钟', '< 1 min');
    const days = Math.floor(ms / (24 * hour));
    const hours = Math.floor(ms / hour) % 24;
    const minutes = Math.floor(ms / 60000) % 60;
    if (days) return t(days + ' 天 ' + hours + ' 小时', days + 'd ' + hours + 'h');
    if (hours) return t(hours + ' 小时 ' + minutes + ' 分', hours + 'h ' + minutes + 'm');
    return t(minutes + ' 分钟', minutes + ' min');
  }

  function destination(slot) {
    const type = slot.portal_type || slot.trigger_type || 'link';
    switch (type) {
      case 'world':
      case 'teleport':
        return [t('世界传送', 'World transfer'), slot.target_world_name || slot.target_world_url || slot.target_world_id];
      case 'app':
        return [t('应用拉起', 'Open app'), slot.deep_link || slot.target_url];
      default:
        return [type === 'link' ? t('外链跳转', 'External link') : type, slot.target_url];
    }
  }

  function slotRow(slot, now, dates) {
    const row = node('article', 'eco-row eco-ad');
    const end = slot.rent_end ? Date.parse(slot.rent_end) : null;
    const ms = end === null ? Infinity : end - now;
    const title = node('div', 'eco-ad-title');
    title.append(node('strong', '', slot.name));
    if (ms <= 0) title.append(node('span', 'eco-pill eco-ad-expired', t('已过期', 'Expired')));
    else if (!slot.is_active) title.append(node('span', 'eco-pill off', t('已停用', 'Disabled')));
    else if (ms <= endingSoon) title.append(node('span', 'eco-pill warn', t('即将到期', 'Expiring soon')));
    else title.append(node('span', 'eco-pill', t('生效中', 'Active')));

    const info = node('div', 'eco-ad-info');
    info.append(title, node('span', 'eco-muted', t('坐标 ', 'Position ') + window.formatPos(slot.position)));
    if (slot.renter_name) info.append(node('span', 'eco-muted', t('租户 ', 'Renter ') + slot.renter_name));

    const [type, target] = destination(slot);
    const portal = node('div', 'eco-ad-info');
    portal.append(node('span', 'eco-muted', type), node('span', '', target || '—'));

    const lease = node('div', 'eco-ad-info');
    if (end === null) {
      lease.append(node('span', 'eco-muted', t('租期', 'Lease')), node('span', '', t('永久', 'Permanent')));
    } else if (!Number.isFinite(end)) {
      lease.append(node('span', 'eco-muted', t('租期', 'Lease')), node('span', 'eco-ad-warning', t('日期无效', 'Invalid date')));
    } else {
      lease.append(node('span', 'eco-muted', t('到期时间', 'Expires')), node('span', '', dates.format(end)));
      if (ms > 0) {
        const duration = remaining(ms);
        lease.append(node('span', ms <= endingSoon ? 'eco-ad-warning' : 'eco-muted', t('剩余 ' + duration, duration + ' left')));
      }
    }

    const actions = node('div', 'eco-actions');
    const edit = node('button', 'eco-btn', t('编辑', 'Edit'));
    const remove = node('button', 'eco-btn danger', t('删除', 'Delete'));
    edit.type = remove.type = 'button';
    edit.addEventListener('click', () => window.editAdSlot(slot.id));
    remove.addEventListener('click', async () => {
      edit.disabled = remove.disabled = true;
      try {
        await window.deleteAdSlot(slot.id, slot.name);
      } finally {
        edit.disabled = remove.disabled = false;
      }
    });
    actions.append(edit, remove);
    row.append(info, portal, lease, actions);
    return row;
  }

  function render(box, slots) {
    if (!slots.length) {
      box.replaceChildren(node('div', 'eco-row eco-muted', t(
        '暂无广告位，点击「新建广告位」添加。', 'No ad slots yet. Select New ad slot to add one.'
      )));
      return;
    }
    const dates = new Intl.DateTimeFormat(window.i18n.getCurrentLocale(), {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    const now = Date.now();
    box.replaceChildren(...slots.map(slot => slotRow(slot, now, dates)));
  }
  return { render };
})();
