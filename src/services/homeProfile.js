// 传送只改变本次会话的公开资料。家园登录才能保存或确认外站提议。
const crypto = require('crypto');
const { query } = require('../database/db');
const { problem } = require('./worldEntry');
const home = require('./federatedHome');
const { findOrCreateFederatedUser } = require('./federationUserProvisioner');

const key = (userId, characterId) => 'profile-edit:' + userId + ':' + characterId;
const denied = () => problem('PROFILE_HOME_ONLY', '请登录家园后修改个人资料', 403);
const conflict = () => problem('PROFILE_CONFLICT', '资料或待确认内容已变更，请刷新后重试', 409);
const invalid = () => problem('PROFILE_INVALID', '请检查昵称、简介或邮箱格式', 400);

function direct(actor) {
  if (!actor || actor.guest || actor.fedSessionId || actor.travelUntil) return false;
  return actor.scope === 'scene' ? actor.localProfile === true : !actor.scope && !!actor.username;
}

async function firstCharacter(userId) {
  const r = await query('SELECT id, name, bio FROM characters WHERE user_id=$1 ORDER BY created_at ASC LIMIT 1', [userId]);
  return r.rows[0];
}

// 只把公开字段放入家园签发的授权。多跳由家园重新读取。
async function publicProfile(userId) {
  const c = await firstCharacter(userId);
  // 旧数据可能超过当前表单长度，限制签名体积，避免影响传送和背包。
  if (c?.name) return { name: c.name, bio: (c.bio || '').slice(0, 500), allowProposal: true };
}

// 回家由家园自己签发的用户 ID 定位。外站同邮箱账号只复用角色 ID，不改已有资料。
async function arrive(fed, verify) {
  const { user, context } = verify;
  const info = context.inventoryInfo;
  let returnedHome = !!info?.grant && info.worldId === fed.worldId;
  if (returnedHome && home.checkGrant(fed, info, user.fromWorld.id, true).legacyBridge) {
    // 由旧站短时清单授权接力而来。不能凭它建立家园登录或定位家园账号。
    verify.resumeOwner = info.userId;
    context.inventoryInfo = null;
    returnedHome = false;
  }
  let provisioned;
  if (returnedHome) {
    const grant = home.checkGrant(fed, info, user.fromWorld.id, true);
    const r = await query('SELECT id, username, role FROM users WHERE id=$1', [grant.userId]);
    if (!r.rows.length) throw problem('HOME_MISMATCH', '未找到家园账号', 403);
    provisioned = { user: r.rows[0] };
  } else {
    provisioned = await findOrCreateFederatedUser({
      email: user.email, username: user.username, worldName: user.fromWorld.name, worldId: user.fromWorld.id
    });
  }
  const localUser = provisioned.user;
  const session = await home.attachSession(fed, verify, localUser.id);
  context.inventoryInfo = session.inventoryInfo || null;
  let localCharacter = await firstCharacter(localUser.id);
  if (!localCharacter) {
    const visiting = !returnedHome && localUser.password_hash === 'FEDERATED_USER';
    const nickname = visiting && (session.profile?.name || user.characterName);
    const r = await query(
      'INSERT INTO characters (user_id,name,bio) VALUES ($1,$2,$3) RETURNING id,name,bio',
      [localUser.id, (nickname || localUser.username).slice(0, 100), visiting && session.profile?.bio || null]);
    localCharacter = r.rows[0];
  }
  if (session.profile) localCharacter = { ...localCharacter, name: session.profile.name, bio: session.profile.bio };
  return { localCharacter, localUser, session, provisioned,
    returnedHome: returnedHome || (!!verify.resumeOwner && verify.resumeOwner === localUser.id) };
}

async function visitor(req) {
  const actor = req.sceneUser || req.user;
  if (!actor?.fedSessionId) return null;
  const info = await home.loadSession(req, actor.fedSessionId, actor.userId || actor.id, actor.travelUntil);
  if (!info.grant) return null;
  const fed = require('../routes/federation').getFederationSystem();
  if (!fed) return null;
  const grant = home.checkGrant(fed, info, fed.worldId);
  if (grant.profile?.allowProposal !== true) return null;
  return { info, profile: grant.profile, homeName: fed.trustedWorlds.get(info.worldId)?.worldName };
}

async function draftFor(userId, characterId) {
  const r = await query('SELECT proof FROM federation_arrivals WHERE code_hash=$1 AND expires_at>NOW()', [key(userId, characterId)]);
  if (!r.rows.length) return null;
  const proof = r.rows[0].proof;
  const draft = JSON.parse(proof);
  if (draft.userId !== userId || draft.characterId !== characterId) return null;
  return { draft, proof };
}

async function present(req, character) {
  const actor = req.sceneUser || req.user;
  const id = actor?.userId || actor?.id;
  const owner = !!id && character?.user_id === id;
  if (owner && direct(actor)) {
    const policy = { mode: 'home' };
    const entry = await draftFor(id, character.id);
    if (entry) {
      const { id: pendingId, fromWorldName, name, bio } = entry.draft;
      policy.pending = { id: pendingId, fromWorldName, name, bio };
    }
    return policy;
  }
  if (character) {
    delete character.user_email;
    delete character.realname;
  }
  if (owner && actor.fedSessionId) {
    // 资料授权过期时仍可加载游戏，不给出本地编辑权限。
    const visit = await visitor(req).catch(error => {
      if (!error.status) console.warn('[Profile] 读取来访资料失败', error.code);
      return null;
    });
    if (visit) {
      character.name = visit.profile.name;
      character.bio = visit.profile.bio;
      return { mode: 'visit', homeName: visit.homeName };
    }
  }
  return { mode: 'readonly' };
}

