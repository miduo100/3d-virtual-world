/* 创世 · 人物原型。轮廓、配色、关节运动全部在本文件定义。米制，Y 向上、正面 +Z。 */
(function (host) {
  'use strict';
  const { sin, cos, PI, abs } = Math, tau=PI*2, sides=[-1,1];
  const ink=0x211d33, gold=0xf6af3c, light=0xffdf83, hide=0x683834, sole=0x35283a, pearl=0xfff3d0;
  const profiles={
    guide: {skin:0xffbc89, dark:0xda7254, hair:0x57233a, hair2:0x8b3736, coat:0xf59b27, trim:0x108f91, shade:0x1c5163, h:1.34, w:.322, big:1},
    sage:  {skin:0xeaaa74, dark:0xc96c53, hair:0xdbd8ce, hair2:0xfff3d7, coat:0x177681, trim:0x60d4a7, shade:0x183453, h:1.38, w:.32, big:1.05},
    smith: {skin:0xc86a43, dark:0x963e30, hair:0x7d2b22, hair2:0xc54a23, coat:0x415069, trim:0xe49534, shade:0x25243a, h:1.205, w:.345, big:1.21},
    guard: {skin:0xfbb383, dark:0xc66558, hair:0x22223a, hair2:0x474171, coat:0x889ebe, trim:0xe53244, shade:0x273353, h:1.345, w:.306, big:1.01}
  };
  host.GenesisPerson=function(T,id) {
    const guide=id==='guide',sage=id==='sage',smith=id==='smith',guard=id==='guard';
    const {skin,dark,hair,hair2,coat,trim,shade,h,w,big}=profiles[id];
    const base=smith ? 0.89:1, width=big, V=T.Vector3, xyz=p=>new V(...p);
    const mats=new Map(), meshMat=new T.MeshStandardMaterial({vertexColors:true,roughness:.82});
    function group(parent,label,x=0,y=0,z=0) {
      const g=new T.Group();g.position.set(x,y,z);g.name=id+'_'+label;parent?.add(g);return g;
    }
    const root=group(null,'Root');
    function mesh(p,geo,c,x=0,y=0,z=0) {
      if(!mats.has(c)) mats.set(c,new T.Color(c));
      const a=new T.Mesh(geo,meshMat);a.position.set(x,y,z);a.userData.pigment=c;p.add(a);return a;
    }
    function oval(p,c,x,y,z,a,b,d,n=14) {
      const g=new T.SphereGeometry(1,n,Math.max(6,Math.round(n*.65)));
      g.scale(a,b,d);return mesh(p,g,c,x,y,z);
    }
    // 水平环放样，可用超椭圆截面做圆角靴、护甲、方下巴。
    function loft(p,c,rows,n=16,k=1) {
      const v=[],ix=[],pow=x=>Math.sign(x)*Math.pow(abs(x),k);
      rows.forEach(([y,a,b,x=0,z=0],j)=>{
        for(let i=0;i<n;i++){
          const t=tau*i/n;v.push(x+a*pow(sin(t)),y,z+b*pow(cos(t)));
          const u=(j-1)*n+i,d=(j-1)*n+(i+1)%n;
          if(j)ix.push(u,d,u+n,d,d+n,u+n);
        }
      });
      const last=(rows.length-1)*n;
      for(let i=2;i<n;i++)ix.push(0,i,i-1,last,last+i-1,last+i);
      const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(v,3));g.setIndex(ix);
      return mesh(p,g,c);
    }
    // 沿空间中心线拉出变粗细的发束、领口、眉毛和皮带。
    function tube(p,c,points,radii,n=9,steps=0) {
      const pts=points.map(xyz),curve=new T.CatmullRomCurve3(pts);
      const count=steps||Math.max(1,(pts.length-1)*3);
      const vs=[],indices=[];let right;
      for(let i=0;i<=count;i++){
        const t=i/count,q=t*(pts.length-1),j=Math.min(pts.length-2,Math.floor(q));
        const a=curve.getPoint(t),along=curve.getTangent(t);
        const r=Array.isArray(radii)?radii[j]+(radii[j+1]-radii[j])*(q-j):radii;
        if(!right)right=abs(along.z)<.93?new V(0,0,1):new V(1,0,0);
        const up=new V().crossVectors(along,right).normalize();right.crossVectors(up,along).normalize();
        for(let m=0;m<n;m++) {
          const pt=a.clone().addScaledVector(right,cos(tau*m/n)*r).addScaledVector(up,sin(tau*m/n)*r);
          vs.push(pt.x,pt.y,pt.z);
          if(i){const u=(i-1)*n+m,b=(i-1)*n+(m+1)%n;indices.push(u,b,u+n,b,b+n,u+n)}
        }
      }
      const last=count*n;
      for(let i=2;i<n;i++)indices.push(0,i,i-1,last,last+i-1,last+i);
      const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(vs,3));g.setIndex(indices);
      return mesh(p,g,c);
    }
    function ring(p,c,x,y,z,r,d,n=24) { return mesh(p,new T.TorusGeometry(r,d,7,n),c,x,y,z) }
    function gem(p,c,x,y,z,r) { const a=mesh(p,new T.OctahedronGeometry(r),c,x,y,z);a.scale.set(.83,1.24,.52);return a }
    function band(p,c,y,a,b,len,x=0,z=0,k=1) {
      return loft(p,c,[[y-len/2,a,b,x,z],[y+len/2,a,b,x,z]],16,k);
    }
    function button(p,x,y,z,r=.025,c=gold) {oval(p,c,x,y,z,r,r,.014,9)}
    function star(p,x,y,z,r,c=gold) {
      gem(p,c,x,y,z,r);const m=gem(p,c,x,y,z,r*.78);m.rotation.z=PI/2;
      oval(p,light,x,y,z+r*.4,.22*r,.22*r,.18*r,8);
    }
    const body=group(root,'Chest',0,.68*base,0);
    const head=group(body,'Head',0,h-.68*base,.01);
    const eye=group(head,'Lids',0,-.042,.002);
    const mouth=group(head,'Mouth',0,-.158,smith||sage ? 0.307:.281);
    const collar=(h-.68*base)-.295;
    const chest=collar-.05;
    // 靴底贴地。人物的重心和头部可独立转动。
    for(const s of sides) {
      const leg=group(root,'Leg'+s,.136*s*big,0,0);leg.rotation.y=s*.13;
      const b=smith?1.15:1;
      loft(leg,shade,[[.175,.088*b,.085],[.359,.101*b,.103],[.54,.118*b,.12],[.68*base,.117*b,.123]],12);
      loft(leg,smith?0x4d2832:guide?0x774034:0x28314b,[[.04,.114*b,.153,0,.043],[.106,.113*b,.15,0,.04],[.166,.098*b,.11,0,.012],[.263,.11*b,.11]],12,.67);
      band(leg,sole,.032,.12*b,.162,.063,0,.044,.7);
      band(leg,guard?coat:hide,.259,.118*b,.119,.065,0,0,.75);
      band(leg,sage?trim:gold,.286,.12*b,.12,.018,0,0,.75);
      if(!sage) {band(leg,smith?hide:0x996142,.173,.108*b,.118,.033,0,.007,.82);button(leg,0,.176,.128,.023)}
      if(guard) {gem(leg,0xc4e3ec,0,.29,.12,.067);button(leg,0,.29,.16,.015)}
    }
    const cloak=group(body,'Cape',0,chest,0);
    if(guard||guide||sage){
      let len=sage ? 0.85:guard ? 0.71:.48;
      loft(cloak,guard?0x9b1c42:shade,[[-len,.345,.061,0,-.238],[-len+.11,.33,.072,0,-.216],[-.14,.262,.116,0,-.12],[.057,.188,.11,0,-.082]],18,.72);
      loft(cloak,guard?0xea384b:trim,[[-len+.03,.35,.066,0,-.24],[-len+.058,.345,.069,0,-.234]],18,.72);
    }
    // 主体
    loft(body,coat,[[-.108,.257*width,.18],[-.05,.245*width,.176],[.127,.207*width,.158],[chest-.05,.266*width,.18],[chest+.02,.241*width,.152],[collar+.05,.133,.11]],16,.85);
    band(body,skin,collar+.043,.118,.114,.165);
    if(guide||sage) {
      const a=guide?-.26:-.523;
      loft(body,shade,[[a,.33,.251],[a+.044,.329,.245],[.037,.219,.17]],20);
      loft(body,guide?trim:coat,[[a+.048,.335,.251],[a+.093,.32,.24],[-.02,.257,.205],[.05,.221,.182]],20);
      loft(body,guide?light:gold,[[a+.064,.331,.254],[a+.081,.329,.25]],20);
      for(const s of sides){
        if(guide) {
          oval(body,coat,.122*s,.17,.118,.117,.203,.069).rotation.z=s*.18;
          for(let j=0;j<2;j++)button(body,.05*s,.13+.075*j,.181,.015,pearl);
        } else {
          tube(body,shade,[[s*.174,.344,.105],[s*.082,.224,.17],[-s*.107,.052,.17]],.044);
          tube(body,trim,[[s*.126,.331,.125],[s*.048,.221,.208],[-s*.135,.041,.159]],.013);
        }
      }
    }
    band(body,sole,.03,.249*width,.194,.094,0,0,.8);
    band(body,smith?hide:sage?0x288678:hide,.036,.252*width,.198,.064,0,0,.8);
    if(guide) {
      tube(body,hide,[[.228,.342,.082],[.106,.237,.19],[-.067,.097,.21],[-.212,-.029,.15]],.026);
      const bag=group(body,'Satchel',-.173,-.066,.205);bag.rotation.z=.14;bag.rotation.y=-.32;
      loft(bag,0x833e2b,[[-.11,.107,.046],[-.085,.132,.059],[.078,.123,.061],[.101,.107,.055]],12,.35);
      loft(bag,0xc56934,[[-.03,.092,.068],[-.008,.129,.072],[.093,.13,.069]],12,.43);button(bag,0,-.01,.075,.025);
      tube(body,trim,[[-.19,collar,.055],[0,collar-.086,.177],[.18,collar,.06]],.061);
      tube(body,trim,[[.08,.286,.2],[.128,.175,.22],[.165,.128,.191]],[.052,.052,.001]);
      star(body,.045,.285,.24,.044);
    } else if(sage) {
      const y=-.447;
      for(const s of sides)tube(body,trim,[[s*.045,.014,.205],[s*.102,-.234,.211],[s*.155,y,.22]],[.014,.025,.029]);
      band(body,gold,.075,.243,.195,.021);
      oval(body,gold,0,.027,.207,.076,.067,.022);gem(body,0x4de1a9,0,.028,.226,.052);
    } else if(smith) {
      loft(body,0x803727,[[-.159,.315,.234],[-.118,.322,.23],[.006,.276,.2],[.215,.231,.174],[.304,.17,.144]],14,.76);
      for(const s of sides) {
        tube(body,0xac5932,[[s*.195,collar+.031,.106],[s*.171,.18,.15],[s*.148,.105,.173]],.038);
        button(body,s*.148,.108,.207,.023);
      }
      band(body,sole,-.007,.316,.23,.084,0,0,.78);
      loft(body,gold,[[-.067,.077,.015,0,.237],[.048,.077,.015,0,.237]],12,.25);
      loft(body,0x543137,[[-.043,.055,.014,0,.248],[.024,.055,.014,0,.248]],12,.25);
      for(let j=0;j<3;j++)button(body,.113+j*.049,-.012,.23-j*.021,.012);
    } else {
      loft(body,shade,[[-.205,.305,.227],[-.056,.262,.197],[.013,.226,.181]],12,.77);
      for(const s of sides) {
        const skirt=oval(body,coat,s*.171,-.113,.107,.128,.125,.092,10);skirt.rotation.z=.21*s;
        button(body,s*.177,-.116,.2,.02);
      }
      loft(body,0xc7e1f0,[[.051,.14,.192],[.125,.235,.21],[.236,.253,.2],[.289,.206,.153]],12);
      star(body,0,.171,.22,.059);star(body,0,.025,.212,.035);
      tube(body,trim,[[-.23,.33,.04],[0,.311,.133],[.22,.328,.04]],.084);
      tube(body,0xff5b4c,[[-.21,.334,.085],[-.03,.27,.196],[.204,.33,.097]],.044);
      tube(body,trim,[[-.16,.321,-.16],[-.37,.255,-.19],[-.528,.322,-.247]],[.08,.063,.005]);
    }
    // 脸部、耳朵、虹膜、眼皮、唇线
    loft(head,skin,[[-.251,.086,.122,0,.053],[-.222,.191,.197,0,.043],[-.151,w*.916,.262,0,.021],[-.072,w,.285],[.063,w,.285],[.175,w*.9,.243],[.24,.184,.174],[.263,.119,.101]],24,.86);
    for(const s of sides) {
      oval(head,skin,s*w,-.078,.01,.068,.084,.053);
      oval(head,dark,s*(w+.016),-.077,.046,.028,.047,.016,10);
      if(guide||guard){ring(head,gold,s*(w+.016),-.154,.033,.037,.01,12);gem(head,guide?trim:gold,s*(w+.013),-.203,.04,.024)}
      const ex=.126*s,ez=.273,eh=smith ? 0.045:sage ? 0.042:.065;
      const socket=group(eye,'Eye'+s,ex,0,ez);socket.rotation.y=.25*s;
      oval(socket,ink,0,0,0,.042,eh,.022);
      oval(socket,guard?0x537eb5:0x8f4937,0,-eh*.37,.015,.025,eh*.42,.008,10);
      oval(socket,0xffffff,-.012,.022,.021,.0125,.014,.007,10);
      if(guide||guard)tube(socket,ink,[[.001*s,eh*.85,.004],[.035*s,eh*.65,.004],[.062*s,eh*.97,0]],[.012,.013,.001],6);
      if(!smith)oval(head,sage?0xd87951:0xf48570,.203*s,-.117,.243,.048,.021,.012,12).rotation.y=s*.53;
      const brow=smith ? 0.034:sage ? 0.032:.012;
      tube(head,smith?hair:hair2,[[s*.072,smith ? 0.027:guide ? 0.072:.055,.287],[s*.132,smith ? 0.043:.081,.265],[s*.21,smith ? 0.068:.049,.214]],[brow*.75,brow,brow*.28],8);
    }
    oval(head,smith?0xe2824b:skin,0,smith?-.104:-.097,smith ? 0.293:.281,smith ? 0.076:.029,smith ? 0.051:.023,smith ? 0.056:.022);
    oval(mouth,0x702433,0,0,.003,.036,.012,.011,12);
    oval(mouth,0xfb7767,0,-.006,.011,.02,.005,.004,10);
    tube(mouth,0x702433,[[-.047,.014,.004],[0,-.005,.006],[.047,.014,.004]],[.004,.007,.004],7);
    // 头发与标志性头饰
    oval(head,hair,0,.053,-.067,w+.031,.255,.269,20);
    let ornament;
    if(guide||guard) {
      for(const s of sides){
        tube(head,hair,[[s*.161,.155,.066],[s*.249,.084,.116],[s*.304,-.057,.083],[s*.303,-.209,.111],[s*.263,-.229,.146]],[.088,.077,.063,.039,.002]);
        tube(head,hair2,[[s*.247,.113,.163],[s*.284,.036,.144],[s*.297,-.081,.138]],[.025,.02,.001]);
        const side=oval(head,hair,s*.226,-.111,-.127,.147,.205,.17);
        side.rotation.z=s*.21;
      }
      const locks=[[-.178,-.234,.062],[-.112,-.191,.094],[-.005,-.100,.105],[.089,-.022,.053],[.126,.224,.087]];
      for(const [i,[x,a,y]] of locks.entries()){
        const offset=i===4?-.035:0;
        tube(head,i%2?hair:hair2,[[x+.021,.19,.142+offset],[(x+a)/2,.139,.221+offset],[a,y,.305-abs(a)*.28]],[.054,.048,.002],9);
      }
      if(guide) {
        ornament=group(head,'Ponytail',-.175,.199,-.196);
        tube(ornament,hair2,[[0,0,0],[-.171,.024,-.074],[-.287,-.108,-.089],[-.285,-.312,-.089],[-.35,-.416,-.074]],[.076,.13,.125,.081,.002],12);
        tube(ornament,hair,[[-.148,.005,-.144],[-.218,-.163,-.19],[-.227,-.329,-.149]],[.08,.081,.01]);
        oval(ornament,gold,-.035,0,-.02,.104,.095,.098);
        const cap=group(head,'Beret',0,.241,-.005);cap.rotation.z=-.084;
        loft(cap,trim,[[-.077,.343,.327],[-.009,.396,.355,-.019],[.073,.386,.332,-.044],[.154,.276,.253,-.077],[.188,.12,.117,-.097]],22);
        band(cap,shade,-.071,.37,.35,.05,0,0,.9);band(cap,light,-.092,.372,.353,.011,0,0,.9);
        oval(cap,shade,-.114,.196,-.02,.047,.033,.046);
        const flower=group(cap,'Blossom',.22,-.016,.282);flower.rotation.y=.47;
        for(let i=0;i<6;i++){const a=tau*i/6;oval(flower,pearl,sin(a)*.06,cos(a)*.06,0,.027,.052,.021,10).rotation.z=-a}
        oval(flower,gold,0,0,.023,.047,.047,.022);
        tube(flower,trim,[[0,.004,-.013],[.083,.094,-.024],[.123,.158,-.043]],[.018,.034,.002]);
      } else {
        loft(head,shade,[[.112,.359,.321],[.208,.363,.317],[.294,.281,.253],[.351,.153,.124]],20);
        loft(head,coat,[[.144,.361,.328],[.253,.34,.306],[.345,.227,.224],[.384,.073,.089]],18);
        band(head,0xd2ecf4,.149,.369,.348,.034,0,0,.88);
        for(const s of sides) {
          const wing=group(head,'Wing'+s,s*.291,.113,.168);wing.rotation.z=-s*.42;
          for(let j=0;j<3;j++) {
            tube(wing,j===0?light:gold,[[0,0,0],[s*(.039+j*.027),.10-j*.029,-.01],[s*(.067+j*.06),.257-j*.053,-.006]],[.035,.041,.001],6);
          }
          oval(wing,shade,0,0,.014,.068,.075,.034);star(wing,0,0,.052,.044);
        }
        gem(head,gold,0,.188,.336,.113);gem(head,trim,0,.192,.373,.074);gem(head,0xff9489,-.008,.208,.405,.023);
        ornament=group(head,'Plume',0,.36,-.038);
        tube(ornament,trim,[[0,0,0],[.039,.095,-.044],[.138,.125,-.207],[.26,.064,-.307],[.298,-.071,-.369]],[.042,.07,.082,.056,.004],10);
        band(ornament,gold,.015,.074,.067,.064);
      }
    } else {
      const white=sage?0xe9e5d4:0x9e3424;
      const end=smith?-.401:-.565;
      loft(head,hair,[ [end,.055,.045,.022,.175],[end+.084,.167,.116,0,.171],[-.221,.284,.18,0,.121],[-.131,w*.96,.155,0,.033]],16);
      for(const s of sides) {
        tube(head,white,[[s*.281,-.038,.102],[s*.26,-.172,.193],[s*.151,-.249,.233],[s*.036,end+.029,.218]],[.06,.085,.071,.004]);
        tube(head,hair2,[[s*.035,-.128,.305],[s*.1,-.144,.317],[s*.183,-.158,.29],[s*.235,-.119,.239]],[.023,.049,.043,.003]);
        tube(head,white,[[s*.086,-.205,.262],[s*.093,-.292,.308],[s*.052,end+.052,.263]],[.051,.062,.001]);
        tube(head,hair2,[[s*.036,.218,.141],[s*.151,.207,.195],[s*.27,.133,.124],[s*.303,-.07,.081]],[.085,.085,.069,.004]);
      }
      tube(head,hair2,[[0,-.232,.292],[.002,-.331,.327],[.035,end-.01,.218]],[.063,.078,.003]);
      if(sage) {
        for(const s of sides) {
          ring(head,0xbe7326,s*.129,-.056,.3,.088,.011,22).rotation.y=s*.24;
          tube(head,gold,[[s*.218,-.044,.275],[s*.298,-.012,.093],[s*.321,-.032,.003]],.009,6);
        }
        tube(head,gold,[[-.047,-.044,.318],[0,-.026,.332],[.047,-.044,.318]],.009);
        oval(head,hair,0,.321,-.104,.161,.139,.145);
        band(head,shade,.246,.152,.145,.061,0,-.095);
        band(head,gold,.267,.161,.151,.014,0,-.093);
        tube(head,hide,[[-.194,.298,-.093],[.214,.369,-.095]],.014,8);
        oval(head,trim,.215,.369,-.095,.039,.041,.044);
      } else {
        band(head,0x4c2830,.147,.369,.312,.101);
        for(let i=-2;i<=2;i++) {
          const a=i*.083;
          tube(head,hair2,[[a,.19,.029],[a+.035,.291,.033],[a+.143,.436-abs(a)*.48,-.055]],[.1,.082,.005],9);
        }
        for(const s of sides) {
          const lens=group(head,'Lens'+s,s*.13,.177,.283);lens.rotation.y=.28*s;
          oval(lens,sole,0,0,0,.121,.119,.052);
          ring(lens,0xe58636,0,0,.044,.096,.022);
          oval(lens,0x234455,0,0,.046,.086,.086,.024);
          tube(lens,0x8bc5ca,[[-.045,.006,.067],[-.007,.046,.067]],.008,6);
        }
        tube(head,hide,[[-.035,.166,.315],[.035,.166,.317]],.026,8);
      }
    }
    // 手臂。以肩和肘为支点，手套、袖口随前臂移动。
    const armLinks=[];
    const armY=chest-.018;
    for(const s of sides) {
      const prop=s===1&&!guide;
      const arm=group(body,'Arm'+s,.261*width*s,armY,0);
      const elbow=group(arm,'Elbow'+s,0,-.207,0);
      const hand=group(elbow,'Hand'+s,0,-.193,0);
      armLinks.push({arm,elbow,hand,s,prop});
      const sleeve=guard?shade:guide?coat:sage?coat:0x754337;
      const r=smith ? 0.115:.09;
      oval(arm,sleeve,0,-.074,0,r,.15,r);
      band(arm,guide?pearl:smith?coat:sage?shade:coat,-.151,r*1.03,r*1.03,.073);
      if(guard){oval(arm,coat,0,-.037,0,.132,.109,.128,10);band(arm,light,-.081,.13,.127,.02)}
      if(smith)oval(arm,coat,0,-.039,0,.126,.109,.132,12);
      const glove=smith?0x472633:guard?shade:skin;
      loft(elbow,sage?coat:guard?0xb2cbe2:smith?hide:skin,[[-.171,sage ? 0.111:r*.83,sage ? 0.119:r*.83],[-.017,r*.89,r*.89],[.061,r*.66,r*.64]],12);
      band(elbow,guide?trim:smith?0xa3572d:gold,-.142,sage ? 0.119:r*.89,sage ? 0.121:r*.89,.034);
      oval(hand,glove,0,0,0,.076*big,.088*big,.071*big);
      oval(hand,glove,-.05*s,-.011,.042,.043,.05,.044);
      if(prop&&!guard)for(let i=-1;i<=1;i++)oval(hand,glove,.03*big,i*.032,.052,.055*big,.022,.029,9);
      if(prop&&guard)tube(hand,hide,[[0,-.068,.095],[0,.068,.095]],.036,8);
    }
    const tool=group(body,'Tool');
    if(sage){
      const staff=group(tool,'Staff',.439,.074,.22);
      tube(staff,hide,[[0,-.742,0],[0,.242,0],[.014,.501,0],[.034,.541,0]],[.027,.031,.041,.048],10);
      band(staff,gold,.493,.048,.05,.053,.009);
      ring(staff,gold,.032,.693,0,.131,.021);
      gem(staff,0x42d6ac,.031,.695,0,.079);
      gem(staff,0xb8ffe1,.024,.717,.035,.026);
      tube(staff,trim,[[.103,.579,0],[.126,.452,0],[.122,.394,0]],[.011,.02,.034]);
    } else if(smith) {
      const hammer=group(tool,'Hammer',.467,.043,.218);hammer.rotation.z=-.27;
      tube(hammer,0xa4522b,[[0,-.221,0],[0,.293,0]],.04,10);
      band(hammer,gold,-.194,.055,.055,.043);
      const hammerHead=group(hammer,'Steel',0,.294,0);hammerHead.rotation.z=PI/2;
      loft(hammerHead,0x34405b,[[-.221,.086,.085],[-.19,.119,.109],[.18,.119,.109],[.215,.091,.086]],12,.44);
      for(const s of sides)band(hammerHead,0x94acc3,s*.158,.126,.116,.052,0,0,.44);
      star(hammerHead,0,0,.119,.059);
    } else if(guard) {
      const shield=group(tool,'Shield',.441,.092,.325);shield.rotation.y=.38;shield.rotation.z=.09;
      for(const [c,k,z] of [[gold,1,0],[shade,.89,.026],[0x536798,.74,.049]]){
        loft(shield,c,[[-.32*k,.025,.04,0,z],[-.22*k,.143*k,.052,0,z],[.014,.232*k,.052,0,z],[.215*k,.229*k,.05,0,z],[.293*k,.024,.043,0,z]],12,.58);
      }
      star(shield,0,.019,.111,.119);gem(shield,trim,0,.02,.166,.042);
    }
    // 静态连接件按关节合并。一根可动关节最多一次绘制。
    function bake(g) {
      const positions=[],colors=[];
      for(const part of [...g.children]){
        if(!part.isMesh){bake(part);continue}
        part.updateMatrix();
        const geo=part.geometry,pts=geo.attributes.position,index=geo.index;
        const p=new V(),color=mats.get(part.userData.pigment);
        for(let i=0,l=index?index.count:pts.count;i<l;i++){
          p.fromBufferAttribute(pts,index?index.getX(i):i).applyMatrix4(part.matrix);
          positions.push(p.x,p.y,p.z);colors.push(color.r,color.g,color.b);
        }
        g.remove(part);geo.dispose();
      }
      if(!positions.length)return;
      const geo=new T.BufferGeometry();
      geo.setAttribute('position',new T.Float32BufferAttribute(positions,3));
      geo.setAttribute('color',new T.Float32BufferAttribute(colors,3));geo.computeVertexNormals();
      const flat=new T.Mesh(geo,meshMat);flat.name=g.name+'_Surface';g.add(flat);
    }
    bake(root);
    function animate(t,gesture=0,speak=0) {
      const g=gesture, reach=sin(PI*g)**2, breathe=sin(t*2.3), nod=sin(t*4.72)*speak;
      const wave=sin(tau*g*3)*reach;
      const cycle=(t+(guide ? 0.8:sage?1.5:smith ? 0.2:0))%3.56;
      eye.scale.y=1-.94*Math.max(0,1-abs(cycle-.128)/.107);
      mouth.scale.y=1+1.73*speak;mouth.scale.x=1-.21*speak;
      body.position.y=.68*base+.011*breathe;
      body.rotation.y=.037*sin(t*1.26)+(smith ? 0.104:.052)*reach;
      body.rotation.x=(sage ? 0.045:guard ? 0.06:.025)*reach;
      if(sage)tool.position.y=-.011*breathe+.009*reach;
      head.rotation.x=.018*breathe+.064*nod+(sage ? 0.175:smith ? 0.12:.039)*reach;
      head.rotation.y=.075*sin(t*.98)+.094*wave;
      head.rotation.z=.028*cos(1.31*t)+(guide ? 0.148:guard?-.055:.046)*reach;
      cloak.rotation.x=.025*sin(t*1.94);
      if(ornament)ornament.rotation.z=.075*sin(t*2.35)+.092*wave;
      for(const {arm,elbow,hand,s,prop} of armLinks) {
        if(prop) {
          arm.rotation.set(-.11,0,smith ? 0.72:.78);
          elbow.rotation.set(-1.43,0,0);
          hand.quaternion.copy(elbow.quaternion).premultiply(arm.quaternion).invert();
          continue;
        }
        const act=s===-1?reach:0;
        const z=guide?1.16:guard?1.31:smith ? 0.955:.71;
        arm.rotation.set(-.09-.038*sin(2.3*t+s)-act*(guard ? 0.1:.19),0,s*((guide&&s<0 ? 0.315:.201)+z*act));
        elbow.rotation.set(-.186-.024*breathe,0,s*(.036+act*(guard?1.39:sage ? 0.93:1.26)+.34*wave*(s<0&&!guard?1:0)));
        elbow.rotateX(-act*(guard ? 0.79:sage ? 0.84:.28));
        hand.rotation.z=act*.13+.25*wave*(s<0?1:0);
      }
    }
    animate(0);return {root,animate};
  };
})(window);

