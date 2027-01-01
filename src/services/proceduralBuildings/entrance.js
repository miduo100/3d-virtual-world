'use strict';

const { light, gable } = require('./parts');

function shopfront(kit, model, p, doorX, step, w, z) {
  const { box, decorate } = kit;
  const { style, detail, bays } = model.recipe;
  const neon = style === 'future';
  const stripeCount = model.contemporary || detail === 'low' ? 1 : 2 * bays + 3;
  const stripeWidth = (w + 0.24) / stripeCount;
  const fall = model.contemporary ? 0 : 0.31;
  const angle = Math.atan2(fall, 1.1);
  for (let i = 0; i < stripeCount; i++) {
    const x = (i - (stripeCount - 1) / 2) * stripeWidth;
    const color = i % 2 ? p.linen : p.accent;
    box(color, x, 2.79 - fall / 2, z + 0.545, stripeWidth, 0.1, Math.hypot(1.1, fall), { x: angle });
    const hem = box(color, x, 2.73 - fall, z + 1.087, stripeWidth, 0.16, 0.088);
    if (neon) light(hem);
  }
  const sign = Math.min(2.15, step * 0.91);
  box(p.timber, doorX, 3.13, z + 0.1, sign, 0.53, 0.22);
  box(p.roof, doorX, 3.13, z + 0.235, sign - 0.1, 0.415, 0.065);
  for (const j of [-1, 0, 1]) {
    light(box(p.gold, doorX + j * 0.38, 3.13, z + 0.28, 0.164, 0.164, 0.05, { z: Math.PI / 4 }), 0.23);
  }
  if (style !== 'jiangnan' || detail === 'low') return;
  decorate(1, () => {
    for (const sign of [-1, 1]) {
      const x = sign * (w / 2 - 0.13);
      const dz = z + 0.84;
      kit.cylinder(p.timber, x, 2.37, dz, 0.027, 0.027, 0.33, 6);
      light(kit.cylinder(p.accent, x, 2.04, dz, 0.155, 0.155, 0.39, 10), 0.32);
      kit.cylinder(p.gold, x, 1.82, dz, 0.116, 0.116, 0.06, 8);
      if (detail === 'high') kit.cylinder(p.accent, x, 1.71, dz, 0.024, 0.048, 0.17, 6);
    }
  });
}

function planter(kit, model, p, x, y, z, width) {
  const { box } = kit;
  box(p.timber, x, y + 0.105, z + 0.21, width, 0.21, 0.43);
  box(p.linen, x, y + 0.22, z + 0.21, width + 0.06, 0.065, 0.47);
  const count = model.recipe.detail === 'high' ? 5 : 3;
  const leaf = [0x53835c, 0x86a85e, 0x618f51];
  for (let j = 0; j < count; j++) {
    const cx = x + (j - (count - 1) / 2) * width * 0.87 / count;
    const h = 0.12 + ((model.variant + j) % 3) * 0.034;
    box(leaf[j % 3], cx, y + 0.245 + h / 2, z + 0.24, width * 0.89 / count, h, 0.26);
    if (!(j % 2)) box(j === 2 ? p.gold : p.accent, cx, y + 0.26 + h, z + 0.31, 0.105, 0.085, 0.105);
  }
}

module.exports = function entrance(kit, model, p) {
  const { box, decorate } = kit;
  const { recipe, door, levels } = model;
  const { detail, purpose, style, bays } = recipe;
  const { w, d } = levels[0];
  const step = w / bays;
  const x = (door + 0.5 - bays / 2) * step;
  const z = d / 2;
  const width = purpose === 'house' ? 1.04 : 1.33;
  box(p.stone, x, 0.045, z + 0.45, width + 0.63, 0.09, 0.67);
  box(p.linen, x, 0.135, z + 0.34, width + 0.43, 0.09, 0.45);
  box(p.frame, x, 1.29, z + 0.064, width + 0.19, 2.22, 0.14);
  box(p.glass, x, 1.27, z + 0.153, width, 2.12, 0.06);
  box(p.timber, x, 0.396, z + 0.197, width, 0.39, 0.05);
  box(p.frame, x, 1.46, z + 0.196, 0.065, 1.74, 0.055);
  for (const sign of [-1, 1]) box(p.gold, x + sign * 0.11, 1.17, z + 0.211, 0.052, 0.295, 0.079);
  if (purpose === 'shop') {
    shopfront(kit, model, p, x, step, w, z);
  } else {
    const span = Math.min(step - 0.12, width + 0.76);
    box(p.frame, x, 2.57, z + 0.44, span, 0.16, 0.96);
    if (!model.contemporary) gable(kit, p.roof, x, 2.65, z + 0.45, 0.98, span + 0.1, 0.5, true);
    else light(box(p.accent, x, 2.58, z + 0.92, span, 0.063, 0.069));
    if (model.tower) {
      for (const sign of [-1, 1]) {
        kit.cylinder(p.frame, x + sign * (span / 2 - 0.1), 1.25, z + 0.78, 0.094, 0.11, 2.5, 8);
      }
    }
  }
  if (detail === 'low' || model.tower || style === 'future') return;
  for (const level of levels.slice(0, 2)) {
    const j = level.i ? door : (door + 1 + model.variant % (bays - 1)) % bays;
    const cx = level.x + (j + 0.5 - bays / 2) * level.w / bays;
    const base = level.y + (model.contemporary ? 0.18 : 0.22);
    decorate(2, () => planter(kit, model, p, cx, base, level.d / 2, level.w / bays * 0.68));
  }
};
