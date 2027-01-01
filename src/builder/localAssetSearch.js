'use strict';

const path = require('path');
const fs = require('fs').promises;
const { query } = require('../database/db');
const { computeBoundsByRoutePath } = require('../services/modelBounds');
const publicRoot = path.resolve(__dirname, '../../public');

// 同一组互译。长词优先，避免把「石灯」拆成「石」与「灯」命中无关建筑。
const aliases = [
  '中式|中国|chinese', '日式|日本|japanese', '古代|古风|ancient|traditional', '中世纪|medieval', '未来|科幻|sci fi|futuristic',
  '庭院|园林|花园|garden|courtyard', '公园|park', '亭子|凉亭|六角亭|亭|pavilion|gazebo', '佛塔|宝塔|八角塔|pagoda',
  '庙宇|佛寺|寺庙|庙|temple', '大殿|殿堂|主殿|hall', '城堡|castle', '宫殿|皇宫|palace', '寺门|山门|大门|门楼|gate',
  '房子|房屋|住宅|民居|house|cottage', '小屋|木屋|hut|cabin|cottage', '茶室|茶屋|茶馆|teahouse|tea house',
  '桥|桥梁|石桥|木桥|bridge', '九曲桥|曲桥|zigzag bridge|bridge', '牌坊|拱门|archway', '鸟居|torii',
  '路灯|街灯|lamp post|street lamp|streetlight|lamp', '石灯|石灯笼|stone lantern', '灯笼|花灯|lantern',
  '围墙|院墙|城墙|墙|wall', '道路|街道|公路|road|street', '石板路|小路|石径|步道|path stone|path|paving',
  '竹子|竹林|bamboo', '樱花|樱花树|樱树|cherry|sakura', '松树|松柏|pine', '红枫|枫树|maple', '橡树|橡木|oak',
  '树|树木|大树|tree', '森林|树林|forest', '灌木|树丛|bush|shrub', '草地|草丛|grass', '花坛|花圃|花丛|flower bed|flower',
  '石头|岩石|山石|rock|boulder', '太湖石|假山|scholar rock', '锦鲤池|池塘|水池|池子|pond', '喷泉|fountain',
  '篝火|营火|campfire', '帐篷|tent', '营地|camp', '椅子|座椅|chair|bench', '长椅|长凳|木凳|bench',
  '桌子|桌|table', '箱子|宝箱|chest|crate', '船|小船|boat|ship', '滑梯|slide', '门|door|gate', '塔|tower|pagoda',
].map(row => row.split('|'));
const words = aliases.flatMap(row => row).sort((a, b) => b.length - a.length);
const normalize = value => String(value || '').toLowerCase().replace(/[-_]+/g, ' ').trim();

function keywords(q) {
  const raw = normalize(String(q || '').slice(0, 80));
  const groups = [];
  for (const word of raw.split(/[\s,，、]+/).filter(Boolean)) {
    for (let i = 0; i < word.length && groups.length < 12;) {
      const k = words.find(w => word.startsWith(w, i) && (/[\u4e00-\u9fff]/.test(w) || w === word));
      if (!k) {
        if (i === 0) groups.push([word]);
        if (/^[a-z0-9]+$/i.test(word)) break;
        i++;
      } else {
        groups.push([...new Set(aliases.filter(g => g.includes(k)).flat())]);
        i += k.length;
      }
    }
  }
  return { raw, groups };
}

function rank(row, terms) {
  const title = normalize([row.display_name, row.file_name, path.basename(row.path)].join(' '));
  const tags = normalize([...(row.tags || []), row.category, JSON.stringify(row.auto_tags || {})].join(' '));
  const description = normalize(row.description);
  let score = terms.raw && title.includes(terms.raw) ? 90 : 0;
  for (const group of terms.groups) {
    if (group.some(k => title.includes(k))) score += 30;
    else if (group.some(k => tags.includes(k))) score += 20;
    else if (group.some(k => description.includes(k))) score += 10;
  }
  return score;
}

async function available(file) {
  if (typeof file !== 'string' || !/^\/models\/[^\\:?#%]+\.glb$/i.test(file) ||
      file.split('/').some(seg => seg === '.' || seg === '..')) return false;
  try {
    const stat = await fs.stat(path.join(publicRoot, file));
    return stat.isFile() && stat.size > 0;
  } catch (_) { return false; }
}

async function describe(row, score) {
  if (!await available(row.path)) return null;
  const b = await computeBoundsByRoutePath(row.path);
  const size = b ? b.max.map((max, i) => Math.round((max - b.min[i]) * 1000) / 1000) : null;
  return {
    id: String(row.id), name: row.display_name || row.file_name, model_path: row.path,
    category: row.category, tags: row.tags || [], description: row.description || null,
    size: size && { x: size[0], y: size[1], z: size[2] },
    unit_radius: b && b.radius > 0 ? b.radius : Number(row.unit_radius) || null,
    minY: b ? b.min[1] : null, score,
  };
}

const availableLibrary = '(m.pack_id IS NULL OR (l.status = \'active\' AND l.deleted_at IS NULL))';
async function search({ q, cls, limit = 20 } = {}) {
  const terms = keywords(q);
  const patterns = [...new Set([terms.raw, ...terms.groups.flat()].filter(Boolean))]
    .map(s => '%' + s.replace(/[\\%_]/g, '\\$&') + '%');
  const n = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
  const result = await query(
    `SELECT m.id, m.path, m.file_name, m.display_name, m.description, m.category, m.tags, m.auto_tags, b.unit_radius
       FROM uploaded_models m
       LEFT JOIN part_libraries l ON l.id = m.pack_id
       LEFT JOIN model_bounds b ON b.path = m.path
      WHERE ${availableLibrary} AND m.path ILIKE '%.glb'
        AND ($1::text IS NULL OR m.category = $1)
        AND (cardinality($2::text[]) = 0 OR
             translate(lower(concat_ws(' ',m.display_name,m.file_name,m.path,m.description,m.category,
                array_to_string(m.tags,' '),m.auto_tags::text)), '-_', '  ') LIKE ANY($2::text[]))
      ORDER BY m.id DESC`, [cls ? String(cls).slice(0, 50) : null, patterns]);
  const ranked = result.rows.map(row => ({ row, score: rank(row, terms) }))
    .filter(hit => !terms.raw || hit.score > 0).sort((a, b) => b.score - a.score);
  const items = [];
  const seen = new Set();
  // 只为最终候选解析 GLB 头，限制并发，避免一次读取整库。
  for (let i = 0; i < ranked.length && items.length < n;) {
    const batch = [];
    while (i < ranked.length && batch.length < Math.min(4, n - items.length)) {
      const { row, score } = ranked[i++];
      if (seen.has(row.path)) continue;
      seen.add(row.path);
      batch.push(describe(row, score));
    }
    items.push(...(await Promise.all(batch)).filter(Boolean));
  }
  return items;
}

async function findById(id) {
  const result = await query(
    `SELECT m.id, m.path FROM uploaded_models m LEFT JOIN part_libraries l ON l.id = m.pack_id
      WHERE m.id = $1 AND ${availableLibrary} LIMIT 1`, [id]);
  const hit = result.rows[0];
  return hit && await available(hit.path) ? hit : null;
}

module.exports = { search, findById, available, keywords, rank };
