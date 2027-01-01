'use strict';

const { light } = require('./parts');

function shell(kit, model, level, p) {
  const { box, decorate } = kit;
  const { style, detail } = model.recipe;
  const { x, y, w, d, i, height, top } = level;
  const base = i === 0 ? 0.18 : 0;
  if (!i) box(p.stone, x, 0.09, 0, w + 0.24, 0.18, d + 0.24);
  const body = height - base - 0.18;
  box(p.wall, x, y + base + body / 2, 0, w, body, d);
  const ledge = model.tower && style === 'jiangnan' ? 0.78 : model.contemporary ? 0.55 : 0.34;
  const belt = style === 'modern' ? p.linen : style === 'future' ? p.roof : p.frame;
  box(belt, x, top - 0.09, 0, w + ledge, 0.18, d + ledge);
  if (style === 'future') {
    light(box(p.accent, x, top - 0.15, 0, w + ledge + 0.04, 0.04, d + ledge + 0.04));
  }
  if (detail === 'low') return;
  decorate(1, () => {
    for (const side of [-1, 1]) {
      for (const end of [-1, 1]) {
        box(p.frame, x + side * w / 2, y + base + body / 2, end * d / 2, 0.16, body, 0.16);
      }
    }
  });
  if (style === 'jiangnan') {
    decorate(2, () => {
      for (let j = 1; j < model.recipe.bays; j++) {
        const cx = x + w * (j / model.recipe.bays - 0.5);
        box(p.timber, cx, y + base + body / 2, d / 2, 0.13, body, 0.155);
      }
    });
  }
}

// 每面墙以自己的中心为横坐标原点。所有开口都占完整的一格，入口格跳过普通窗。
function openings(kit, model, level, p, side, sign) {
  const { box, decorate } = kit;
  const { recipe, door, contemporary, variant } = model;
  const { detail, style, purpose } = recipe;
  const { x, y, w, d, i, height } = level;
  const front = !side && sign === 1;
  const count = side ? level.sides : recipe.bays;
  const step = (side ? d : w) / count;
  const shop = front && !i && purpose === 'shop';
  const slim = style === 'european';
  const width = step * (shop ? 0.7 : contemporary ? 0.79 : slim ? 0.45 : 0.56);
  const sill = y + (!i ? (contemporary ? 0.46 : 0.7) : contemporary ? 0.42 : 0.64);
  const h = y + height - (i ? 0.69 : 1.28) - sill;
  const windows = [];
  function slab(color, u, cy, offset, a, b, t) {
    if (side) return box(color, x + sign * (w / 2 + offset), cy, u, t, b, a);
    return box(color, x + u, cy, sign * (d / 2 + offset), a, b, t);
  }
  for (let j = 0; j < count; j++) {
    if (front && !i && j === door) continue;
    const u = (j + 0.5 - count / 2) * step;
    const cy = sill + h / 2;
    windows.push(u);
    if (detail === 'low') {
      slab(p.glass, u, cy, 0.047, width, h, 0.1);
      continue;
    }
    slab(p.frame, u, cy, 0.045, width + 0.15, h + 0.16, 0.1);
    slab(p.glass, u, cy, 0.107, width, h, 0.04);
  }
  if (detail === 'low') return;
  const priority = front ? 3 : side ? 6 : 9;
  decorate(priority, () => {
    for (const u of windows) {
      if (style === 'future') {
        light(slab(p.accent, u, sill + 0.09, 0.14, width, 0.045, 0.04));
      } else {
        slab(p.frame, u + (contemporary ? width * 0.24 * model.mirror : 0), sill + h / 2, 0.14, 0.06, h, 0.04);
      }
    }
  });
  if (!contemporary || detail === 'high') {
    decorate(priority + 1, () => {
      for (const u of windows) {
        slab(p.frame, u, sill + h * 0.72, 0.15, width, 0.055, 0.055);
        if (!contemporary) slab(p.frame, u, sill - 0.084, 0.11, width + 0.26, 0.09, 0.25);
      }
    });
  }
  if (front && slim && !shop && (variant !== 1 || detail === 'high')) {
    decorate(5, () => {
      for (const u of windows) {
        for (const end of [-1, 1]) {
          slab(p.accent, u + end * (width / 2 + step * 0.108), sill + h / 2, 0.045, step * 0.12, h, 0.11);
        }
      }
    });
  }
}

function walls(kit, model, p) {
  for (const level of model.levels) {
    shell(kit, model, level, p);
    for (const sign of [1, -1]) {
      openings(kit, model, level, p, false, sign);
      openings(kit, model, level, p, true, sign);
    }
  }
}

module.exports = walls;
