'use strict';

const { light } = require('../../proceduralBuildings/parts');

// Piecewise roof profiles from drip edge to cap. Each entry is [height, radius]
// in roof-local fractions. Both the covering and the corner ribs use this path.
const profiles = {
  jiangnan:[[0,1], [0.11,0.70], [0.31,0.46], [0.65,0.22], [0.78,0.13]],
  european:[[0,1], [0.12,0.93], [0.46,0.69], [0.67,0.41], [0.78,0.17]],
  modern:  [[0,1], [0.27,1], [0.31,0.74], [0.70,0.58], [0.78,0.51]],
  future:  [[0,1], [0.20,0.87], [0.43,0.79], [0.44,0.55], [0.78,0.20]]
};

module.exports = function canopy(kit, m) {
  const { style, tier, n, step, height, eave, radius, postRadius:R, p, rich, fine, random, rod, tint } = m;
  const chinese = style === 'jiangnan';
  const traditional = chinese || style === 'european';
  const rise = height - eave;
  const trim = traditional ? p.gold : p.accent;
  const outline = profiles[style];
  const colors = traditional ? [p.roof,p.roof,p.roof,p.roof]
    : style==='modern' ? [p.timber,p.linen,p.glass,p.linen] : [p.roof,p.accent,p.timber,p.roof];
  tier(p.frame, eave-0.06, 0.06, radius);
  for (let k = 1; k < outline.length; k++) {
    const [h0,r0] = outline[k-1], [h1,r1] = outline[k];
    const shade = tier(colors[k-1], eave+h0*rise, (h1-h0)*rise, radius*r1, radius*r0);
    if (k===2) tint(shade);
  }
  const cap = outline.at(-1)[1] * radius;
  tint(tier(trim, eave+0.78*rise, 0.06*rise, cap*1.13));
  tier(p.roof, eave+0.84*rise, 0.16*rise, traditional ? 0 : cap*0.83, cap*0.98);
  if (traditional) kit.cylinder(p.gold, 0, height-rise*0.08, 0, 0.018, 0.072, rise*0.16, 8);

  const crest = (0.10 + random()*0.11)*rise;
  const rib = Math.min(0.062, radius*0.017);
  for (let i=0; i<n; i++) {
    const a = (2*i+1)*step, sx=Math.sin(a), sz=Math.cos(a);
    const point = (y,r) => [r*sx,y,r*sz];
    if (chinese) {
      const tip = point(eave+crest, radius*1.055);
      rod(p.roof, point(eave+0.03, radius*0.88),tip,rib*1.8,5);
      if (rich) rod(p.gold,tip,point(eave+crest+rib*1.7,radius*1.055),rib*1.1);
    }
    if (!rich) continue;
    if (traditional || style==='future') {
      for (let j=1; j<outline.length; j++) {
        const from = ([h,r]) => point(eave+rise*h,radius*r);
        tint(rod(style==='european'?p.frame:style==='future'?trim:p.roof,
          from(outline[j-1]),from(outline[j]),rib,6));
      }
    }
    if (fine) {
      const end = (i+1)*step*2;
      const outer = radius*Math.cos(step);
      const span = 2*radius*Math.sin(step);
      const count = 2*Math.floor(span/0.82)+1;
      for(let j=0;j<count;j++){
        const u = (j-(count-1)/2)*span/count;
        kit.box(p.frame,u*Math.cos(end)+(outer-0.1)*Math.sin(end),eave-0.076,
          (outer-0.1)*Math.cos(end)-u*Math.sin(end),0.082,0.09,0.25,{y:end});
      }
    }
    if (chinese || style==='future') {
      const r = R + (radius-R)*0.68;
      const x = sx*r,z = sz*r;
      const length = Math.min(0.46,0.11*eave);
      kit.cylinder(p.frame,x,eave-0.13,z,0.017,0.017,0.2,6);
      light(kit.cylinder(p.accent,x,eave-0.23-length/2,z,0.132,0.132,length,8),0.42);
      kit.cylinder(trim,x,eave-0.25-length,z,0.09,0.09,0.04,6);
    }
  }
};
