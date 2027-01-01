'use strict';

const { HARD_LIMITS } = require('../../worldai/builder/buildingSpec');

function round(n) {
  return Math.round(n * 10000) / 10000;
}

// 必需结构先放，细节按整组补齐，预算不足时不会留下半边窗棂或悬空花朵。
function parts(detail) {
  const limit = { low: 200, standard: 340, high: HARD_LIMITS.maxComponents }[detail];
  const components = [];
  const decorations = [];

  function box(color, x, y, z, width, height, depth, rotation) {
    const part = {
      type: 'box', color, position: { x: round(x), y: round(y), z: round(z) },
      width: round(width), height: round(height), depth: round(depth)
    };
    if (rotation) part.rotation = rotation;
    components.push(part);
    return part;
  }

  function cylinder(color, x, y, z, radiusTop, radiusBottom, height, radialSegments = 10) {
    const part = {
      type: 'cylinder', color, position: { x: round(x), y: round(y), z: round(z) },
      radiusTop, radiusBottom, height: round(height), radialSegments
    };
    components.push(part);
    return part;
  }

  function decorate(priority, build) {
    decorations.push({ priority, build });
  }

  function finish() {
    for (const { build } of decorations.sort((a, b) => a.priority - b.priority)) {
      if (components.length >= limit) break;
      const start = components.length;
      build();
      if (components.length > limit) components.length = start;
    }
    return components;
  }
  return { box, cylinder, decorate, finish };
}

function light(part, intensity = 0.46) {
  part.emissive = part.color;
  part.emissiveIntensity = intensity;
}

// 将三棱柱的轴沿屋脊放置。底角 z=-1/2，顶角 z=1，截面宽度为 sqrt(3)。
function gable(kit, color, x, y, z, ridge, span, rise, alongZ = false) {
  const part = kit.cylinder(color, x, y + rise / 3, z, 1, 1, ridge, 3);
  part.scale = { x: round(span / Math.sqrt(3)), y: 1, z: round(rise * 2 / 3) };
  part.rotation = { x: -Math.PI / 2, z: alongZ ? 0 : -Math.PI / 2 };
}

module.exports = { parts, light, gable };
