'use strict';
const { angle, around, vec } = require('./kit');

function trimmed(kit,o) {
  const { color, oval, range, append, level }=kit;
  const { height:h, spread:w, density }=o;
  const d=Math.min(w*.5,Math.min(1.4,h*.87));
  // A dense clipped hedge with a straight core and staggered tufts. Individual
  // pieces meet at x=+/-w/2, so adjacent hedges can form a longer run.
  append({type:'box',width:1,height:1,depth:1},color[0],[0,h*.416,0],[w,h*.832,d*.83]);
  const count=Math.max(3,Math.ceil(w/d*1.37)+density);
  for(let i=0;i<count;i++) {
    const x=(i+.5)*w/count-w*.5, r=w/count;
    const top=i===0?h:h*range(.92,1);
    oval(color[i%2+1],[x,top-h*.18,0],r*.73,h*.18,d*.51);
    for(const side of [-1,1]) {
      const y=range(.39,.53)*h;
      oval(color[(i+(side===1?1:0))%2],[x,y,side*d*.383],r*.67,h*.387,d*.178);
      for(let j=0;j<level;j++) {
        const tip=[x+r*range(-.25,.25),h*(j?.3:.67),side*d*.49];
        oval(color[(i+j)%3],tip,r*.4,h*.16,d*.138);
        if(i%3===0)oval(color[3],around(tip,0,d*.115*side),r*.092,h*.035,d*.034);
      }
    }
  }
}

function roundBush(kit,o) {
  const { color, oval, range, level }=kit;
  const { height:h, spread:w, density }=o;
  const n=7+2*density+level*3;
  oval(color[0],[0,h*.44,0],w*.426,h*.44,w*.395,undefined,10,6);
  const offset=range(0,6.28);
  // Distribute lobes over an ellipsoid, slightly denser at its base.
  for(let i=0;i<n;i++) {
    const a=offset+angle*i, y=-.57+i/n*1.56;
    const radius=Math.sqrt(1-y*y);
    const center=around([0,h*(.467+y*.33),0],a,radius*w*.345);
    const u=range(.132,.184);
    oval(color[y<0?i%2:1+i%2],center,w*u,h*u*1.25,w*u);
    for(let j=0;j<level;j++) {
      const tip=around(center,a+range(-.38,.38),w*u*.81,h*u*(j?-.2:.62));
      oval(color[i%4===0?3:2],tip,w*.037,h*.045,w*.037);
    }
  }
  oval(color[2],[0,h*.815,0],w*.17,h*.185,w*.17);
}

function wild(kit,o) {
  const { height:h, spread:w, density }=o;
  const { color, pole, leaf, oval, range, level }=kit;
  const offset=range(0,6.28);
  const n=4+2*density+level;
  for(let i=0;i<n;i++) {
    const a=offset+i*angle;
    const u=Math.sqrt(i/n);
    const r=w*(.11+.008*density);
    const y=i?h*(.84-.4*u+range(-.09,.07)):h*.784;
    const foot=around([0,0,0],a,u*w*.195);
    const stem=around([0,y,0],a,u*w*.392);
    pole(0x715538,foot,stem,Math.min(w,h)*.026,.45,5);
    oval(color[i%3],stem,r,h*.216,r*.95,vec(0,a,0));
    for(let j=0;j<2+level;j++) {
      const p=around(stem,a+angle*j,r*.78,h*(j%2?-.067:.03));
      oval(color[(i+j)%3],p,r*.7,h*.155,r*.7);
      if (level) {
        const tip=around(p,a+angle*j,r*.76,h*.079);
        leaf(color[2],p,tip,Math.min(r*.28,h*.081));
        if(j%2===0)oval(color[3],tip,r*.139,h*.026,r*.139,undefined,5,3);
      }
    }
  }
}
module.exports=function shrub(kit,o) {
  const build={round:roundBush,hedge:trimmed,wild}[o.variant];
  build(kit,o);
};
