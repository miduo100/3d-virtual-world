'use strict';
const { around, angle, mix, axis } = require('./kit');

// A flower head is a fan of petals in its own tilted plane. Keeping the
// center slightly above the fan makes it readable from the preview camera.
function bloom(kit,p,r,tone,n,tilt,azimuth) {
  const { oval, color, range }=kit;
  const a=Math.sin(azimuth), b=Math.cos(azimuth), c=Math.cos(tilt), s=Math.sin(tilt);
  const normal=[s*a,c,s*b];
  const start=range(0,6.28);
  for(let i=0;i<n;i++) {
    const t=start+i*2*Math.PI/n, u=Math.cos(t), v=Math.sin(t);
    const dir=[b*u+a*c*v,-v*s,-a*u+b*c*v];
    const center=p.map((x,k)=>x+dir[k]*r*.53);
    const width=r*Math.min(.41,2.31/n);
    oval(tone,center,width,r*range(.53,.62),width*.59,axis(dir),6,3);
  }
  const disk=p.map((x,k)=>x+r*.13*normal[k]);
  oval(color[3],disk,r*.324,r*.23,r*.324,axis(normal));
}

function scatter(n,i,w,a,range) {
  const u=i===0?0:Math.sqrt(i/(n-1));
  return around([0,0,0],a+i*angle+range(-.09,.09),u*w*.407*range(.88,1.03));
}

function flowers(kit,o) {
  const {height:h,spread:w,variant,density}=o;
  const {range,color,level,pole,leaf,oval}=kit;
  const solo=variant==='single', bed=variant==='bed';
  const n=solo?1:4+2*density+3*level+(bed?2:0);
  const base=bed?h*.213:0;
  if(bed) {
    pole(0x995538,[0,0,0],[0,base*.8,0],w*.416,1.143,16);
    pole(0xce7846,[0,base*.78,0],[0,base,0],w*.5,1,16);
    pole(0x614436,[0,base,0],[0,base*1.012,0],w*.45,1,16);
  }
  const radius=solo?h*.237:Math.min(h*.213,w*.39/Math.sqrt(n));
  const offset=range(0,6.28);
  const petals=solo?6+level*3:5+level;
  for(let i=0;i<n;i++){
    const [x,,z]=scatter(n,i,w,offset,range);
    const r=radius*(i?range(.69,1.08):1);
    const direction=offset+i*angle;
    const lean=solo?h*.094:Math.min(.07*h,.04*w);
    const foot=[x,base,z];
    const tilt=range(.39,.98);
    const H=h-r*(Math.sin(tilt)+.049);
    const tip=around([x,base+(H-base)*(i?range(.58,.95):1),z],direction,lean);
    const neck=around(mix(foot,tip,.56),direction+1.9,lean*.4);
    const thickness=r*.065;
    pole(color[0],foot,neck,thickness,.91);
    pole(color[1],neck,tip,thickness*.94,.7);
    for(let j=0;j<2+level;j++){
      const y=.21+j*.119;
      const origin=mix(foot,neck,y/.56);
      const end=around(origin,direction+j*angle,r*range(.76,1.31),h*range(.09,.19));
      leaf(color[(i+j)%2],origin,end,r*.286);
    }
    const tone=i%3===2?0xffedd8:i%3===1?color[3]:color[2];
    bloom(kit,tip,r,tone,petals,tilt,solo?range(-.13,1.05):.48+range(-1.62,1.62));
    if(level && !solo) {
      for(const turn of [1,-1]){
        const end=around(foot,direction+angle*turn,r*1.34,h*.294);
        leaf(color[1],mix(foot,neck,.11),end,r*.278);
      }
    }
    if(solo && level) {
      const bud=around(neck,direction-1,r*1.64,h*.109);
      pole(color[1],neck,bud,thickness*.67,.55);
      oval(color[1],bud,r*.191,r*.22,r*.191);
      oval(color[2],around(bud,0,0,r*.205),r*.177,r*.28,r*.177);
    }
  }
}
module.exports={flowers,scatter,bloom};
