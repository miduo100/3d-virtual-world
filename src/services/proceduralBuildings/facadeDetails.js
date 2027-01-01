'use strict';

const { light } = require('./parts');

// New studio designs only. Keep the corner lights, cornices and balcony rails
// in complete groups so the shared part budget never cuts through a railing.
module.exports = function facadeDetails(kit, model, p) {
  const { recipe, levels, mirror, door } = model;
  const { style, bays, detail } = recipe;
  const { box, decorate } = kit;
  const rich = detail !== 'low';
  const fine = detail === 'high';
  for (const {x, y, i, top, w, d} of levels) {
    if (style === 'future') {
      decorate(1, () => {
        for (const sign of [-1, 1]) {
          const h=top-y-0.43, cx=x+sign*w/2, cy=y+0.19+h/2;
          box(p.timber,cx,cy,d/2,0.21,h,0.24);
          light(box(p.accent,cx,cy,d/2+0.13,0.072,h*0.89,0.038));
          if (fine) light(box(p.accent,cx+sign*0.115,cy,d/2,0.04,h*0.89,0.071));
        }
      });
    } else if (style === 'jiangnan') {
      if (!i && recipe.purpose === 'shop' && levels.length > 1) continue;
      decorate(1, () => {
        for (const sign of [-1, 1]) {
          const cz=sign*(d/2+0.32);
          box(p.roof,x,top-0.1,cz,w+0.77,0.085,0.72,{x:sign*0.22});
          box(p.timber,x,top-0.21,cz+sign*0.349,w+0.8,0.098,0.086);
          if (rich) {
            for (const side of [-1, 1]) {
              const cx=x+side*(w/2+0.24);
              box(p.roof,cx,top-0.13,cz+sign*0.342,0.56,0.12,0.127,{z:side*0.44});
              if (fine) box(p.gold,cx+side*0.23,top+0.022,cz+sign*0.342,0.082,0.15,0.085);
            }
          }
        }
      });
    } else if (i && (i % 2 || fine)) {
      const step=w/bays, bay = mirror>0 ? (door+1)%bays : (door+bays-1)%bays;
      const cx = x+(bay+0.5-bays/2)*step;
      const modern = style==='modern';
      const size=modern?step*0.92:step*0.78;
      const reach=modern?0.89:0.67;
      const z=d/2;
      decorate(1, () => {
        box(p.frame,cx,y+0.08,z+reach/2,size+0.11,0.16,reach+0.02);
        box(p.timber,cx,y+0.87,z+reach,size+0.065,0.069,0.067);
        for(const sign of [-1,1]){
          box(p.timber,cx+sign*size/2,y+0.52,z+reach,0.056,0.75,0.064);
          box(p.timber,cx+sign*size/2,y+0.87,z+reach/2,0.06,0.068,reach);
        }
        if(modern) {
          box(p.glass,cx,y+0.42,z+reach,size,0.54,0.043);
        }else if(rich){
          const bars=fine?7:4;
          for(let j=1;j<=bars;j++) {
            box(p.timber,cx+size*(j/(bars+1)-0.5),y+0.5,z+reach,0.046,0.707,0.046);
          }
        }
      });
    } else if (!i) {
      decorate(2, () => {
        for(const sign of [-1,1]) {
          box(p.accent,x+sign*(w/2+0.22),y+2.59,0,0.49,0.092,d*0.93,{z:-sign*0.15});
          if(rich)box(p.frame,x+sign*(w/2+0.44),y+2.51,0,0.088,0.125,d*0.93);
        }
      });
    }
  }
};
