'use strict';

// 观察、跟随和抚摸只读取主世界已公开的宠物。源资料可能包含私有字段，逐项选取。
const state = require('../services/petWorldState');
const presence = require('./agentPresenceBridge');
const tierService = require('./agentTierService');

const PET_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const PAT_RADIUS = 10;
const text = value => typeof value === 'string' ? value.trim() || null : null;
const distance = (a, b) => a && b ? Math.hypot(a.x - b.x, a.z - b.z) : Infinity;

function publicPet(pet, d) {
  return {
    id: pet.id, name: text(pet.name), owner_alias: text(pet.owner_alias),
    appearance: text(pet.appearance), message: text(pet.message),
    visiting: !!pet.visiting, origin_world_name: text(pet.origin_world_name),
    position: { x: pet.position.x, z: pet.position.z },
    distance: Math.round(d * 100) / 100, speed: Number.isFinite(pet.speed) ? pet.speed : null,
    moving: Number.isFinite(pet.speed) ? pet.speed > 0 : null,
    has_model: !!pet.has_model, has_photo: !!pet.has_photo
  };
}

async function nearby(pos, radius, limit, observer) {
  // REST 支持指定探测中心。即使指定远端坐标，宠物也必须在本人观察半径内。
  const rows = await state.nearbyPets(pos, radius, limit);
  return rows.filter(p => distance(observer, p.position) <= radius)
    .map(p => publicPet(p, distance(pos, p.position)));
}

class PetError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function toPublicError(err) {
  if (err instanceof PetError) return err;
  if (err?.status === 429) return new PetError('rate_limited', '抚摸过于频繁，请稍后再试');
  if (err?.status === 404) return new PetError('target_not_found', '宠物已离开，请重新观察');
  if (err?.code === 'TOO_FAR') return new PetError('too_far', '请走到宠物 10 米内再抚摸');
  return new PetError('pet_unavailable', '宠物信息暂不可用，请稍后重试');
}

function inRange(ctx, pet) {
  const entry = presence.getEntry(ctx.connectionId);
  if (!entry) throw new PetError('no_position', '无法获取当前位置');
  const radius = tierService.clampObserveRadius(ctx.tier);
  const d = distance(entry.position, pet?.position);
  if (!(d <= radius)) throw new PetError('target_not_found', '观察范围内没有这只公开宠物，请重新观察');
  return { pet: publicPet(pet, d), radius, distance: d, position: entry.position };
}

async function locate(ctx, id) {
  if (typeof id !== 'string' || !PET_ID.test(id)) {
    throw new PetError('invalid_pet_id', '请使用 world_observe 返回的宠物 id');
  }
  return inRange(ctx, await state.getPet(id));
}

async function detail(ctx, id, includePhoto) {
  let { pet } = await locate(ctx, id);
  let picture = null;
  if (includePhoto && pet.has_photo) {
    const image = await state.petPicture(id);
    // 读取图片期间，宠物可能被隐藏、离场或移出观察范围。
    pet = inRange(ctx, state.peekPet(id)).pet;
    if (pet.has_photo && image?.mimeType === 'image/webp' && image.data) {
      picture = { mimeType: image.mimeType, data: image.data };
    }
  }
  return { pet, picture };
}

async function pat(ctx, id) {
  const target = await locate(ctx, id);
  if (target.distance > PAT_RADIUS) throw new PetError('too_far', '请走到宠物 10 米内再抚摸');
  const result = await state.patPet(id, ctx.agent.id, target.position);
  return { petId: id, counted: result.counted, pet_count: result.pet_count };
}

module.exports = { nearby, locate, detail, pat, toPublicError };
