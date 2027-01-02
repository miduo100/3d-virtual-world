/**
 * 跨服宠物只在本次传送的主人在线时可见。在线表与主世界 WS 同进程；
 * 重启后默认无外来宠物，不能仅凭角色 ID 或历史副本重新激活。
 */
const { randomUUID } = require('crypto');
const { query } = require('../database/db');

const RESUME_MS = 120000;
const visits = new Map();         // 传送凭据 -> 本次实际接收的副本
const bySocket = new WeakMap();   // 不把凭据写入会广播的玩家信息
const online = new Map();         // 本地副本 ID -> 正在展示它的访问次数
const temporary = new Map();      // 仅回收本进程新建且仍是同一版本的临时记录

function activeIds() {
  return Array.from(online.keys());
}

function expireLater(key, visit) {
  // 宽限期只用于加载、刷新和重连，断开时已从 online 移除。
  visit.timer = setTimeout(async function expirePetVisit() {
    if (visit.connections || visits.get(key) !== visit) return;
    visits.delete(key);
    const unused = new Set(visit.ids.filter(id => temporary.has(id)));
    for (const other of visits.values()) {
      for (const id of other.ids) unused.delete(id);
    }
    if (!unused.size) return;
    const ids = Array.from(unused);
    const revisions = ids.map(id => temporary.get(id));
    for (const id of ids) temporary.delete(id);
    try {
      // 本地原宠、管理员处理过的记录、收起偏好与互动数据均保留。
      // 再次入境的 UPSERT 会更新 updated_at，不能误删并发到达的新副本。
      await query(
        `DELETE FROM pet_profiles p
          USING unnest($1::uuid[], $2::timestamptz[]) AS expired(id, revision)
          WHERE p.id = expired.id AND p.updated_at = expired.revision
            AND p.origin_pet_id IS NOT NULL AND p.origin_world_url IS NOT NULL
            AND p.hidden = false AND p.like_count = 0 AND p.pet_count = 0 AND p.reviewed_at IS NULL`,
        [ids, revisions]
      );
    } catch (error) {
      console.warn('[FedPet] 回收临时副本失败，已停止展示:', error.message);
    }
  }, RESUME_MS);
  visit.timer.unref();
}

function issue(characterId, copies) {
  const key = randomUUID();
  const ids = [...new Set(copies.map(copy => copy.id))];
  for (const copy of copies) {
    if (copy.created || temporary.has(copy.id)) temporary.set(copy.id, copy.revision);
  }
  const visit = { characterId, ids, connections: 0, timer: null };
  visits.set(key, visit);
  expireLater(key, visit);
  return key;
}

function leave(socket) {
  const entry = bySocket.get(socket);
  if (!entry) return [];
  bySocket.delete(socket);
  const { key, visit } = entry;
  if (--visit.connections > 0) return [];
  expireLater(key, visit);
  const removed = [];
  for (const id of visit.ids) {
    const count = online.get(id) - 1;
    if (count > 0) online.set(id, count);
    else {
      online.delete(id);
      removed.push(id);
    }
  }
  return removed;
}

function join(socket, { petVisit, characterId, isGuest }) {
  const visit = !isGuest && visits.get(petVisit);
  const valid = visit && visit.characterId === characterId;
  if (valid && bySocket.get(socket)?.visit === visit) return;
  const removed = leave(socket);
  if (valid) {
    clearTimeout(visit.timer);
    bySocket.set(socket, { key: petVisit, visit });
    if (++visit.connections === 1) {
      for (const id of visit.ids) online.set(id, (online.get(id) || 0) + 1);
    }
  }
  return { added: !!valid, removed: removed.filter(id => !online.has(id)) };
}

module.exports = { issue, join, leave, activeIds, isActive: id => online.has(id) };
