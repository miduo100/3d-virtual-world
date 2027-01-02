'use strict';

const { query } = require('../database/db');
const petVisits = require('./petVisitService');

// 数据库存相对地址。历史数据以及外来副本可能已经是完整 URL。
const cdn = String(process.env.PET_CDN_BASE || '').replace(/\/+$/, '');
function photoUrl(url) {
  return cdn && /^\/(?!\/)/.test(url) ? cdn + url : url;
}

function normalizePhotos(photos) {
  if (!Array.isArray(photos)) return [];
  return photos.map(ph => ({
    slot: ph.slot,
    full: photoUrl(ph.full),
    thumb: photoUrl(ph.thumb),
    mid: photoUrl(ph.mid || ph.thumb),
    aspect: Number.isFinite(Number(ph.aspect)) && Number(ph.aspect) > 0 ? Number(ph.aspect) : null
  }));
}

// 主世界和观察接口共享同一份可见名单与字段白名单。别从用户表推断公开称呼。
async function listPublicPets() {
  const { rows } = await query(
    `SELECT id, name, message, appearance, owner_alias, photos, model_url, model_anims,
            sound_profile, pos_x, pos_z, pos_y, like_count, pet_count, origin_world_name,
            origin_pet_id IS NOT NULL AS visiting
       FROM pet_profiles
      WHERE status IN ('building','ready') AND hidden = false
        AND (origin_pet_id IS NULL OR id = ANY($1::uuid[]))
      ORDER BY created_at DESC, id`, [petVisits.activeIds()]
  );
  return rows.map(p => ({
    id: p.id,
    name: p.name,
    message: p.message || null,
    appearance: p.appearance || null,
    owner_alias: p.owner_alias || null,
    photos: normalizePhotos(p.photos).map(({ slot, thumb, mid, aspect }) => ({ slot, thumb, mid, aspect })),
    model_url: photoUrl(p.model_url),
    sound_profile: p.sound_profile,
    model_anims: p.model_anims && typeof p.model_anims === 'object' ? p.model_anims : null,
    pos_x: p.pos_x, pos_z: p.pos_z, pos_y: p.pos_y,
    like_count: p.like_count, pet_count: p.pet_count,
    origin_world_name: p.origin_world_name || null,
    visiting: p.visiting || undefined
  }));
}

module.exports = { listPublicPets, normalizePhotos, photoUrl };
