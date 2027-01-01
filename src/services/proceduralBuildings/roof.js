'use strict';

const { gable, light } = require('./parts');

// 三棱柱填实山墙，坡面板和顺坡瓦垄使用同一坡度，换进深后仍贴合屋脊。
function pitched(kit, model, p, level) {
  const { box, cylinder, decorate } = kit;
  const { style, detail } = model.recipe;
  const east = style === 'jiangnan';
  const cross = model.variant === 2 || (style === 'european' && model.variant !== 1);
  const { x, w, d, top } = level;
  const span = (cross ? w : d) + 0.86;
  const ridge = (cross ? d : w) + 0.86;
  const rise = Math.min(east ? 2.35 : 3.65, span * model.pitch / 2);
  const length = Math.hypot(span / 2, rise);
  const pitch = Math.atan2(rise, span / 2);
  const base = top + 0.14;
  const peak = base + rise;

  function beam(color, u, y, v, a, h, b, angle = 0) {
    if (cross) return box(color, x + v, y, u, b, h, a, angle ? { z: -angle } : null);
    return box(color, x + u, y, v, a, h, b, angle ? { x: angle } : null);
  }
  box(p.frame, x, top + 0.07, 0, w + 0.8, 0.14, d + 0.8);
  gable(kit, p.wall, x, base, 0, ridge - 0.44, span, rise, cross);
  for (const sign of [-1, 1]) {
    beam(p.roof, 0, base + rise / 2 + 0.065, sign * span / 4, ridge, 0.16, length + 0.08, sign * pitch);
    beam(p.roof, 0, base, sign * span / 2, ridge + 0.1, 0.22, 0.16);
    beam(p.frame, sign * (ridge / 2 - 0.2), base + rise / 2, 0, 0.08, rise, 0.15);
    if (east) {
      beam(p.roof, sign * (ridge / 2 + 0.04), peak + 0.19, 0, 0.18, 0.27, 0.28);
      beam(p.gold, sign * (ridge / 2 + 0.04), peak + 0.34, 0, 0.19, 0.065, 0.29);
    }
  }
  beam(p.roof, 0, peak + 0.082, 0, ridge + 0.18, 0.21, 0.28);
  if (detail !== 'low') {
    const rows = detail === 'high' ? 4 : 2;
    decorate(2, () => {
      for (const sign of [-1, 1]) {
        for (let j = 1; j <= rows; j++) {
          const t = j / (rows + 1);
          beam(p.roof, 0, peak - rise * t + 0.158, sign * span * t / 2, ridge, 0.07, 0.105, sign * pitch);
        }
      }
    });
  }
  if (!east) {
    const cx = x - model.mirror * w * 0.24;
    box(p.accent, cx, base + rise * 0.6, 0, 0.55, rise * 1.2, 0.6);
    box(p.frame, cx, base + rise * 1.2 + 0.08, 0, 0.69, 0.16, 0.74);
  }
  if (model.tower || (east && model.variant === 1)) {
    cylinder(p.roof, x, peak + 0.35, 0, 0.23, 0.36, 0.42, 8);
    cylinder(p.gold, x, peak + 1.14, 0, 0.025, 0.19, 1.2, 8);
  }
}

function terrace(kit, model, p, level) {
  const { box, cylinder, decorate } = kit;
  const { x, top, w, d } = level;
  const neon = model.recipe.style === 'future';
  const height = 0.76 + model.variant * 0.28 + (model.tower ? 0.7 : 0);
  const center = x + model.mirror * (model.tower ? 0 : w * 0.21);
  const width = model.tower ? w * 0.7 : w * 0.38;
  const z = -d * 0.12;
  for (const end of [-1, 1]) {
    box(p.roof, x, top + 0.15, end * (d / 2 - 0.08), w, 0.3, 0.16);
    box(p.roof, x + end * (w / 2 - 0.08), top + 0.15, 0, 0.16, 0.3, d - 0.32);
  }
  box(p.timber, center, top + height / 2, z, width, height, d * 0.5);
  box(p.glass, center, top + height * 0.6, z + d * 0.25, width * 0.84, height * 0.5, 0.08);
  const cap = box(neon ? p.accent : p.linen, center, top + height + 0.07, z, width + 0.28, 0.14, d * 0.5 + 0.24);
  if (neon) light(cap);
  if (neon || model.tower) {
    const y = top + height + 0.14;
    const mast = 1.6 + model.variant * 0.52;
    cylinder(p.roof, center, y + 0.24, z, 0.38, 0.56, 0.48, 8);
    cylinder(p.timber, center, y + mast / 2 + 0.48, z, 0.06, 0.17, mast, 8);
    light(cylinder(p.accent, center, y + mast + 0.6, z, 0.085, 0.085, 0.25, 8));
  }
  if (model.tower || model.recipe.detail === 'low') return;
  decorate(2, () => {
    const cx = x - model.mirror * w * 0.23;
    const h = neon ? 0.55 : 0.33;
    box(p.roof, cx, top + h / 2, z, w * 0.33, h, d * 0.45);
    const ribs = model.recipe.detail === 'high' ? 7 : 4;
    for (let i = 0; i < ribs; i++) {
      const offset = (i / (ribs - 1) - 0.5) * d * 0.36;
      const bar = box(neon ? p.accent : p.timber, cx, top + h + 0.05, z + offset, w * 0.3, 0.1, 0.13);
      if (neon) light(bar);
    }
  });
}

module.exports = function roof(kit, model, p) {
  const level = model.levels[model.levels.length - 1];
  if (model.contemporary) terrace(kit, model, p, level);
  else pitched(kit, model, p, level);
};