function fields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(k => !allowed.includes(k))) throw denied();
}

function publicEdit(body) {
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 20 ||
      typeof body.bio !== 'string' || body.bio.length > 200 || (body.name + body.bio).includes('\0')) throw invalid();
  return { name: body.name.trim(), bio: body.bio };
}

// 只有已验证的世界请求能进入这里。短期请求去重与草稿替换在同一条语句内完成。
async function propose(grant, sender, body, requestId) {
  if (grant.profile?.allowProposal !== true || !requestId) throw denied();
  fields(body, ['name', 'bio']);
  const edit = publicEdit(body);
  const { userId } = grant;
  const c = await firstCharacter(userId);
  if (!c || grant.profile.name !== c.name || grant.profile.bio !== (c.bio || '').slice(0, 500)) throw conflict();
  const draft = {
    id: crypto.randomUUID(), userId, characterId: c.id, worldId: sender.worldId,
    fromWorldName: sender.worldName || sender.worldId, baseName: c.name, baseBio: c.bio, ...edit
  };
  const r = await query(
    "WITH fresh AS (INSERT INTO federation_arrivals(code_hash,proof,expires_at) VALUES ($1,'',NOW()+INTERVAL '2 minutes') " +
    "ON CONFLICT DO NOTHING RETURNING 1) INSERT INTO federation_arrivals(code_hash,proof,expires_at) " +
    "SELECT $2,$3,NOW()+INTERVAL '24 hours' FROM fresh ON CONFLICT (code_hash) DO UPDATE " +
    "SET proof=EXCLUDED.proof,expires_at=EXCLUDED.expires_at RETURNING 1",
    ['profile-request:' + sender.worldId + ':' + requestId, key(userId, c.id), JSON.stringify(draft)]);
  if (!r.rowCount) throw conflict();
  return { pending: true };
}

async function decide(userId, characterId, body) {
  fields(body, ['decision', 'pendingId']);
  if (!['accept', 'reject'].includes(body.decision)) throw invalid();
  const entry = await draftFor(userId, characterId);
  if (!entry || entry.draft.id !== body.pendingId) throw conflict();
  const { draft, proof } = entry;
  const consume = 'DELETE FROM federation_arrivals WHERE code_hash=$1 AND proof=$2 AND expires_at>NOW() RETURNING 1';
  const params = [key(userId, characterId), proof];
  const result = body.decision === 'reject' ? await query(consume, params) : await query(
    'WITH pending AS (' + consume + ') UPDATE characters SET name=$3,bio=$4,updated_at=NOW() ' +
    'WHERE id=$5 AND user_id=$6 AND name IS NOT DISTINCT FROM $7 AND bio IS NOT DISTINCT FROM $8 ' +
    'AND EXISTS(SELECT 1 FROM pending) RETURNING id,name,bio',
    [...params, draft.name, draft.bio || null, characterId, userId, draft.baseName, draft.baseBio]);
  if (!result.rowCount) throw conflict();
  return { success: true };
}

async function save(req, characterId) {
  const actor = req.sceneUser || req.user;
  const userId = actor?.userId || actor?.id;
  const body = req.body || {};
  if (!userId || !characterId || actor.guest) throw denied();
  if (!direct(actor)) {
    fields(body, ['name', 'bio', 'confirmHome']);
    if (body.confirmHome !== true) throw denied();
    const visit = await visitor(req);
    if (!visit) throw denied();
    const result = await home.requestHome(visit.info, 'profile-propose', publicEdit(body));
    if (result.pending !== true) throw denied();
    return { success: true, pending: true };
  }
  if (typeof body !== 'object') throw invalid();
  if ('decision' in body || 'pendingId' in body) return decide(userId, characterId, body);
  fields(body, ['name', 'realname', 'bio', 'email']);
  const edit = publicEdit({ name: body.name, bio: body.bio ?? '' });
  const email = typeof body.email === 'string' ? body.email.trim() : body.email;
  if (email != null && (typeof email !== 'string' || email.length > 100 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))) throw invalid();
  if (body.realname != null && (typeof body.realname !== 'string' || body.realname.length > 100)) throw invalid();
  try {
    // 家园直接保存优先，同时取消该角色的待确认内容。邮箱冲突会回滚整条语句。
    const r = await query(
      'WITH edited AS (UPDATE characters SET name=$3,realname=CASE WHEN $4 THEN $5 ELSE realname END,' +
      'bio=CASE WHEN $6 THEN $7 ELSE bio END,updated_at=NOW() WHERE id=$1 AND user_id=$2 RETURNING *), ' +
      'account AS (UPDATE users SET email=$8,updated_at=NOW() WHERE id=$2 AND $8::varchar IS NOT NULL AND EXISTS (SELECT 1 FROM edited)), ' +
      "discard AS (DELETE FROM federation_arrivals WHERE code_hash=$9 " +
      'AND EXISTS (SELECT 1 FROM edited)) SELECT * FROM edited',
      [characterId, userId, edit.name, 'realname' in body, body.realname || null,
        'bio' in body, edit.bio || null, email ?? null, key(userId, characterId)]);
    if (!r.rowCount) throw denied();
    return { success: true, character: r.rows[0] };
  } catch (e) {
    if (e.code === '23505') throw problem('PROFILE_CONFLICT', '该邮箱已被其他账号使用', 409);
    throw e;
  }
}

module.exports = { direct, publicProfile, arrive, present, propose, save };
