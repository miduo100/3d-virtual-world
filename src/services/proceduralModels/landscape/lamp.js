'use strict';

// Positions for each style are expressed as fractions of the lamp's height.
module.exports = function lamp(k, {height, heads, variant}) {
  const {colors:[ink,paint,trim,light], level, random, glow} = k;
  const box = (c,...v) => k.box(c,...v.map(x => x*height));
  const post = (c,x,y,r,h,ratio=1,n=8) => k.drum(c,x*height,y*height,0,r*height,h*height,ratio,n);
  const link = (c,x1,y1,z1,x2,y2,z2,w) => k.beam(c,
    [x1*height,y1*height,z1*height],[x2*height,y2*height,z2*height],w*height);
  const classic = variant === 'classic', future = variant === 'future';
  const sides = heads===1 ? [0] : heads===2 ? [-1,1] : [-1,0,1];
  const span = 0.204 + random()*0.084;
  const knee = 0.485 + random()*0.088;
  const base = 0.11 + random()*0.084;

  if (classic) {
    post(ink,0,0.021,0.077,0.042,0.9);
    post(paint,0,base/2+0.042,0.057,base,0.73);
    post(ink,0,0.47,0.032,0.86,0.56);
    post(trim,0,base+0.05,0.043,0.018,0.81);
    if (level) {
      post(trim,0,0.062,0.06,0.015);
      post(ink,0,base+0.072,0.035,0.027,0.83);
      post(trim,0,knee,0.033,0.025,0.92);
    }
    if (level===2) {
      for (const y of [0.078,base+0.025,knee-0.034,knee+0.034]) {
        post(trim,0,y,y<knee-0.05?0.052:0.028,0.008);
      }
    }
    // When there are two outer lanterns, cap the bare central post.
    if (heads===2) {
      post(trim,0,0.9,0.033,0.035,0.7);
      post(ink,0,0.946,0.023,0.058,0);
    }
    for (const side of sides) {
      const x = side*span;
      const top = side && heads===3 ? 0.862 : 1;
      const y = top - 0.286;
      if (side) {
        link(paint,0,y-0.033,0,x,y-0.033,0,0.033);
        post(ink,x,y-0.018,0.022,0.05);
        link(ink,0,knee-0.087,0,x*0.85,y-0.033,0,0.019);
        if (level) post(trim,x,y-0.057,0.019,0.036,0.6);
      }
      post(ink,x,y+0.019,0.035,0.038,1.86,6);
      post(trim,x,y+0.044,0.069,0.012,1,6);
      glow(post(light,x,y+0.117,0.058,0.134,1.24,6));
      for (let i=0;i<6;i++) {
        const a=i*Math.PI/3, dx=Math.sin(a), dz=Math.cos(a);
        link(ink,x+dx*0.058,y+0.044,dz*0.058,x+dx*0.072,y+0.19,dz*0.072,0.009);
      }
      post(ink,x,y+0.195,0.09,0.023,1.04,6);
      post(paint,x,y+0.233,0.093,0.054,0.25,6);
      post(trim,x,y+0.273,0.014,0.026,0.35);
      if (level) post(trim,x,y+0.211,0.09,0.009,1,6);
      if (level===2) {
        post(ink,x,y+0.16,0.071,0.008,1,6);
        post(ink,x,y+0.26,0.027,0.011,0.85,6);
      }
    }
    return;
  }

  const shaft = heads===2 ? knee+0.125 : future ? 0.75 : 0.904;
  box(ink,0,0.021,0,0.127,0.042,0.127);
  box(paint,0,0.042+base/2,0,0.085,base,0.085);
  box(ink,0,shaft/2,0,0.048,shaft,0.054);
  box(trim,0,0.055+base,0,0.074,0.026,0.08);
  if (level) {
    const h = knee-base-0.055;
    for(const s of [-1,1]) {
      const strip = box(trim,0,knee-h/2+0.03,0.028*s,0.016,h,0.004);
      if(future) glow(strip);
    }
  }
  if (level===2) {
    for (const s of [-1,1]) {
      box(paint,s*0.024,0.09+base,0,0.017,0.066,0.048);
      box(trim,0,0.07,0.043*s,0.043,0.02,0.005);
    }
  }
  for (const side of sides) {
    const x=side*span, top=side && heads===3 ? 0.862 : 1;
    const y=top-(future?0.25:0.053);
    if (side) {
      link(paint,0,knee,0,x,y,0,0.044);
      if(level) link(trim,0,knee,0.023,x,y,0.023,0.009);
    } else if(!future) link(paint,0,shaft-0.03,0,0,y,0,0.048);

    if(future){
      post(ink,x,y+0.02,0.048,0.049,1.28,6);
      glow(post(light,x,y+0.125,0.041,0.17,0.77,6));
      for(const s of [-1,1]){
        box(paint,x+0.045*s,y+0.125,0,0.017,0.18,0.06);
        if(level===2)glow(box(trim,x+0.045*s,y+0.125,0.032,0.009,0.135,0.005));
      }
      post(ink,x,y+0.226,0.064,0.048,0.65,6);
      if(level)glow(post(trim,x,y+0.045,0.061,0.012,1,6));
    }else{
      box(ink,x,y+0.03,0.081,0.117,0.046,0.236);
      glow(box(light,x,y+0.004,0.105,0.1,0.013,0.172));
      box(paint,x,y,0,0.068,0.043,0.062);
      if(level)box(trim,x,y+0.027,0.201,0.092,0.015,0.006);
      if(level===2)for(let j=0;j<5;j++)box(paint,x,y+0.052,0.021+j*0.032,0.089,0.002,0.012);
    }
  }
};
