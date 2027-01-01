'use strict';

module.exports = function bench(k, {height:h,length:L,variant}) {
  const {colors:[frame,body,trim,accent], level, random} = k;
  const stone = variant==='stone', metal = variant==='metal';
  const seat = h*(0.464 + random()*0.046);
  const depth = h*(0.506 + random()*0.084);
  const spacing = L*(0.363 + random()*0.056);
  const backZ = -depth*0.44, lean = stone ? 0 : 0.09 + random()*0.105;
  const z = y => backZ - (y-seat)*lean;
  const thickness = h*(stone?0.123:0.057);
  const under = seat-thickness;
  const supports = L>2.6 ? [-spacing,0,spacing] : [-spacing,spacing];
  const width = Math.min(h*0.074,L*0.052);
  const rivet = (x,y,z) => k.drum(accent,x,y,z,h*0.012,h*0.016,1,6,{x:Math.PI/2});

  for(const x of supports){
    if(stone){
      k.box(frame,x,h*0.04,0,width*3.4,h*0.08,depth*0.9);
      k.box(body,x,under/2,0,width*2.6,under,depth*0.73);
      k.box(trim,x,under-h*0.028,0,width*3.2,h*0.056,depth*0.88);
      if (level) k.box(accent,x,h*0.18,depth*0.36,width*1.33,h*0.11,h*0.034);
      if (level===2) k.box(trim,x,h*0.18,depth*0.39,width*0.74,h*0.066,h*0.014);
    }else{
      // A splayed timber trestle or a sled frame with two diagonal struts.
      const base=metal ? 0.29 : 0.415;
      for(const s of [-1,1]){
        const foot=depth*s*base;
        k.beam(frame,[x,h*0.031,foot],[x,under-h*0.015,depth*s*(metal?0.415:0.302)],width,h*0.061);
        if(!metal) k.box(frame,x,h*0.025,foot,width*1.15,h*0.05,h*0.09);
        if(level===2)k.box(accent,x,under-h*0.049,depth*s*(metal?0.416:0.31),width*1.09,h*0.019,h*0.075);
      }
      if(metal) k.box(frame,x,h*0.026,0,width,h*0.052,depth*0.74);
      k.box(frame,x,under-h*0.029,0,width,h*0.058,depth*0.96);
    }
    k.beam(frame,[x,under,backZ],[x,h*0.975,z(h)],width,0.052*h);
  }
  if(!stone && level)k.box(frame,0,under-h*0.05,0,spacing*2,h*0.062,h*0.053);

  const seatSlats=stone?1:metal?8:5;
  for(let i=0;i<seatSlats;i++){
    const finish=stone?body:i%2?trim:body;
    const plank = stone ? thickness-0.034*h : thickness;
    k.box(finish,0,under+plank/2,depth*((i+0.5)/seatSlats-0.5),
      L,plank,depth/seatSlats*(stone?1:metal?0.77:0.932));
  }
  if(stone) k.box(trim,0,seat-h*0.017,0,L,h*0.034,depth+0.016*h);
  const start=seat+h*(stone?0.035:0.105);
  const boards=stone?1:metal?6:3;
  const step=(h-(stone?0.038*h:0)-start)/boards;
  for(let i=0;i<boards;i++){
    const y=start+(i+0.5)*step;
    const d=(stone?0.11:0.054)*h;
    const front=z(y)+d+0.014*h;
    k.box(i%2?trim:body,0,y,front-d/2,L,step*(stone?1:metal?0.73:0.90),d,{x:-Math.atan(lean)});
    if(!stone && level===2 && (!metal||i%2))for(const x of supports)rivet(x,y,front);
  }
  k.box(stone?trim:frame,0,h*0.981,z(h)+0.038*h,L,0.038*h,stone?0.203*h:0.115*h);
  if(stone && level){
    k.box(accent,0,h*0.759,backZ+h*0.122,L*0.748,h*0.239,0.013*h);
    k.box(body,0,h*0.759,backZ+h*0.131,L*0.714,h*0.196,0.012*h);
    if(level===2)for (const side of [-1,0,1]){
      k.box(trim,side*L*0.14,h*0.757,backZ+h*0.141,h*0.092,h*0.092,h*0.018,{z:Math.PI/4});
    }
  }
  if(level || metal){
    for(const x of [-spacing,spacing]){
      k.box(stone?body:frame,x,seat+0.106*h,depth*0.332,width,0.212*h,0.079*h);
      k.box(stone?trim:metal?body:frame,x,seat+0.227*h,-depth*0.019,width*1.37,h*0.051,depth*0.917);
      if(level===2)k.box(accent,x,seat+0.227*h,depth*0.439,width*0.84,h*0.023,h*0.016);
    }
  }
};
