'use strict';

const geometryBuilder = require('../geometryBuilder');
const { palettes } = require('./palettes');

const catalog = {
  styles: [
    { id: 'jiangnan', name: '江南' }, { id: 'european', name: '欧式' },
    { id: 'modern', name: '现代' }, { id: 'future', name: '未来' }
  ],
  purposes: [
    { id: 'shop', name: '商铺' }, { id: 'house', name: '住宅' }, { id: 'tower', name: '塔楼' }
  ],
  palettes
};

function number(v, min, max, fallback, precision = 1) {
  if (typeof v !== 'number' && !(typeof v === 'string' && v.trim())) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)) * precision) / precision;
}

function normalize(input) {
  const opt = input && typeof input === 'object' ? input : {};
  return {
    style: catalog.styles.some(s => s.id === opt.style) ? opt.style : 'jiangnan',
    purpose: catalog.purposes.some(p => p.id === opt.purpose) ? opt.purpose : 'shop',
    floors: number(opt.floors, 1, 6, 2),
    bays: number(opt.bays, 2, 5, 3),
    depth: number(opt.depth, 4, 12, 6, 100),
    detail: ['low', 'standard', 'high'].includes(opt.detail) ? opt.detail : 'standard',
    palette: number(opt.palette, 0, 3, 0),
    seed: number(opt.seed, 1, 2147483647, 101)
  };
}

// 一次性确定开间、轮廓、退台及屋顶，后面的门窗和装饰从同一组楼层边界取尺寸。
function plan(recipe) {
  const { style, purpose, bays, depth, floors, seed } = recipe;
  const random = geometryBuilder.seededRandom(seed);
  const tower = purpose === 'tower';
  const contemporary = style === 'modern' || style === 'future';
  const variant = Math.floor(random() * 3);
  const width = bays * ((tower ? 2.05 : 2.32) + Math.floor(random() * 6) * 0.08);
  const door = tower ? Math.floor((bays - 1) / 2) : Math.floor(random() * bays);
  const mirror = random() < 0.5 ? -1 : 1;
  const pitch = (style === 'european' ? 0.55 : 0.35) + random() * 0.19;
  const levels = [];
  let y = 0;
  for (let i = 0; i < floors; i++) {
    const height = i === 0 ? 3.6 : tower ? 3.28 : 2.86;
    const terrace = i > 0 && contemporary && (variant === 1 || (variant === 2 && i === floors - 1));
    const inset = tower ? i * (0.022 + variant * 0.009) : terrace ? 0.12 : 0;
    const w = width * (1 - inset);
    const d = depth * (1 - inset);
    const x = terrace && !tower ? mirror * (width - w) * 0.42 : 0;
    levels.push({ i, y, height, w, d, x, top: y + height, sides: Math.max(2, Math.min(4, Math.round(d / 2.5))) });
    y += height;
  }
  return { recipe, variant, door, mirror, pitch, tower, contemporary, levels };
}

module.exports = { catalog, normalize, plan };
