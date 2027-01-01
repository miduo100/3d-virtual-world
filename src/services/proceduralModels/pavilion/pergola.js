'use strict';

module.exports = function pergola(kit, m) {
  const { p, eave, postRadius, height, spread, fine, rich, style, random, tint } = m;
  const { box } = kit;
  const modern = style==='modern', future=style==='future';
  const frame = modern || future ? p.roof : p.timber;
  const top = modern ? p.linen : future ? p.timber : style==='european' ? p.frame : p.roof;
  const edge = postRadius/Math.SQRT2;
  const count = Math.round(spread / (0.42+random()*0.19)) + 1;
  const width = spread/count;
  for (const sign of [-1,1]) {
    box(frame,0,eave+0.074,sign*edge,spread,0.148,0.18);
  }
  for (let i=0;i<count;i++) {
    const x=(i-(count-1)/2)*width;
    box(top,x,eave+0.22,0,width*0.32,0.15,spread);
    if (rich) {
      for(const side of [-1,1]) {
        tint(box(p.accent,x,eave+0.22,side*(spread/2-0.034),width*0.345,0.155,0.074));
      }
    }
  }
  const struts = rich ? Math.max(4,Math.round(spread/0.95)) : 2;
  for (let i=0;i<struts;i++) {
    const z=(i/(struts-1)-0.5)*spread*0.85;
    const rail=box(future?p.accent:frame,0,height-0.023,z,spread,0.046,0.096);
    tint(rail);
  }

  if (!rich) return;
  const side = random() < 0.5 ? 1 : -1;
  const posts = fine ? [side,-side] : [side];
  for (const s of posts) {
    const steps = Math.min(8, Math.ceil(spread*0.82));
    const first = (spread-width)/2;
    const len = Math.min(first*0.92, 1.95);
    box(frame,s*(first-len/2),eave+0.14,spread/2-0.16,len,0.038,0.04);
    for (let i=0;i<steps;i++) {
      const x=s*(first-len*i/(steps-1));
      const z=spread/2-0.16;
      const drop=(0.28+0.54*random())*(1-i/(steps*2));
      m.rod(future?p.timber:0x46744a,[x,eave+0.14,z],[x,eave-drop,z],0.021);
      if(future) {
        tint(box(p.accent,x,eave-drop+0.11,z,0.07,0.25,0.07));
      } else {
        for (let j=0;j<3;j++) {
          const flip=(i+j)%2 ? 1 : -1;
          box(j===2?p.accent:flip>0?0x61884a:0x38704c,x+0.056*flip,eave-drop*j/2,z,
            j===2?0.11:0.2,0.12,0.16,{z:flip*0.45});
        }
      }
    }
  }
};
