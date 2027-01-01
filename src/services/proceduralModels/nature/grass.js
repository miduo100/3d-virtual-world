'use strict';
const { angle, around, mix, vec } = require('./kit');
const { scatter, bloom } = require('./flowers');

module.exports=function grass(kit,o) {
  const {height:h,spread:w,variant,density}=o;
  const { range,level,pole,oval,color,append }=kit;
  const wild=variant==='wild', meadow=variant==='meadow';
  const clumps=8+6*density+level*5;
  const offset=range(0,6.28),wind=range(-.19,.19);
  const blades=(wild?3:4)+level;
  const width=Math.min(h*.147,w*.187/Math.sqrt(clumps));
  // Triangular tapered blades share a single mesh. Fan them about each foot
  // and bias individual angles in the direction of the prevailing wind.
  for(let i=0;i<clumps;i++) {
    const root=scatter(clumps,i,w,offset,range);
    const height=h*range(.48,.863)*(meadow?.76:1);
    for(let j=0;j<blades;j++) {
      const a=offset+i*angle+j*Math.PI*2/blades;
      const slope=range(-.89,-.11)+wind;
      const r=width*range(.64,1.3);
      const len=i+j===0 && !meadow?h/Math.cos(slope):height*range(.58,1.12);
      const v=-len*.5*Math.sin(slope);
      const p=around(root,a+Math.PI/2,v,len*.5*Math.cos(slope)+Math.abs(Math.sin(slope))*r*.22);
      append({type:'cone',height:1,radiusBottom:1,radiusTop:0,radialSegments:4},
        color[(i+j)%3],p,[r*.22,len,r],vec(0,a,slope));
    }
    if (wild && i%2===0) {
      const tip=around(root,offset+angle*i,h*.16,h*range(.66,.85));
      pole(color[1],root,tip,h*.013,.8,4);
      const head=around(tip,offset+angle*i,h*.038,h*.14);
      pole(color[3],tip,head,h*.038,.58,5);
      if(level===2)oval(color[2],mix(tip,head,.24),h*.043,h*.066,h*.043,undefined,5,3);
    }
    if(meadow && i%4===0) {
      const tip=around(root,offset+angle*i,h*.11,h*(i?range(.67,.91):.92));
      const r=Math.min(h*.127,w*.069);
      pole(color[0],root,tip,r*.079,.67,4);
      // The meadow swatch reserves its last color for the dominant flower.
      const tone=i%12===4?0xfff2b3:i%12===8?0xffede0:color[3];
      bloom({...kit,color:[...color.slice(0,3),0xe9941d]},tip,r,tone,5,range(.37,.92),range(-1.3,1.74));
    }
  }
};
