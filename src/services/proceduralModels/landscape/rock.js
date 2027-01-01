'use strict';

const { xyz } = require('./parts');

// Tilt the cut faces, preserving the requested bottom and peak of each fragment.
// An even-sided ring always has opposite vertices at the same absolute X.
module.exports = function rock(k, {variant,height:H,spread:W,density}) {
  const {level,random,colors:[shadow,stone,lit,moss]} = k;
  const single=variant==='boulder', peaks=variant==='rockery';
  const range=(a,b)=>a+(b-a)*random();
  const side=random()<0.5?-1:1;
  const coarse=random()<0.5 ? 6 : 8;
  function cut(col,x,z,r,rz,y0,y1,ratio,angle,slope,n=coarse){
    const height=H*(y1-y0);
    const radius=r*W;
    const tilt=Math.sign(slope)*Math.min(Math.abs(slope),0.18*height/radius,0.24*radius/height);
    const lip=Math.abs(Math.sin(tilt))*radius*(n===6 ? Math.sqrt(3)/2 : 1);
    const axis=height-lip*(1+ratio);
    k.drum(col,x*W,H*y0+lip+axis/2,z*W,radius,axis/Math.cos(tilt),ratio,n,
      {y:angle,z:tilt},rz*W);
  }
  function facet(col,x,z,r,rz,y0,y1,angle,slope,n=coarse){
    const h=(y1-y0)*H;
    const radius=r*W;
    const tilt=Math.sign(slope)*Math.min(Math.abs(slope),0.15*h/radius,0.36*radius/h);
    // Short latitude strips give a broken ridge instead of a flat circular cap.
    // The vertical extrema stay at the poles with this bound on tilt.
    k.components.push({type:'sphere',color:col,radius:1,widthSegments:n,radialSegments:n,heightSegments:4,
      position:xyz(x*W,(y0+y1)*H/2,z*W),rotation:xyz(0,angle,tilt),
      scale:xyz(radius,h/2/Math.cos(tilt),rz*W)});
  }
  function chunk(x,z,r,h,front){
    const theta=range(-0.86,0.86);
    const radius=r*range(0.83,1.06), dz=radius*range(0.64,0.96);
    const lean=(random()<0.5?-1:1)*range(0.11,0.27);
    const color=front && !single?lit:stone;
    const middle=range(0.44,0.59);
    cut(shadow,x,z,radius*0.85,dz*0.83,0,h*middle,range(0.71,0.91),theta,0);
    facet(color,x+r*0.05,z,radius*1.03,dz*1.06,0.035*h,h,theta+0.26,lean);
    if(level){
      facet(color,x-side*r*0.44,z+r*0.41,r*0.59,dz*0.59,0,h*0.69,theta+0.48,-lean);
      cut(front?stone:lit,x+side*r*0.21,z-r*0.095,r*0.68,dz*0.67,h*0.32,h*0.935,0.74,theta-0.8,lean*0.9);
    }
    if(level===2){
      facet(stone,x+r*0.48,z+dz*0.44,r*0.51,dz*0.59,0,h*0.63,theta+0.67,-lean,6);
      facet(moss,x-side*r*0.46,z+r*0.46,r*0.42,dz*0.49,h*0.49,h*0.683,theta+0.48,-lean,6);
    }
  }

  if(single) {
    chunk(0,0,0.46,1,false);
    facet(stone,-side*0.178,0.068,0.328,0.287,0,0.86,0.32,side*0.35);
    facet(stone,side*0.26,0.078,0.249,0.252,0,0.69,-0.59,-side*0.29);
    return;
  }

  chunk(peaks?-side*0.086:0,-0.073,peaks?0.2:0.287,1,false);
  if(peaks)chunk(side*0.195,-0.052,0.166,range(0.68,0.84),false);
  const count=(peaks?1:3)+density*2;
  for(let i=0;i<count;i++){
    const a=i*2.39996+range(-0.19,0.19);
    const r=range(0.097,0.2);
    const x=side*Math.cos(a)*(0.5-r);
    const z=Math.sin(a)*(0.376-r);
    const h=range(0.34,0.63)*(r/0.19)*(z>0?0.75:1);
    chunk(x,z,r,h,z>0);
  }
  if(level)for(let i=0;i<density*2;i++){
    const r=range(0.028,0.072);
    facet(i%2?stone:lit,range(-0.39,0.39),range(0.24,0.36),r,r*0.8,0,r*1.8,range(-2,2),0.21,6);
  }
};
