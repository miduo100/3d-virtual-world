'use strict';

const { parts, light } = require('../../proceduralBuildings/parts');
const { colors } = require('../../proceduralBuildings/palettes');
const { seededRandom } = require('../../geometryBuilder');
const frame = require('./frame');
const canopy = require('./canopy');
const pergola = require('./pergola');

// The front beam always lies on +Z. Cylinders and boxes share the same corner
// angles, so posts, seats and ridge beams stay aligned as the diameter changes.
function generate(options) {
  const { style, variant, detail, spread, height, seed } = options;
  const kit = parts(detail);
  const p = colors(options);
  const random = seededRandom(seed);
  const n = variant === 'hexagon' ? 6 : 4;
  const step = Math.PI / n;
  const radius = n === 6 ? spread / 2 : spread / Math.SQRT2;
  const shade = variant === 'pergola';
  const roofRatio = { jiangnan:0.39, european:0.36, modern:0.20, future:0.26 }[style];
  const roofHeight = shade ? 0.34 : Math.min(height - 2.24, height * roofRatio * (0.91 + random() * 0.16));
  const plan = {
    n, step, radius, height, spread, style, shade, p,
    fine:detail === 'high', rich:detail !== 'low', random,
    postRadius:radius * (0.715 + random() * 0.07),
    postWidth:Math.min(0.163, 0.043 + spread * 0.016) * (0.91 + random() * 0.16),
    floor:Math.min(0.36, 0.065 * height),
    eave:height - roofHeight,
    tint(part) { if (style === 'future') light(part, 0.6); return part; },
    // Keep repeated struts on shared unit geometry for the world batcher.
    rod(color, from, to, r, segments = 6) {
      const [x, y, z] = to.map((v, i) => v - from[i]);
      const length = Math.hypot(x, y, z);
      const part = kit.cylinder(color, from[0] + x/2, from[1] + y/2, from[2] + z/2, 1, 1, 1, segments);
      part.scale = { x:r, y:length, z:r };
      part.rotation = { x:Math.atan2(z, y), z:-Math.asin(x / length) };
      return part;
    },
    tier(color, y, h, top, bottom = top) {
      const part = kit.cylinder(color, 0, y + h/2, 0, top, bottom, h, n);
      part.rotation = { y:step };
      return part;
    }
  };
  frame(kit, plan);
  if (shade) pergola(kit, plan);
  else canopy(kit, plan);
  return kit.finish();
}

module.exports = { generate };
