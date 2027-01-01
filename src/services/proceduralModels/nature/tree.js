'use strict';
const { angle, around, mix, vec } = require('./kit');
const bark = 0x6e4333;
const twig = 0x895642;

// Start with a flat cut at ground level, then let the axis bend towards the
// first fork. Intersecting joint beads close gaps where tapered lengths meet.
function trunk(kit, o) {
  const { pole, oval, level, range } = kit;
  const { height:h, spread:w, variant, thickness } = o;
  const pine = variant === 'pine';
  const r = Math.min(h*.04,w*.071)*(.49+.17*thickness)*(pine?.8:1);
  const drift = Math.min(h,w)*(pine?.024:.095);
  const a = range(0,6.28);
  const base = [0,0,0], foot = [0,h*.098,0];
  pole(bark,base,foot,r*1.58,.7,8);
  const fork = around(foot,a,drift*range(.55,.96),h*(variant==='cherry'?.168:.218));
  const middle = around(fork,a+range(1.5,3.35),drift*.8,h*.205);
  const upper = [middle[0]*.51,h*.697,middle[2]*.51];
  const path = [foot,fork,middle,upper];
  for(let i=0;i<3;i++) {
    const radius=r*(1-i*.21);
    pole(bark,path[i],path[i+1],radius,.79,8);
    oval(bark,path[i],radius,radius*.9,radius);
  }
  if(level) for(let i=0;i<level+3;i++) {
    const tip = around(base,a+angle*i,r*range(1.65,2.35),r*.28);
    pole(twig,foot,tip,r*.54,.38);
  }
  return {fork,middle,upper,r};
}

function cloud(kit,o,center,r,ry,shade,top) {
  const {range,color,level,oval}=kit;
  const a=range(0,6.28);
  const winter=o.season==='winter';
  oval(color[shade],center,r,ry,r*.95,vec(0,a,0),8,5);
  if (!level) return;
  // Offset lobes along the sides and top, with lighter leaves on exposed tips.
  const n=level===2?8:5;
  for(let i=0;i<n;i++) {
    const t=a+i*angle;
    const s=range(.38,.65);
    const p=around(center,t,r*range(.61,.87),ry*range(-.42,.35));
    const tone=winter?3:Math.min(3,shade+(p[1]>center[1]?1:0)+(i%4===0?1:0));
    oval(color[tone],p,r*s,ry*s*(winter?.47:1),r*s*.92,vec(0,t,0));
    if (level===2 || (o.variant==='cherry' && i%2===0)) {
      const b=around(p,t,r*s*.79,ry*s*(winter?.14:.38));
      oval(color[3],b,r*s*.37,ry*s*.33,r*s*.37,undefined,5,3);
    }
  }
  if(!top)oval(color[winter?3:Math.min(3,shade+1)],around(center,a,r*.25,ry*.63),r*.6,ry*.48,r*.6);
}

function deciduous(kit,o,wood) {
  const { height:h, spread:w,density,variant }=o;
  const { fork,middle,upper,r }=wood;
  const { range, level, color, pole, oval }=kit;
  const winter=o.season==='winter', maple=variant==='maple', cherry=variant==='cherry';
  const a=range(0,6.28);
  const count=3+density;
  for(let i=0;i<count;i++) {
    const lower=i%2===0;
    const start=mix(fork,middle,range(.05,.5));
    const dir=a+(i+range(-.16,.16))*2*Math.PI/count;
    const elbow=around(start, dir+range(-.38,.38),w*range(.095,.185), h*range(.069,.115));
    const destY=h*((cherry?.51:maple?.49:.56)+range(-.045,.065)+(lower?0:.077));
    const dest=around([0,destY,0],dir,w*range(.245,.311));
    pole(bark,start,elbow,r*.61,.7);
    oval(bark,elbow,r*.435,r*.435,r*.435);
    pole(twig,elbow,dest,r*.43,.34);
    const high=around([0,h*range(.715,.795),0],dir+.46,w*range(.136,.213)*(maple?.67:cherry?1.33:1));
    pole(twig,i%3===1?middle:elbow,high,r*.36,.34);
    const branchRad=w*(.148+.011*density);
    if(winter) {
      for (const p of [dest,high]) {
        for(let j=0;j<2+level;j++) {
          const q=around(p,dir+angle*j,w*range(.046,.131),h*range(.054,.127));
          pole(twig,p,q,r*.18,.24,5);
          if (j%2===0) oval(color[3],q,w*.041,h*.014,w*.042);
        }
        oval(color[2],p,w*.053,h*.018,w*.054);
      }
    } else {
      cloud(kit,o,dest,branchRad*.88,h*(maple?.153:cherry?.097:.131),lower?0:1);
      cloud(kit,o,high,branchRad*range(.84,1.12)*(maple?.81:1),h*(cherry?.128:.147),1);
    }
  }
  const capH = h*(winter?.033:maple?.202:.143);
  const peak=[upper[0]*.66,h-capH,upper[2]*.66];
  pole(twig, upper,peak,r*.4,.37);
  cloud(kit,o,peak,w*(winter?.061:maple?.162:.197),capH,winter?3:2,true);
}

function conifer(kit,o,wood) {
  const {height:h,spread:w,density}=o;
  const {range,level,color,pole}=kit;
  const layers=3+density;
  const snow=o.season==='winter';
  const start=range(.16,.23);
  for(let i=0;i<layers;i++) {
    const t=i/layers, base=h*(start+(.8-start)*t);
    const r=w*.5*(1-.72*t);
    const tip=i===layers-1?h:Math.min(.947*h,base+h*(.29-.052*t));
    const x=wood.fork[0]*(1-t), z=wood.fork[2]*(1-t);
    const p=[x,base,z],q=[x,tip,z];
    pole(color[i%2===0?0:1],p,q,r*.85,0,10);
    if(snow||level) pole(color[snow?3:i%2+1],mix(p,q,snow?.24:.49),q,r*(snow?.66:.48),0,10);
    const n=4+level*3;
    for(let j=0;j<n;j++) {
      const a=angle*i+Math.PI*2*j/n+range(-.16,.16);
      const center=around(p,a,r*range(.73,.89),range(-.097,.069)*(tip-base));
      const top=around(mix(p,q,.59),a,r*.082);
      const radius=Math.min(r*.223,h*.109);
      pole(color[(i+j)%3],center,top,radius,0,6);
      if(snow && level) pole(color[3],mix(center,top,.24),top,radius*.81,0,6);
    }
  }
}

module.exports=function tree(kit,o) {
  const wood=trunk(kit,o);
  if(o.variant==='pine') conifer(kit,o,wood);
  else deciduous(kit,o,wood);
};
