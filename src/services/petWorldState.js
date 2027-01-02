'use strict';

// 普通 Agent 只接触与世界页相同的公开集合。坐标由同一轨迹按服务器时间求值。
const fs = require('node:fs/promises');
const path = require('node:path');
const { query } = require('../database/db');
const { listPublicPets } = require('./publicPets');
const { getBehaviorState } = require('./petBehaviorCycleService');
const visits = require('./petVisitService');
const motion = require('../../public/js/petMotion');

const FOLLOW_REFRESH_MS = 1000;
const PAT_DISTANCE = 10;
const PAT_COOLDOWN_MS = 5000;
const pats = new Map();
let snapshot, reading;

function readWorld() {
  if (!reading) {
    reading = Promise.all([listPublicPets(), getBehaviorState()]).then(([pets, behavior]) => {
      const planKey = motion.planKey(pets, behavior);
      snapshot = {
        byId: new Map(pets.map(p => [p.id, p])),
        planKey,
        plan: snapshot?.planKey === planKey ? snapshot.plan : motion.buildPlan(pets, behavior),
        at: Date.now()
      };
      return snapshot;
    }).finally(() => { reading = null; });
  }
  return reading;
}

function publicCard(state, pet, now) {
  if (!pet || (pet.visiting && !visits.isActive(pet.id))) return null;
  const point = motion.sample(state.plan, pet.id, now);
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) return null;
  return {
    id: pet.id, name: pet.name, message: pet.message || null,
    appearance: pet.appearance || null, owner_alias: pet.owner_alias || null,
    visiting: !!pet.visiting, origin_world_name: pet.origin_world_name || null,
    has_model: !!pet.model_url, has_photo: !!pet.photos?.length,
    position: { x: point.x, z: point.z }, speed: point.speed
  };
}

function distance(pos, point) {
  if (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.z)) return Infinity;
  return Math.hypot(pos.x - point.x, pos.z - point.z);
}

async function nearbyPets(pos, radius, limit = 20) {
  const state = await readWorld();
  const now = Date.now();
  const result = [];
  for (const pet of state.byId.values()) {
    const card = publicCard(state, pet, now);
    if (!card) continue;
    const d = distance(pos, card.position);
    if (d <= radius) result.push({ ...card, distance: d });
  }
  return result.sort((a, b) => a.distance - b.distance).slice(0, limit);
}

async function getPet(id) {
  const state = await readWorld();
  return publicCard(state, state.byId.get(id), Date.now());
}

// 跟随每 100ms 采样，但所有跟随者合用一次刷新。失联时停止使用旧坐标。
function peekPet(id) {
  const now = Date.now();
  const age = snapshot ? now - snapshot.at : Infinity;
  if (age >= FOLLOW_REFRESH_MS && !reading) readWorld().catch(() => { snapshot = null; });
  if (!snapshot || age >= 3 * FOLLOW_REFRESH_MS) return null;
  return publicCard(snapshot, snapshot.byId.get(id), now);
}

async function petPicture(id) {
  // 只读本站已公开宠物的正面缩略图，绝不按照片字段发远程请求。
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return null;
  const { byId } = await readWorld();
  const pet = byId.get(id);
  if (!pet || pet.visiting || !pet.photos?.some(p => p.slot === 'front' && p.thumb)) return null;
  try {
    const file = path.join(__dirname, '../../public/uploads/pets', id, 'front_thumb.webp');
    const bytes = await fs.readFile(file);
    if (bytes.length > 256 * 1024) return null;
    return { data: bytes.toString('base64'), mimeType: 'image/webp' };
  } catch {
    return null;
  }
}

function failed(code, status, message) {
  return Object.assign(new Error(message), { code, status });
}

async function patPet(id, actorId, pos) {
  if (!actorId) throw failed('AUTH_REQUIRED', 401, '请先进入世界');
  const state = await readWorld();
  const row = state.byId.get(id);
  const now = Date.now();
  const card = publicCard(state, row, now);
  if (!card) throw failed('PET_NOT_FOUND', 404, '宠物不在当前世界');
  if (distance(pos, card.position) > PAT_DISTANCE) {
    throw failed('TOO_FAR', 403, '请走到宠物 10 米内再抚摸');
  }
  const key = actorId + '|' + id;
  if (pats.get(key) > now) return { counted: false, pet_count: row.pet_count, name: card.name };
  if (pats.size >= 1000) {
    for (const [k, expiry] of pats) if (expiry <= now) pats.delete(k);
  }
  pats.set(key, now + PAT_COOLDOWN_MS);
  try {
    const result = await query(
      `UPDATE pet_profiles SET pet_count = pet_count + 1, updated_at = NOW()
         WHERE id = $1 AND status IN ('building','ready') AND hidden = false
           AND (origin_pet_id IS NULL OR id = ANY($2::uuid[])) RETURNING pet_count`,
      [id, visits.activeIds()]
    );
    if (!result.rows.length) throw failed('PET_NOT_FOUND', 404, '宠物已离开');
    return { counted: true, pet_count: result.rows[0].pet_count, name: card.name };
  } catch (err) {
    pats.delete(key);
    throw err;
  }
}

module.exports = { nearbyPets, getPet, peekPet, petPicture, patPet };
