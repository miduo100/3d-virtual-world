// 未升级的网页支持 federatedInventoryApiUrl。只开放独立的只读清单，
// 旧客户端只申请清单时不提供写入凭据。即时回传另用独立的个人外站券接口。
const crypto = require('node:crypto');
const { query } = require('../database/db');
const { checkedUrl, selectEntry, problem } = require('./worldEntry');

const path = '/legacy-view';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const viewKey = token => 'legacy-view:' + hash(token);
const denied = () => problem('VIEW_EXPIRED', '请在家园重新登录并传送后再查看物品', 403);

function base(fed) {
  const url = checkedUrl(fed.worldUrl);
  return url?.startsWith('https://') ? url : null;
}

// 双入口家园可以从 HTTP 网页出发。只认已配置的家园主机和端口，
// 不使用浏览器提供的地址拼接查询接口。清单始终由 HTTPS 家园提供。
function departureOrigin(fed, protocol) {
  const site = base(fed);
  if (!site || (protocol !== 'http' && protocol !== 'https')) return null;
  return protocol + '://' + new URL(site).host;
}

async function issue(fed, req, userId, world, targetUrl) {
  const origin = departureOrigin(fed, req.protocol);
  const actor = req.user || req.sceneUser;
  if (!origin || req.get('origin') !== origin || !actor || (actor.userId || actor.id) !== userId ||
      actor.fedSessionId || actor.fedHome || actor.travelUntil || actor.guest ||
      req.body?.allowLegacyInventoryView !== true) return null;

  const site = base(fed);
  const token = 'fbv1_' + crypto.randomBytes(32).toString('base64url');
  const view = {
    userId, worldId: world.worldId, origin: new URL(targetUrl).origin,
    key: hash(world.publicKey), homeId: fed.worldId
  };
  // 复用临时表和清理任务，前缀与一次性登录码分开。只存随机码摘要，不存物品或兑换码。
  await query("INSERT INTO federation_arrivals(code_hash,proof,expires_at) VALUES ($1,$2,NOW()+INTERVAL '30 minutes')",
    [viewKey(token), JSON.stringify(view)]);
  return { apiBaseUrl: site + '/api/federation' + path, userId, token };
}

function mount(router, getFed, securityCheck, safeError) {
  // 后半段路径由旧客户端固定追加。此凭证只能在这个 GET 路由使用。
  router.get(path + '/api/inventory/bag/:userId', securityCheck, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const fed = getFed();
      const match = /^Bearer (fbv1_[A-Za-z0-9_-]{43})$/.exec(req.get('authorization') || '');
      if (!fed || !base(fed) || !match || !req.secure) throw denied();
      const result = await query('SELECT proof FROM federation_arrivals WHERE code_hash=$1 AND expires_at>NOW()',
        [viewKey(match[1])]);
      if (!result.rowCount) throw denied();
      const view = JSON.parse(result.rows[0].proof);
      const peer = fed.trustedWorlds.get(view.worldId);
      if (view.homeId !== fed.worldId || req.params.userId !== view.userId || !peer?.publicKey ||
          req.get('origin') !== view.origin || hash(peer.publicKey) !== view.key ||
          new URL(selectEntry(fed, peer).targetUrl).origin !== view.origin) throw denied();

      res.set('Access-Control-Allow-Origin', view.origin);
      res.vary('Origin');
      await sendList(req, res, view.userId, false);
    } catch (e) { safeError(res, e); }
  });
}

async function sendList(req, res, userId, direct) {
  const { rows } = await query(
    'SELECT rc.reward_name, pi.is_used, pi.acquired_at FROM player_inventory pi ' +
    'JOIN reward_codes rc ON rc.id=pi.code_id WHERE pi.user_id=$1 ORDER BY pi.acquired_at DESC',
    [userId]);
  // 旧版用 innerHTML 渲染名称，不能输出未经转义的原文、兑换信息或任意链接。
  const english = /^en/i.test(req.get('accept-language') || '');
  const desc = direct ? (english
    ? 'External vouchers go to your home inventory. Check your codes at home.'
    : '外站券直接发往家园。请在家园查看券码，核销以发放方为准。') : english
    ? 'View codes at home. New rewards are stored here first. If you opted in, return in this tab within 30 minutes to save voucher copies.'
    : '家园清单仅供查看。新券先存当地。已同意保存外站券的玩家，请在出发后 30 分钟内从原标签页回家园查看券码。';
  const items = await require('./legacyBagCopies').withCopies(userId, rows);
  res.json({ items: items.map(row => ({
    reward_name: String(row.reward_name || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    reward_desc: desc, is_used: row.is_used, acquired_at: row.acquired_at
  })) });
}

module.exports = { departureOrigin, issue, mount, sendList };
