'use strict';
const builder = require('../../geometryBuilder');
const { colors } = require('./palettes');

const angle = Math.PI * (3 - Math.sqrt(5));
const round = n => Math.round(n*100000)/100000;
const vec = (x,y,z) => ({x:round(x), y:round(y), z:round(z)});
const around = (p, a, r, dy=0) => [p[0]+Math.sin(a)*r, p[1]+dy, p[2]+Math.cos(a)*r];
const mix = (p,q,t) => p.map((v,i) => v+(q[i]-v)*t);

// Rotate a local Y axis onto the desired stem, branch or leaf. This is
// Three.js's XYZ Euler convention, also used by the software preview.
function axis([x,y,z]) {
  return vec(Math.atan2(z,y), 0, Math.atan2(-x, Math.hypot(y,z)));
}
function kit(options) {
  const random = builder.seededRandom(options.seed);
  const range = (lo, hi) => lo+(hi-lo)*random();
  const components = [];
  const level = { low:0, standard:1, high:2 }[options.detail];
  const color = colors(options);
  function append(primitive, c, p, scale, rotation) {
    const part = {...primitive, color:c, position:vec(...p), scale:vec(...scale)};
    if(rotation)part.rotation=rotation;
    components.push(part);
  }
  // All varying dimensions live on the transform, allowing the world batcher
  // to instance the same low-poly unit solids across a whole garden.
  function oval(c,p,rx,ry,rz,rotation,segments=6,rows=4) {
    append({type:'sphere',radius:1,widthSegments:segments,heightSegments:rows,radialSegments:segments}, c,p,[rx,ry,rz],rotation);
  }
  function pole(c,from,to,r,taper=.7,segments=6) {
    const v=to.map((s,i)=>s-from[i]);
    const center=mix(from,to,.5), rotation=axis(v);
    // Rest the lowest point of a tilted stem's polygonal cut on the ground.
    if(from[1]===0 && (v[0]||v[2])) {
      const a=Math.cos(rotation.x)*Math.sin(rotation.z), b=Math.sin(rotation.x);
      let drop=0;
      for(let j=0;j<segments;j++) {
        const t=j*2*Math.PI/segments;
        drop=Math.max(drop,b*Math.cos(t)-a*Math.sin(t));
      }
      center[1]+=drop*r;
    }
    append({type:'cylinder',radiusBottom:1,radiusTop:taper,height:1,radialSegments:segments},
      c,center,[r,Math.hypot(...v),r],rotation);
  }
  function leaf(c,p,q,r,depth=.49) {
    const v=q.map((s,i)=>s-p[i]);
    oval(c,mix(p,q,.5),r,Math.hypot(...v)*.55,r*depth,axis(v),5,3);
  }
  return {components,level,color,range,oval,pole,leaf,append};
}
module.exports={angle,vec,axis,around,mix,kit};
