'use strict';

const { swatches } = require('./palettes');
const { seededRandom } = require('../../geometryBuilder');
const round = n => Math.round(n * 100000) / 100000;
const xyz = (x, y, z) => ({x: round(x), y: round(y), z: round(z)});

function kit(options) {
  const {kind, variant, palette, detail, seed} = options;
  const colors = swatches(kind,variant)[palette].map(s => parseInt(s.slice(1),16));
  const components = [];
  const random = seededRandom(seed);
  const level = {low:0,standard:1,high:2}[detail];

  function add(part, color, x, y, z, rotation) {
    part.color = color;
    part.position = xyz(x,y,z);
    if (rotation) part.rotation = rotation;
    components.push(part);
    return part;
  }
  function box(color, x,y,z, width,height,depth, rotation) {
    return add({type:'box', width:round(width),height:round(height),depth:round(depth)}, color,x,y,z, rotation);
  }
  // Unit geometry with a transform lets posts, caps and trim share draw batches.
  function drum(color, x,y,z, radius,height, top=1, n=8, rotation, depth=radius) {
    return add({type:'cylinder',radiusTop:top,radiusBottom:1,radialSegments:n,
      height:1,scale:xyz(radius,height,depth)}, color,x,y,z,rotation);
  }
  function beam(color, a,b, w,d=w) {
    const [x,y,z] = a.map((v,i) => b[i]-v);
    const h = Math.hypot(x,y,z);
    return box(color, a[0]+x/2,a[1]+y/2,a[2]+z/2, w,h,d,
      xyz(Math.atan2(z,y),0,-Math.atan2(x,Math.hypot(y,z))));
  }
  function glow(part, intensity=0.6) {
    part.emissive = part.color;
    part.emissiveIntensity = intensity;
    return part;
  }
  return { colors, components, random, level, box, drum, beam, glow };
}

module.exports = { kit, xyz };
