/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 主世界和作品外壳共用。到达凭证只在内存里保留到第一次接收。
window.FederationTravel = (() => {
  'use strict';
  const t = (zh, en) => window.PlayerText?.locale() === 'en-US' ? en : zh;
  const retryFromHome = () => new Error(t(
    '旧版跨世界会话无法继续同步，请回到家园世界登录后重新传送。',
    'This older session cannot sync. Sign in at your home world and teleport again.'
  ));
  const invalidTarget = () => new Error(t('目标世界地址不可用。', 'The destination is unavailable.'));
  const secure = u => u.protocol === 'https:' ||
    (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname));
  const shortTicket = value => typeof value === 'string' && /^ft2_[A-Za-z0-9_-]{43}$/.test(value);
  const signedTicket = value => typeof value === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);

  function requireSecure(u = location) {
    if (!secure(u)) throw new Error(t(
      '跨世界登录需要 HTTPS。请从安全入口登录后重试。',
      'Cross-world sign-in requires HTTPS. Sign in through the secure address and try again.'
    ));
  }

  function readArrival() {
    const u = new URL(location.href);
    if (u.searchParams.get('teleport') !== 'true') return null;
    const fragment = new URLSearchParams(u.hash.slice(1));
    let ticket = fragment.get('token') || u.searchParams.get('token');
    try {
      if (!ticket) ticket = sessionStorage.getItem('teleport_token');
      sessionStorage.removeItem('teleport_token');
    } catch (_) { /* 隐私模式仍可使用 URL 内的凭证 */ }
    u.searchParams.delete('teleport');
    u.searchParams.delete('token');
    if (fragment.has('token')) u.hash = '';
    history.replaceState(history.state, '', u.href);
    // 新版短会话只从片段接收，不从查询串或前一页残留的缓存恢复。
    return shortTicket(ticket) && !fragment.has('token') ? null : ticket;
  }

  let arrival = readArrival();
  function takeArrival() {
    const ticket = arrival;
    arrival = null;
    // 签名、来源站版本和一次性使用由本站接收接口核实。ft1 仍只允许 HTTPS。
    if (ticket && !shortTicket(ticket) && !signedTicket(ticket)) requireSecure();
    return ticket;
  }

  function fallbackToWorld() {
    const u = new URL('/world', location.origin);
    const ticket = takeArrival();
    if (ticket) {
      u.searchParams.set('teleport', 'true');
      u.hash = new URLSearchParams({ token: ticket }).toString();
    }
    location.replace(u.href);
  }

  function baseUrl(value) {
    let u;
    try { u = new URL(value); } catch (_) { throw invalidTarget(); }
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || /[?#]/.test(u.href)) {
      throw invalidTarget();
    }
    return u;
  }

  function entryError(code) {
    const messages = {
      LOCAL_UPDATE_REQUIRED: ['本站传送服务尚未更新，请站长核对后端文件并重启 Node 服务。', 'The site operator needs to update and restart the Node service.'],
      HTTPS_REQUIRED: ['目标世界没有可用的 HTTPS 入口，请联系站长。', 'This world has no secure entrance. Please contact its operator.'],
      IDENTITY_CHANGED: ['目标世界身份已变化，请站长核实后重新绑定。', 'The destination identity changed. Ask the operator to verify the connection.'],
      WORLD_NOT_TRUSTED: ['目标世界未建立信任，请刷新世界列表。', 'This world is not trusted. Refresh the world list.'],
      WORLD_UNAVAILABLE: ['目标世界暂时离线或正在检查入口，请稍后重试。', 'This world is offline or its entrances are being checked. Try again shortly.'],
      FEDERATION_UNAVAILABLE: ['本站联邦服务暂不可用，请稍后重试。', 'Federation is temporarily unavailable. Try again shortly.']
    };
    if (!Object.hasOwn(messages, code)) return invalidTarget();
    return Object.assign(new Error(t(...messages[code])), { code });
  }

  async function publicRequest(path) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch('/api/federation/' + path, {
        credentials: 'omit', redirect: 'error', mode: 'same-origin', cache: 'no-store', signal: controller.signal
      });
      return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
    } catch (_) {
      throw entryError('FEDERATION_UNAVAILABLE');
    } finally { clearTimeout(timer); }
  }

  // 只兼容静态页面已更新而 Node 仍运行旧版的窗口期。只读本站的旧信任列表，
  // 不用调用方提供的地址跳转，也不接受旧版登录票据或为背包查询回退。
  async function legacyGuestEntry(url, worldId) {
    const info = await publicRequest('info');
    const site = info.ok && info.data;
    if (!site?.success || !site.world?.worldId || 'travelVersion' in site.world) {
      throw entryError('LOCAL_UPDATE_REQUIRED');
    }
    const res = await publicRequest('worlds');
    const data = res.ok && res.data;
    if (!data?.success || !Array.isArray(data.worlds)) throw entryError('FEDERATION_UNAVAILABLE');
    const requested = url && baseUrl(url).href;
    const matches = data.worlds.filter(w => {
      if (!w?.worldId || (worldId && w.worldId !== worldId)) return false;
      try { return !requested || baseUrl(w.worldUrl).href === requested; }
      catch (_) { return false; }
    });
    if (matches.length !== 1) throw entryError('WORLD_NOT_TRUSTED');
    const world = matches[0];
    if (world.identityChanged !== false) throw entryError('IDENTITY_CHANGED');
    if ('entrypoints' in world || 'protocols' in world || world.status === 'offline') {
      throw entryError('WORLD_UNAVAILABLE');
    }
    return { target: baseUrl(world.worldUrl), version: 0 };
  }

  async function entry(url, worldId, secureOnly = false, account = false) {
    if (!url && !worldId) throw invalidTarget();
    const params = new URLSearchParams(url ? { url: baseUrl(url).href } : { worldId });
    if (secureOnly) params.set('secure', '1');
    if (account) params.set('account', '1');
    const res = await publicRequest('entry?' + params);
    const data = res.data;
    if (res.status === 404 && !data?.code) {
      if (!secureOnly && data?.error === 'Not found') {
        return legacyGuestEntry(url, worldId);
      }
      throw entryError('LOCAL_UPDATE_REQUIRED');
    }
    if (!res.ok || !data?.success) throw entryError(data?.code || 'FEDERATION_UNAVAILABLE');
    const target = baseUrl(data.targetUrl);
    if (secureOnly && target.protocol !== 'https:') throw entryError('HTTPS_REQUIRED');
    return { target, version: data.travelVersion || 1, legacyAccount: data.legacyAccount === true,
      legacyDirect: data.legacyDirect === true, legacyViewOrigin: data.legacyViewOrigin, homeRewardMode: data.homeRewardMode };
  }

  async function visit(url, worldId) {
    const { target } = await entry(url, worldId);
    forgetVisit();
    location.href = target.href;
  }

  async function guestDestination(url, worldId) {
    const { target } = await entry(url, worldId);
    const href = destination({ success: true, guestOnly: true, targetUrl: target.href });
    if (href) forgetVisit();
    return href;
  }

  // 地址由服务端按受信任世界及实际协议能力选择。访客入口永远不拼接身份。
  function destination(data, allowLegacyAccount = false) {
    if (!data?.success) throw invalidTarget();
    const target = baseUrl(data.targetUrl);
    const ticket = data.teleportToken;
    if (allowLegacyAccount || data.legacyAccount) {
      // 只有经本站再次核实、玩家已确认的旧站使用查询串。新版短码始终留在片段中。
      if (!allowLegacyAccount || data.legacyAccount !== true || data.guestOnly !== false ||
          data.inventorySync !== false || !signedTicket(ticket) || ticket.length > 7000) throw invalidTarget();
      // 沿用已核验的握手入口。部分旧站只在首页接收传送，未提供 /world 路由。
      target.searchParams.set('teleport', 'true');
      target.searchParams.set('token', ticket);
      return target.href;
    }
    if (data.guestOnly) {
      return confirm(t(
        '对方暂不支持本次账号同步。继续访问不会携带当前角色、背包或同步奖励。是否继续？',
        'This trip cannot sync your account. Continue without your character, inventory or reward sync?'
      )) ? target.href : null;
    }
    if (!shortTicket(ticket)) {
      requireSecure();
      requireSecure(target);
      if (typeof ticket !== 'string' || !/^ft1_[A-Za-z0-9_-]{43}$/.test(ticket)) throw entryError('LOCAL_UPDATE_REQUIRED');
    }
    target.searchParams.set('teleport', 'true');
    target.hash = new URLSearchParams({ token: ticket }).toString();
    return target.href;
  }

  const oldKeys = ['homeWorldApiUrl', 'homeWorldUserId', 'homeWorldToken',
    'federatedInventoryApiUrl', 'federatedUserId', 'federatedToken'];
  function resetInventory() {
    forgetVisit();
    oldKeys.forEach(key => localStorage.removeItem(key));
    localStorage.removeItem('managedInventoryOwner');
    localStorage.removeItem('managedTravelUntil');
  }

  // 标记仅控制前端过期提示。受信任的家园、用户和授权全部由同源服务端判定。
  function newSession(info, userId, keepScene) {
    resetInventory();
    if (info?.managed && userId) localStorage.setItem('managedInventoryOwner', userId);
    if (info?.managed && Number.isSafeInteger(info.travelUntil)) localStorage.setItem('managedTravelUntil', String(info.travelUntil));
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('gs_token_') && key !== keepScene) localStorage.removeItem(key);
    }
  }

  function managed() {
    return !!localStorage.getItem('managedInventoryOwner');
  }

  function errorMessage(error) {
    if (['SESSION_EXPIRED', 'HOME_EXPIRED', 'HOME_DENIED', 'HOME_MISMATCH'].includes(error.code)) {
      return t('家园授权已失效，请回到家园世界登录后重新传送。',
        'Your home session has expired. Sign in at home and teleport again.');
    }
    if (error.code === 'HOME_UNAVAILABLE') {
      return t('暂时无法连接家园背包，请稍后重试。', 'Home inventory unavailable. Please try again later.');
    }
    if (error.name === 'TypeError' || !error.message) {
      return t('连接失败，请稍后重试。', 'Connection failed. Please try again.');
    }
    return PlayerText.message(error.message, error.code);
  }

  // 已升级的会话由同源后端决定家园。旧会话不允许在外站误领到本地背包。
  function legacyHome() {
    if (managed()) return null;
    const home = localStorage.getItem('homeWorldApiUrl');
    const url = home || localStorage.getItem('federatedInventoryApiUrl');
    if (!url) return null;
    const id = localStorage.getItem(home ? 'homeWorldUserId' : 'federatedUserId');
    let base;
    try { base = baseUrl(url); } catch (_) { throw retryFromHome(); }
    if (base.pathname === '/' && id === localStorage.getItem('userId') &&
        (base.origin === location.origin || (location.protocol === 'https:' && base.host === location.host))) {
      resetInventory();
      return null;
    }
    return { base, id, token: localStorage.getItem(home ? 'homeWorldToken' : 'federatedToken') };
  }

  function requireCurrentSession() {
    if (managed()) {
      const until = Number(localStorage.getItem('managedTravelUntil'));
      if (until && until * 1000 <= Date.now()) throw retryFromHome();
      if (!until) requireSecure();
      if (localStorage.getItem('managedInventoryOwner') !== localStorage.getItem('userId')) throw retryFromHome();
    }
    if (legacyHome()) throw retryFromHome();
  }

  // 只记本标签页的去向。回程必须由家园核实浏览器已有的同一账号登录，不能用旧站身份解锁背包。
  const visitKey = 'legacyBagVisit';
  const visitDuration = 30 * 60 * 1000;
  function forgetVisit() {
    try { sessionStorage.removeItem(visitKey); } catch (_) { /* 隐私模式 */ }
  }

  // 只供本站两条 /teleport/receive 使用。这里仅排除错站票据，验签、账号和授权由服务端核实。
  function receiveRequest(teleportToken, appId) {
    const request = { headers: {}, body: { teleportToken, ...(appId && { appId }) } };
    try {
      const visit = JSON.parse(sessionStorage.getItem(visitKey) || 'null');
      const now = Date.now();
      if (visit?.copy !== true || visit.origin !== location.origin || !visit.userId || !visit.worldId ||
          !Number.isSafeInteger(visit.until) || visit.until <= now || visit.until > now + visitDuration ||
          visit.userId !== localStorage.getItem('userId') || managed() || legacyHome() ||
          !signedTicket(teleportToken) || teleportToken.length > 99000) return request;
      const payload = teleportToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const source = JSON.parse(atob(payload));
      if (source.iss !== visit.worldId || source.sourceWorldId !== visit.worldId) return request;
      const token = localStorage.getItem('token');
      if (token && /^[\w.~-]+$/.test(token)) {
        request.headers.Authorization = 'Bearer ' + token;
        request.body.collectLegacyItems = true;
      }
    } catch (_) { /* 回程仍走普通登录 */ }
    return request;
  }

  function bagMessage(result) {
    if (result?.status === 'unavailable') return t(
      '本次未能读取外站背包。请在发放世界查看和核销券码。',
      'The other inventory was unavailable. Check and redeem your codes in the issuing world.');
    if (result?.status !== 'ok' || !Number.isSafeInteger(result.total) || !Number.isSafeInteger(result.added) ||
        result.added < 0 || result.added > result.total) return '';
    return t('本次读取外站券 ' + result.total + ' 张，家园新增 ' + result.added + ' 张副本。核销以发放世界为准。',
      'Read ' + result.total + ' external vouchers and added ' + result.added + ' copies at home. The issuing world determines redemption status.');
  }

  function voucherLabel(detail) {
    return detail
      ? t('外站券副本 · 核销以发放世界为准', 'External voucher copy · The issuing world determines redemption status')
      : t('外站券', 'External voucher');
  }

  function labelVoucher(container, item, detail = false) {
    if (!item.legacy_external || !container) return;
    const label = document.createElement('div');
    label.style.cssText = 'color:#ffcf63;line-height:1.4;overflow-wrap:anywhere;' +
      (detail ? 'font-size:14px;margin:10px 0' : 'font-size:10px;margin-top:4px');
    label.dataset.voucherLabel = detail ? 'detail' : 'badge';
    label.textContent = voucherLabel(detail);
    container.appendChild(label);
    if (detail && item.source_world_name) {
      const source = document.createElement('bdi');
      source.style.cssText = 'display:block;font-weight:bold;overflow-wrap:anywhere';
      source.textContent = item.source_world_name;
      container.appendChild(source);
    }
  }

  window.addEventListener?.('genesis:locale', () => {
    document.querySelectorAll('[data-voucher-label]').forEach(el => {
      el.textContent = voucherLabel(el.dataset.voucherLabel === 'detail');
    });
  });

  // HTTP 页面可能没有 Clipboard API。只在点击时向本人展示原始文本供手动复制。
  async function copyCode(button, code) {
    try {
      await navigator.clipboard.writeText(code);
      button.textContent = '✅ ' + PlayerText.t('已复制！');
      setTimeout(() => { button.textContent = PlayerText.t('📋 复制兑换码'); }, 2000);
    } catch (_) {
      window.prompt(t('请手动复制兑换码', 'Copy the voucher code manually'), code);
    }
  }

  async function homeLoginOnReturn(data) {
    try {
      const visit = JSON.parse(sessionStorage.getItem(visitKey) || 'null');
      sessionStorage.removeItem(visitKey);
      const owner = data.user?.id;
      const token = localStorage.getItem('token');
      // 旧版标记只用于 HTTPS。HTTP 原登录只能在出发时的同一来源内核实。
      const sameHome = visit?.origin ? visit.origin === location.origin : location.protocol === 'https:';
      const legacyReturn = visit && data.inventoryInfo?.legacyAccount && sameHome &&
        visit.until > Date.now() && visit.worldId === data.inventoryInfo.homeWorldId && visit.userId === owner;
      // 新版由家园验证回程授权。两种回程都必须另行核实当前来源的原登录。
      if ((!legacyReturn && data.returnedHome !== true) || !owner || !token || managed() || legacyHome() ||
          localStorage.getItem('userId') !== owner) return null;
      const response = await fetch('/api/auth/me', {
        mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(5000)
      });
      const me = response.ok && await response.json();
      if (me?.success && me.localLogin === true && me.user?.id === owner && localStorage.getItem('token') === token &&
          localStorage.getItem('userId') === owner && !managed()) return token;
    } catch (_) { /* 没有原登录时仍按旧站来访处理 */ }
    return null;
  }

  // 先按本世界的握手记录选址。用户取消时不生成票据，不消耗实体门冷却。
  async function prepareRemote(url, worldId, generate, confirmLabel, owner = localStorage.getItem('userId')) {
    requireCurrentSession();
    const { target, version, legacyAccount, legacyViewOrigin, legacyDirect, homeRewardMode } = await entry(url, worldId, false, true);
    // 由家园预检给出允许申请清单的网页来源，和旧站实际查询的 HTTPS 地址分开。
    const view = legacyAccount === true && legacyViewOrigin === location.origin && !managed() &&
      !!owner && localStorage.getItem('userId') === owner && !!localStorage.getItem('token');
    const visiting = managed() && !!owner && localStorage.getItem('managedInventoryOwner') === owner &&
      localStorage.getItem('userId') === owner && !!localStorage.getItem('token');
    const direct = legacyAccount && legacyDirect && (view || visiting);
    const mixed = !secure(location) || !secure(target);
    if (!version || (mixed && version < 2)) {
      const href = destination({ success: true, guestOnly: true, targetUrl: target.href });
      if (href) forgetVisit();
      return href;
    }
    if (legacyAccount) {
      const text = direct ? t(
        '将携带账号和模型前往 ' + target.host + '。30 分钟内允许已连接的旧站查看家园背包清单（不含券码），打怪新券立即发回最初家园。部分旧站不留副本，断网或过期可能丢券。请勿继续传往不支持直发的旧站。换号前请先在旧站退出。' +
          (view ? '在此期间用同一标签页直接返回时，允许家园读取该站个人背包，补收已有外站券码。' : ''),
        'Travel to ' + target.host + ' with your account and model. For 30 minutes, allow connected older worlds to see your home inventory list without codes and immediately send monster vouchers to your original home. Some do not keep a copy. Disconnection or expiry can lose vouchers. Avoid onward travel to unsupported older worlds. Sign out there before switching accounts.' +
          (view ? ' If you return directly in this tab during that time, allow home to read your inventory there and copy existing external codes.' : '')
      ) : view ? t(
        '将携带账号和角色模型前往 ' + target.host + '。该旧站可在 30 分钟内查看家园背包清单，不含券码。新券先存当地，家园背包不会立即增加。请在 30 分钟内用同一标签页直接传回家园，允许家园读取该站个人背包并保存外站券码副本。核销以发放世界为准。换号前请先在旧站退出。',
        'Travel to ' + target.host + ' with your account and character model. Allow this older world to view your home inventory without codes for 30 minutes. New vouchers are stored there first and will not appear at home immediately. Return directly home in the same tab within 30 minutes to allow home to read your inventory there and save copies of the external voucher codes. The issuing world determines redemption status. Sign out there before switching accounts.'
      ) : t(
        '将携带账号和角色模型前往 ' + target.host + '。本次只能查看当地背包，新拾取的奖励只存当地。要查看家园物品，请先从家园的 HTTPS 入口直接登录后再传送。',
        'Travel to ' + target.host + ' with your account and character model. Only local inventory is available. New rewards stay there. To view home items, sign in directly at your HTTPS home world and teleport again.'
      );
      const warning = mixed ? t(
        'HTTP 未加密，邮箱和临时凭证可能被截获或记录。请勿分享传送链接。是否继续？',
        'HTTP is unencrypted. Your email and temporary credentials may be intercepted or logged. Do not share the travel link. Continue?'
      ) : t(
        '旧版网址包含邮箱和短时传送凭证，可能被记录。是否继续？',
        'The older URL includes your email and a temporary sign-in ticket, which may be logged. Continue?'
      );
      if (!confirm(text + '\n' + warning)) return null;
    } else if (mixed) {
      // 能力提示只说明对端声明。发券是否到账由家园回执决定。
      const notice = homeRewardMode === 'server' ? t(
        '新奖励将立即发往注册家园。断网时由发放世界保留并重试。\n',
        'New rewards go directly to your home world. The issuing world keeps a copy and retries if offline.\n'
      ) : '';
      const text = notice + t(
        '本次传送涉及 HTTP，网页连接未加密。将使用最长 30 分钟的临时登录，家园连接异常时可能无法同步背包和奖励。是否继续前往 ',
        'This trip uses an unencrypted HTTP page and a temporary sign-in of up to 30 minutes. Inventory and rewards depend on your home connection. Continue to '
      );
      if (!confirm(text + target.host + '?')) return null;
    } else if (confirmLabel && !confirm(confirmLabel)) return null;
    if (view && (owner !== localStorage.getItem('userId') || managed() || legacyHome())) throw retryFromHome();
    if (direct && visiting && (!managed() || owner !== localStorage.getItem('userId') ||
        localStorage.getItem('managedInventoryOwner') !== owner)) throw retryFromHome();
    const data = await generate(legacyAccount === true, view, direct);
    // 门配置或握手记录在确认期间可能被更改，不能把票据带到另一个入口。
    if (baseUrl(data?.targetUrl).href !== target.href) throw entryError('WORLD_NOT_TRUSTED');
    const href = destination(data, legacyAccount === true);
    if (href && (view || direct) && !data.legacyInventoryView) {
      alert(t('没有取得家园背包授权。本次仍会携带账号和模型，只显示当地背包。要查看家园物品，请回到家园直接登录后再传送。',
        'Home inventory access was not granted. Your account and model will travel with local inventory only. Sign in directly at home and teleport again to view home items.'));
    }
    if (href && direct && data.legacyInventoryView && data.legacyDirect !== true) {
      alert(t('未取得即时回传授权，新券将留在当地。', 'Immediate delivery was not authorized. New vouchers will stay in this world.'));
    } else if (href && view && !direct && data.legacyInventoryView && data.legacyBagCopy !== true) {
      alert(t('本次可查看家园物品，但回程无法保存外站券码副本。请在发放世界查看和核销。',
        'You can view home items, but external codes cannot be copied on this trip. Check and redeem them in the issuing world.'));
    }
    if (href) {
      try {
        sessionStorage.removeItem(visitKey);
        if (view && data.legacyInventoryView === true && data.legacyViewWorldId && owner === localStorage.getItem('userId') && !managed()) {
          sessionStorage.setItem(visitKey, JSON.stringify({ worldId: data.legacyViewWorldId,
            userId: owner, until: Date.now() + visitDuration, origin: location.origin,
            ...(data.legacyBagCopy === true && { copy: true }) }));
        }
      } catch (_) { /* 隐私模式下回程可能需要重新登录 */ }
    }
    return href;
  }

  async function travel(target, position = null, portalUrl = null, confirmLabel) {
    const href = await prepareRemote(portalUrl || target.targetWorldUrl, target.targetWorldId, (allowLegacyAccount, allowLegacyInventoryView, allowLegacyDirect) =>
      API.post('/federation/teleport/generate', {
        ...target, travelVersion: 2, allowLegacyAccount, allowLegacyInventoryView,
        allowLegacyDirect: allowLegacyDirect || undefined, allowLegacyBagCopy: allowLegacyInventoryView || undefined, context: window.FederationPayload.buildContext(position)
      }), confirmLabel, window.GAME_STATE?.isGuest ? null : window.GAME_STATE?.userId || localStorage.getItem('userId'));
    if (href) location.href = href;
    return !!href;
  }

  async function inventory() {
    const userId = localStorage.getItem('userId');
    const session = localStorage.getItem('token');
    if (!userId || !session) throw new Error(t('请重新登录。', 'Please sign in again.'));
    const old = legacyHome();
    if (!old) {
      requireCurrentSession();
      const data = await API.get('/inventory/bag/' + encodeURIComponent(userId));
      if (userId !== localStorage.getItem('userId')) throw retryFromHome();
      return data;
    }

    // 旧版只读兼容。只向原家园同主机、同端口、同路径的 HTTPS 入口发送旧家园凭据。
    // 禁止重定向、Cookie 和 HTTP 回退。任何校验失败都不能改查当前世界。
    try {
      if (location.protocol !== 'https:' || !old.id || !old.token || old.token === session ||
          old.base.host === location.host) throw retryFromHome();
      const { target } = await entry(old.base.href, null, true);
      if (target.protocol !== 'https:' || target.host !== old.base.host ||
          target.pathname.replace(/\/+$/, '') !== old.base.pathname.replace(/\/+$/, '') ||
          localStorage.getItem('userId') !== userId || localStorage.getItem('token') !== session) {
        throw retryFromHome();
      }
      const res = await fetch(target.href.replace(/\/+$/, '') + '/api/inventory/bag/' + encodeURIComponent(old.id), {
        headers: { Authorization: 'Bearer ' + old.token }, credentials: 'omit',
        redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
      if (!res.ok) throw retryFromHome();
      const data = await res.json();
      if (!Array.isArray(data.items) || localStorage.getItem('userId') !== userId ||
          localStorage.getItem('token') !== session) throw retryFromHome();
      return data;
    } catch (_) { throw retryFromHome(); }
  }

  return {
    takeArrival, fallbackToWorld, visit, destination, secure, guestDestination, prepareRemote,
    resetInventory, newSession, receiveRequest, bagMessage, labelVoucher, copyCode, homeLoginOnReturn,
    managed, requireCurrentSession, travel, inventory, errorMessage
  };
})();
