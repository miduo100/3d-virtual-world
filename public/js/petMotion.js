/**
 * 宠物水平轨迹。浏览器与服务端使用同一份名单、行为快照和服务器毫秒时间。
 * 不读本机时钟，不累加帧间隔。编排时生成闭合路线，采样成本与已过时间无关。
 */
(function () {
  'use strict';

  function number(value, fallback) {
    return value != null && Number.isFinite(Number(value)) ? Number(value) : fallback;
  }
  function clamp(value, min, max, fallback) {
    return Math.max(min, Math.min(max, number(value, fallback)));
  }
  function center(point) {
    return { x: number(point?.x, 0), z: number(point?.z, 0) };
  }
  function offset(point, angle, radius) {
    return { x: point.x + Math.cos(angle) * radius, z: point.z + Math.sin(angle) * radius };
  }

  // 每条路线有独立种子，增删宠物、名单排序和模型加载状态不会改变其他宠物的随机序列。
  function sequence(key) {
    let seed = 2166136261;
    for (let i = 0; i < key.length; i++) seed = Math.imul(seed ^ key.charCodeAt(i), 16777619);
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), seed | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 缓存键和建表共用同一份归一化参数。显示名称、互动计数、图片等不会触发路线重建。
  function settings(b = {}) {
    const phase = {
      type: b.phaseType || 'free',
      key: b.phaseKey,
      since: typeof b.since === 'number' ? number(b.since, 0) : Date.parse(b.since || '') || 0
    };
    if (phase.type === 'groups') {
      const config = b.cfg?.phases?.find(p => p.key === b.phaseKey);
      phase.min = Math.round(clamp(b.groupsMin ?? config?.groups_min, 2, 10, 2));
      phase.max = Math.round(clamp(b.groupsMax ?? config?.groups_max, phase.min, 10, 4));
    } else if (phase.type === 'gather') {
      phase.center = center(b.gather || b.roamCenter);
      phase.radius = clamp(b.gatherRadius, 10, 60, 60);
      phase.max = Math.round(clamp(b.gatherMax, 1, 60, 60));
    } else if (phase.type === 'roam') {
      phase.center = center(b.roamCenter);
      phase.radius = clamp(b.roamRadius, 20, 1000, 400);
    }
    return phase;
  }

  function byId(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  function planKey(pets, behavior) {
    const anchors = pets.slice().sort(byId).map(p => [p.id, number(p.pos_x, 0), number(p.pos_z, 0)]);
    return JSON.stringify([settings(behavior || {}), behavior?.previous ? settings(behavior.previous) : null, anchors]);
  }

  function placeTeam(team) {
    const middle = { x: 0, z: 0 };
    for (const row of team) {
      middle.x += row.home.x / team.length;
      middle.z += row.home.z / team.length;
    }
    const radius = Math.max(2, team.length * 0.45);
    team.forEach((row, j) => {
      row.home = offset(middle, Math.PI * 2 * (team[0].order + j / team.length), radius);
      row.radius = 1;
    });
  }

  // 按种子生成的 32 位序号逐位分区。边界不随总数变化，加入或离开只影响附近的小队。
  function groupHomes(rows, { min, max }) {
    rows.sort((a, b) => a.order - b.order || byId(a, b));
    const fits = n => Math.ceil(n / max) <= Math.floor(n / min);
    function divide(start, end, low, width) {
      const n = end - start;
      if (!n) return;
      if (n > max && width > 1 / 4294967296) {
        const mid = low + width / 2;
        let split = start;
        while (split < end && rows[split].order < mid) split++;
        if (fits(split - start) && fits(end - split)) {
          divide(start, split, low, width / 2);
          divide(split, end, mid, width / 2);
          return;
        }
      }
      // 分区边界会留下过小的队伍时，仅在当前分区内均分。
      const count = Math.ceil(n / max);
      for (let i = 0; i < count; i++) {
        placeTeam(rows.slice(start + Math.floor(i * n / count), start + Math.floor((i + 1) * n / count)));
      }
    }
    divide(0, rows.length, 0, 1);
  }

  function leg(from, to, travel, pause, variant) {
    const dx = to.x - from.x, dz = to.z - from.z;
    return {
      from, to, dx, dz, travel, duration: travel + pause, variant,
      speed: Math.hypot(dx, dz) * 1000 / travel, heading: Math.atan2(dx, dz)
    };
  }

  function route(row, slow) {
    const { home, radius, random } = row;
    const points = [home];
    let angle = random() * Math.PI * 2;
    for (let i = 1; i < 10; i++) {
      angle += 1 + random() * 4;
      points.push(offset(home, angle, radius * (0.5 + random() * 0.5)));
    }
    const legs = points.map((from, i) => {
      const to = points[(i + 1) % points.length];
      const speed = (slow ? 0.4 : 0.8) * (1 + random() * 0.5);
      const travel = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.z - from.z) * 1000 / speed));
      // 长停顿可播趴卧等变体。不能让动作文件是否成功加载、片长等客户端信息决定停多久。
      const variant = random() < 0.6 ? random() : null;
      const pause = Math.round(variant == null ? 2000 + random() * 3000 : 5000 + random() * 4000);
      return leg(from, to, travel, pause, variant);
    });
    return { legs, period: legs.reduce((sum, item) => sum + item.duration, 0), core: row.core, home };
  }

  function atLeg(item, ms) {
    if (ms >= item.travel) {
      return { x: item.to.x, z: item.to.z, speed: 0, heading: item.heading, variant: item.variant };
    }
    const t = ms / item.travel;
    return {
      x: item.from.x + item.dx * t, z: item.from.z + item.dz * t,
      speed: item.speed, heading: item.heading, variant: null
    };
  }

  function atTime(track, elapsed) {
    if (track.entry && elapsed < track.entry.travel) return atLeg(track.entry, elapsed);
    let ms = elapsed % track.period;
    for (const item of track.legs) {
      if (ms < item.duration) return atLeg(item, ms);
      ms -= item.duration;
    }
  }

  // 最多用 55 秒走入新路线，之后与上一阶段无关（调度最小间隔 60 秒）。
  // 仅需保留一份上一阶段的参数，迟到、离线重连与始终在线的玩家看到相同过渡。
  function entryLeg(from, track) {
    for (let ms = 1000; ms <= 55000; ms += 2000) {
      const to = atTime(track, ms);
      const speed = Math.hypot(to.x - from.x, to.z - from.z) * 1000 / ms;
      if (speed <= 1.2 || (ms === 55000 && speed <= 3)) return leg(from, to, ms, 0, null);
    }
    // 全世界漫游等跨度极大的切换沿用整图重新铺开，不让宠物高速穿过地图。
    return null;
  }

  function buildPlan(pets, behavior) {
    const b = behavior || {};
    const phase = settings(b);
    const { type, since } = phase;
    const seed = [type, phase.key, since].join('|');
    const rows = pets.map(p => {
      const random = sequence(seed + '|' + p.id);
      return { id: p.id, home: { x: number(p.pos_x, 0), z: number(p.pos_z, 0) }, radius: 20, random, order: random() };
    });
    if (type === 'groups') {
      groupHomes(rows, phase);
    } else if (type === 'gather') {
      rows.sort(byId);
      const { center: g, radius: r, max } = phase;
      rows.forEach((row, i) => {
        row.core = i < max;
        row.radius = 3;
        // 给行走预留边距，核心不会走出圈，超额的不会走回圈内。
        const d = row.core ? Math.sqrt(row.random()) * (r - row.radius) : r + 13 + row.random() * 54;
        row.home = offset(g, row.random() * Math.PI * 2, d);
      });
    } else if (type === 'roam') {
      const { center: c, radius: r } = phase;
      for (const row of rows) {
        row.radius = Math.min(20, r * 0.25);
        row.home = offset(c, row.random() * Math.PI * 2, Math.sqrt(row.random()) * (r - row.radius));
      }
    }
    const previous = since && b.previous ? buildPlan(pets, { ...b.previous, previous: null }) : null;
    const tracks = new Map();
    for (const row of rows) {
      const track = route(row, type === 'free' || type === 'roam');
      if (previous) track.entry = entryLeg(sample(previous, row.id, since), track);
      tracks.set(row.id, track);
    }
    return { since, tracks };
  }

  function sample(plan, petId, nowMs) {
    const track = plan.tracks.get(petId);
    if (!track || !Number.isFinite(nowMs)) return null;
    return atTime(track, Math.max(0, nowMs - plan.since));
  }

  const api = { buildPlan, sample, planKey };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.PetMotion = api;
})();
