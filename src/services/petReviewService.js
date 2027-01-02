'use strict';

const { getSpawnPoint } = require('./petBehaviorCycleService');
const petVisits = require('./petVisitService');

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function validateRejectReason(reason) {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) invalid('驳回原因必填');
  if (text.length > 200) invalid('驳回原因最多 200 字');
  return text;
}

// 世界出生点周边 4~22 米，尽量与其它宠物相距至少 1.5 米。
function pickPosition({ x: cx, z: cz }, taken) {
  const point = (x, z) => ({ pos_x: Number(x.toFixed(2)), pos_y: 0, pos_z: Number(z.toFixed(2)) });
  for (let i = 0; i < 30; i++) {
    const angle = Math.random() * Math.PI * 2;
    const radius = 4 + Math.random() * 18;
    const pos = point(cx + Math.cos(angle) * radius, cz + Math.sin(angle) * radius);
    if (!taken.some(p => Math.hypot(p.pos_x - pos.pos_x, p.pos_z - pos.pos_z) < 1.5)) return pos;
  }
  return point(cx + Math.random() * 4 - 2, cz + Math.random() * 4 - 2);
}

// 每批审核共用一次查询，并在内存里保留本批已分配的坐标。不要跨事务复用。
function createPositionAllocator(query) {
  async function load() {
    const spawn = await getSpawnPoint(query);
    const { rows } = await query(
      `SELECT pos_x, pos_z FROM pet_profiles
        WHERE (origin_pet_id IS NULL OR id = ANY($1::uuid[]))
          AND pos_x BETWEEN $2 AND $3 AND pos_z BETWEEN $4 AND $5`,
      [petVisits.activeIds(), spawn.x - 24, spawn.x + 24, spawn.z - 24, spawn.z + 24]
    );
    return { spawn, taken: rows };
  }
  let positions;
  return async function allocatePosition() {
    const { spawn, taken } = await (positions ??= load());
    const pos = pickPosition(spawn, taken);
    taken.push(pos);
    return pos;
  };
}

// 后台和 MCP 均只能处理本地待审记录。读取后再次检查版本，避免覆盖重传或并发审核。
const pending = "WHERE id=$1 AND status='pending' AND origin_pet_id IS NULL";
async function reviewPet({ query, petId, decision, reason, adminId, version, allocatePosition = createPositionAllocator(query) }) {
  if (decision !== 'approve' && decision !== 'reject') invalid('审核操作无效');
  const { rows: [pet] } = await query(
    `SELECT xmin::text AS version, pos_x, pos_y, pos_z FROM pet_profiles ${pending}`, [petId]
  );
  if (!pet || (version !== undefined && version !== pet.version)) return null;

  const params = [petId, pet.version, adminId];
  if (decision === 'reject') {
    const { rows } = await query(
      `UPDATE pet_profiles SET status='rejected', reject_reason=$4,
          reviewed_by=$3, reviewed_at=NOW(), updated_at=NOW()
        ${pending} AND xmin::text=$2 RETURNING id, status, reject_reason`,
      [...params, validateRejectReason(reason)]
    );
    return rows[0] || null;
  }

  const pos = pet.pos_x == null || pet.pos_z == null ? await allocatePosition() : pet;
  const { rows } = await query(
    `UPDATE pet_profiles SET status='building', reject_reason=NULL, pos_x=$4, pos_y=$5, pos_z=$6,
        reviewed_by=$3, reviewed_at=NOW(), updated_at=NOW()
      ${pending} AND xmin::text=$2 RETURNING id, status, pos_x, pos_y, pos_z`,
    [...params, pos.pos_x, pos.pos_y ?? 0, pos.pos_z]
  );
  return rows[0] || null;
}

module.exports = { reviewPet, createPositionAllocator, validateRejectReason };
