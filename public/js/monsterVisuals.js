/**
 * 主世界与后台共用的怪物造型。所有零件在首次用到时烘焙为一个顶点色网格。
 * +Z 朝前，脚底 y=0。实例色只影响可染色区域，保留金属、眼睛、宝石的固有色。
 */
(function (root) {
  'use strict';
  const palette = Object.freeze({
    slime: '#44ff88', goblin: '#96cf53', golem: '#45ecdf',
    ghost: '#af8aff', spider: '#b172ff', boss: '#ef403c'
  });
  const aliases = { orc: 'goblin', dragon: 'boss', skeleton: 'ghost' };
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  function species(shape, name) {
    if (has(palette, shape)) return shape;
    const key = String(name || '').toLowerCase();
    return has(palette, key) ? key : has(aliases, key) ? aliases[key] : 'slime';
  }
  const dye = (t, shade = 0x000000) => ({ t, shade });
  const ink = 0x19152f, gold = 0xffb532, honey = 0xbc5b26, bone = 0xffedc1;
  const aqua = 0x8fffee, hot = 0xff763c;
  const { sin, cos, PI } = Math;
  const sides = [-1, 1];
  const sub = (a,b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const unit = v => {
    const k = 1 / (Math.hypot(...v) || 1);
    return [v[0]*k, v[1]*k, v[2]*k];
  };

  function sculpt(type, far) {
    const positions = [], colors = [], pigment = [], swatches = new Map();
    const nSeg = n => far ? Math.max(4, Math.round(n * .5)) : n;
    function tint(p) {
      if (!swatches.has(p)) swatches.set(p, new THREE.Color(p.shade ?? p));
      return swatches.get(p);
    }
    // 每面一个柔和的明暗阶，叠加各环的渐变色；不依赖环境灯强度或贴图。
    function vertex(v, paint, light) {
      const c = tint(paint);
      positions.push(...v);
      colors.push(c.r * light, c.g * light, c.b * (.14 + .89 * light));
      pigment.push((paint.t || 0) * light);
    }
    function tri(a,b,c,pa,pb,pc) {
      const n = cross(sub(b,a), sub(c,a));
      const len = Math.hypot(...n);
      if (len < 1e-8) return;
      const sun = (-.48*n[0]+.76*n[1]+.50*n[2])/len;
      const light = .57 + .13*n[1]/len + .09*n[2]/len + .52*Math.max(0,sun);
      vertex(a,pa,light); vertex(b,pb,light); vertex(c,pc,light);
    }
    function loft(rows) {
      const n = rows[0].ring.length;
      for (let r=1; r<rows.length; r++) {
        const {ring:lo,p:a} = rows[r-1], {ring:hi,p:b} = rows[r];
        for (let i=0; i<n; i++) {
          const j = (i+1)%n;
          tri(lo[i],lo[j],hi[j],a,a,b);
          tri(lo[i],hi[j],hi[i],a,b,b);
        }
      }
      for (const s of sides) {
        const {ring,p} = rows[s<0 ? 0 : rows.length-1];
        for (let i=2; i<n; i++) {
          if (s<0) tri(ring[0],ring[i],ring[i-1],p,p,p);
          else tri(ring[0],ring[i-1],ring[i],p,p,p);
        }
      }
    }
    // 水平截面 [高, 半宽, 半深, 颜色, 横移, 纵移, 波幅]，用于不对称轮廓和衣摆。
    function form(rows,n=10,phase=0) {
      n = nSeg(n);
      loft(rows.map(([y,w,d,p,x=0,z=0,wave=0]) => ({
        p, ring: Array.from({length:n},(_,i) => {
          const a = i*2*PI/n + phase;
          return [x+w*sin(a), y+wave*cos(5*a), z+d*cos(a)];
        })
      })));
    }
    // 有锥度的折线，用于弯角、四肢、獠牙、枝叶。路径点 [x,y,z,半径,可选颜色]。
    function stem(p,path,n=6,aspect=1) {
      n=nSeg(n);
      let u;
      loft(path.map((pt,k) => {
        const t = unit(sub(path[Math.min(path.length-1,k+1)],path[Math.max(0,k-1)]));
        if (!u) u = Math.abs(t[2]) < .93 ? [0,0,1] : [0,1,0];
        const v = unit(cross(t,u));
        u = cross(v,t);
        return {p:pt[4] ?? p, ring:Array.from({length:n},(_,i) => {
          const a=2*PI*i/n, x=cos(a)*pt[3]*aspect, y=sin(a)*pt[3];
          return [0,1,2].map(j => pt[j]+x*u[j]+y*v[j]);
        })};
      }));
    }
    function oval(p,x,y,z,w,h,d,n=8,tilt=0) {
      const steps = far ? 3 : n>=12 ? 8 : n>=8 ? 5 : 4;
      n=nSeg(n);
      const ct=cos(tilt), st=sin(tilt);
      loft(Array.from({length:steps+1},(_,j) => {
        const b=PI*(j/steps-.5);
        return {p,ring:Array.from({length:n},(_,i) => {
          const a=i*2*PI/n, dx=w*sin(a)*cos(b), dy=h*sin(b);
          return [x+dx*ct-dy*st,y+dy*ct+dx*st,z+d*cos(a)*cos(b)];
        })};
      }));
    }
    function rock(p,x,y,z,w,h,d,cap=p) {
      if (far) {
        form([[y-h,w,d,p,x,z],[y+h,w,d,cap,x,z]],8,PI/4);
        return;
      }
      const rows=[[y-h,w*.72,d*.75,p,x,z],[y-h*.56,w,d,p,x,z],
        [y+h*.57,w,d,p,x,z],[y+h,w*.72,d*.75,cap,x,z]];
      form(rows,8,PI/8);
    }
    function jewel(p,x,y,z,w,h,d) {
      form([[y-h,0,0,p,x,z],[y,w,d,p,x,z],[y+h,0,0,p,x,z]], 4);
    }
    function buttonEye(x,y,z,r) {
      oval(ink,x,y,z,r,1.23*r,.66*r,10);
      oval(0xffffff,x-r*.25,y+r*.47,z+r*.58,.29*r,.32*r,.13*r,7);
      if (far) return;
      oval(0x82cdff,x+r*.19,y-r*.56,z+r*.55,.32*r,.17*r,.1*r,6);
    }
    function ring(p,x,y,z,r,width) {
      const path=[];
      for(let i=0;i<=12;i++) path.push([x+r*cos(i*PI/6), y+r*sin(i*PI/6), z, width]);
      stem(p,path,5);
    }
    if (type === 'slime') {
      const mint=dye(.90,0x155940), sea=dye(.53,0x006565), top=dye(.95,0x83a733);
      // 凝露般的身体，下缘由碧蓝渐变至主色。两片幼叶向不同方向舒展。
      form([[.04,.59,.52,sea],[.12,.87,.69,sea],[.31,1,.81,mint],
        [.63,.96,.78,mint],[.98,.78,.64,dye(1,0x376a47)],
        [1.22,.5,.43,top],[1.33,.25,.22,top],[1.36,0,0,top]],16);
      for (const s of sides) {
        oval(mint,s*.48,.13,.51,.26,.13,.27);
        buttonEye(s*.36,.66,.72,.117);
        if (!far) {
          oval(0xff9092,s*.56,.49,.64,.115,.052,.045,8);
          oval(0xbfffc8,s*.81,.38,.46,.045,.045,.045,6);
        }
      }
      stem(0x30713b, [[0,1.24,0,.048],[.015,1.49,0,.035]]);
      stem(0x68c63b, [[0,1.41,0,.022],[-.23,1.62,.015,.14],[-.46,1.67,0,.13],[-.66,1.68,-.05,0,0xd9ff6f]],8,.55);
      stem(0xa3ef3d, [[0,1.4,0,.025],[.16,1.68,0,.155],[.34,1.81,0,.115],[.49,1.92,-.02,0,0xf2ff8b]],8,.58);
      stem(ink,[[-.146,.55,.808,.020],[-.079,.506,.818,.022],[0,.54,.82,.022],[.079,.506,.818,.022],[.146,.55,.808,.020]]);
      if (!far) {
        oval(0xe1ffeb,-.39,1.07,.50,.146,.065,.055,9,.44);
        oval(0xe1ffeb,-.59,.94,.45,.049,.051,.04,7);
        oval(0xcaffc8,.66,.93,.38,.05,.042,.035,6);
      }
    } else if (type === 'goblin') {
      const skin=dye(.86,0x344c1c), inner=0xf18a65, scarf=0xe94227, hide=0x653532;
      // 皮靴、背心、围巾尾、头巾和单边耳环。
      for (const s of sides) {
        stem(0x38253d, [[.27*s,.08,0,.14],[.21*s,.53,0,.17]]);
        rock(hide,.28*s,.14,.064,.223,.143,.29);
        stem(skin, [[s*.3,.79,0,.15],[s*.51,.52,.047,.114],[s*.58,.48,.21,.12]]);
        oval(hide,s*.59,.485,.22,.167,.166,.16);
      }
      form([[.28,.39,.26,hide],[.46,.36,.258,0x37263b],[.82,.437,.31,0x64415a],[1,.29,.245,0x362132]],10);
      form([[.397,.395,.282,0x361c24],[.526,.394,.286,hide]],10);
      rock(gold,0,.47,.29,.104,.086,.04);
      stem(scarf, [[.18,.96,-.21,.11],[.55,.82,-.32,.146],[.77,.67,-.44,.125],[1.02,.78,-.52,0]],6,.37);
      oval(scarf,0,.94,0,.48,.182,.41,10);
      stem(0x834931,[[-.64,.25,.31,.045],[-.79,.91,.39,.07],[-.86,1.19,.44,.116]],7);
      stem(0xa6623b,[[-.755,.79,.38,.09],[-.84,1.03,.412,.16],[-.87,1.2,.44,.139]],7);
      if(!far) stem(0x4f4155,[[-.811,.981,.4,.163],[-.836,1.07,.422,.167]],7);
      oval(skin,0,1.387,0,.591,.508,.49,12);
      oval(skin,0,1.186,.23,.405,.225,.311,10);
      for (const s of sides) {
        stem(skin, [[s*.371,1.406,0,.161],[s*.605,1.436,-.03,.235],[s*.865,1.57,-.09,.144],[s*1.1,1.776,-.138,0]],7,.51);
        if(!far) stem(inner, [[s*.56,1.424,.074,.1],[s*.712,1.491,.042,.107],[s*.998,1.688,-.059,0]],6,.38);
        oval(ink,.243*s,1.405,.439,.161,.127,.063,8,s*.25);
        oval(0xffe461,.241*s,1.412,.474,.133,.101,.053,8,s*.25);
        oval(ink,.217*s,1.416,.525,.038,.074,.019,7);
        if (!far) {
          stem(ink,[[s*.065,1.474,.523,.032],[s*.32,1.563,.455,.057],[s*.438,1.608,.374,0]],6);
          stem(bone, [[s*.21,1.089,.477,.056],[s*.21,1.236,.549,0]]);
        }
      }
      oval(dye(.7,0x527526),0,1.325,.52,.103,.089,.108);
      if(!far) {
        stem(ink,[[-.199,1.154,.502,.016],[.04,1.148,.545,.021],[.218,1.19,.506,.013]]);
        ring(gold,.713,1.28,.033,.099,.025);
      }
      form([[1.64,.545,.46,0x992031],[1.744,.567,.478,scarf],
        [1.915,.423,.35,scarf,-.078,-.03],[2.024,.201,.186,0xff7242,-.209,-.07],[2.048,0,0,scarf,-.28,-.08]],12);
      form([[1.621,.562,.493,0xec542c],[1.684,.578,.493,0xff8638]],12);
      jewel(gold,0,1.69,.494,.104,.112,.05);
    } else if (type === 'golem') {
      // 浮石关节、苔色顶面、晶簇与嵌入石壳的菱形核心
      const rockDark=0x384055, granite=0x69758a, moss=0x95be5d, glow=dye(1.42,0x31778f);
      for(const s of sides) {
        rock(rockDark,.33*s,.355,0,.21,.295,.24);
        rock(granite,.35*s,.196,.062,.317,.19,.363,0x8a97a5);
        rock(granite,s*.805,1.386,0,.39,.35,.413,moss);
        rock(rockDark,s*.969,1.01,.041,.225,.29,.268);
        rock(0x758398,s*1.01,.78,.126,.352,.366,.414,0x96ad99);
        stem(glow,[[s*.785,1.645,0,.15],[s*.93,1.91,-.025,.114],[s*1.034,2.097,0,0,aqua]],5);
        if(!far) {
          stem(glow,[[s*.949,1.649,.116,.103],[s*1.102,1.842,.098,0,aqua]],5);
          for(let i=-1;i<=1;i++) rock(rockDark,s*(1.013+.162*i),.681,.489,.082,.149,.117);
          stem(glow,[[s*.834,.933,.498,.03],[s*1.022,1.02,.514,.045],[s*1.185,.94,.488,.023]],4);
          rock(0x617d46,s*.754,1.682,.29,.167,.071,.128,moss);
        }
      }
      form([[.44,.39,.255,rockDark],[.84,.529,.35,rockDark],[1.295,.738,.463,granite],[1.54,.481,.32,0x829193]],8,PI/8);
      rock(rockDark,0,1.754,.083,.504,.385,.432);
      rock(granite,0,2.063,.072,.553,.187,.451,moss);
      rock(granite,0,1.528,.228,.36,.137,.279);
      for(const s of sides) {
        stem(glow,[[s*.074,1.713,.499,.044],[s*.233,1.752,.506,.069],[s*.37,1.814,.457,.021]],6,.57);
        if(!far) {
          rock(0x77859a,s*.407,1.657,.322,.102,.222,.169);
          stem(rockDark,[[.438*s,1.445,.319,.088],[s*.326,1.27,.425,.093],[s*.261,.902,.372,.064]]);
        }
      }
      jewel(0x272b41,0,1.079,.428,.336,.397,.11);
      jewel(0xd6984c,0,1.079,.471,.269,.316,.087);
      jewel(glow,0,1.079,.53,.218,.275,.148);
      if(!far) {
        jewel(0xe8ffff,0,1.092,.66,.05,.13,.025);
        rock(moss,-.176,2.205,.01,.22,.112,.205,0xc3d96b);
        stem(glow,[[-.27,2.27,0,.082],[-.36,2.492,-.012,0,aqua]],5);
      }
    } else if (type === 'ghost') {
      const base=dye(.61,0x502e88), light=dye(.91,0x7476a5), rim=dye(.85,0xa5ccf2);
      // 波浪衣摆、向后卷的兜帽、悬浮的星火。
      form([[.296,.628,.498,rim,0,0,.127],[.539,.577,.448,light],[.876,.339,.328,base],
        [1.143,.488,.398,base]],20);
      form([[.896,.377,.331,base],[1.125,.657,.482,base],[1.462,.684,.531,light],
        [1.751,.537,.451,light,-.027,-.007],[1.986,.292,.265,rim,.023,-.05],
        [2.117,.169,.152,rim,.165,-.089],[2.126,.08,.079,rim,.345,-.095],[2.03,0,0,rim,.458,-.068]],14);
      oval(rim,0,1.325,.357,.555,.445,.231,12);
      oval(0x211740,0,1.324,.397,.506,.394,.228,14);
      for(const s of sides) {
        oval(aqua,s*.204,1.335,.61,.061,.131,.038,8,.11*s);
        stem(light,[[s*.324,.944,0,.121],[s*.565,.938,.112,.143],[s*.767,1.064,.23,.19,rim]],8);
        oval(0x392366,.756*s,1.065,.25,.157,.179,.147);
        oval(aqua,.852*s,1.106,.322,.109,.132,.122,8);
        if(!far) {
          const y=s===1 ? 1.56 : 1.32;
          form([[y-.062,0,0,aqua,s*.964,.125],[y,.102,.096,aqua,s*.983,.122],
            [y+.125,.072,.067,0x4cdcff,s*1.007,.108],[y+.253,0,0,0x7782ff,s*.971,.077]],7);
          jewel(aqua,.31*s,.62,.435,.025,.042,.025);
          oval(0x72468e,.307*s,1.19,.559,.069,.026,.021,6);
        }
      }
      jewel(gold,0,.856,.458,.141,.165,.06);
      jewel(aqua,0,.864,.505,.078,.101,.048);
      if(!far) {
        jewel(gold,0,1.811,.451,.07,.126,.033);
        jewel(gold,0,1.805,.46,.122,.049,.033);
        ring(gold,.456,1.982,-.063,.056,.012);
      }
    } else if(type === 'spider') {
      const carapace=dye(.332,0x292044), amethyst=dye(.93,0x452378);
      oval(carapace,0,.824,-.313,.723,.657,.779,12);
      for(const s of sides) {
        for(let i=0;i<4;i++) {
          const z=.52-i*.344, x=[1.054,1.27,1.18,.988][i];
          const end=z+(1.5-i)*.402, h=[.761,.93,1.028,.91][i];
          stem(0x28233e,[[s*.389,.599,z,.105],[s*x,h,end,.113,carapace],[s*(x+.171),h*.39,end*1.092,.078],[s*(x+.188),.013,end*1.144,0]],6);
          if(!far) {
            oval(amethyst,s*x,h,end,.142,.147,.143,6);
            stem(0xffad4b,[[s*(x+.023),h*.869,end*1.021,.118],[s*(x+.048),h*.78,end*1.034,.11]],6);
          }
        }
        stem(amethyst,[[s*.24,1.249,-.21,.135],[s*.419,1.629,-.435,0,0xf88fff]],5);
      }
      stem(amethyst,[[0,1.248,-.202,.237],[0,1.592,-.426,.141],[0,1.812,-.584,0,0xfcd1ff]],5);
      oval(0x332842,0,.69,.446,.654,.523,.566,12);
      for(const s of sides) {
        oval(0xff9447,s*.243,.748,.92,.213,.227,.142,10);
        buttonEye(s*.242,.75,1.013,.147);
        oval(0xffac41,s*.451,.947,.768,.084,.09,.075,7);
        if(!far) {
          oval(0xffff89,s*.299,1.071,.737,.06,.066,.064,7);
          stem(bone, [[s*.24,.461,.882,.09],[s*.231,.308,.959,.061],[s*.115,.24,.963,0]],7);
          stem(amethyst,[[s*.373,.465,.702,.123],[s*.486,.35,.916,.093],[s*.43,.329,1.094,0]],7);
        }
      }
      jewel(amethyst,0,1.059,.872,.118,.161,.059);
    } else {
      // 熔冠魔王。暗色板甲、红披风、外翻角、嵌金护肩与熔火眼。
      const armor=0x343149, steel=0x5a5265, soot=0x221f35, red=dye(.869,0x651028), fire=dye(1.32,0x9b3f17);
      form([[.179,1.156,.195,0x6d1727,0,-.752,.098],[.295,1.108,.204,red,0,-.727,.086],
        [1.681,.775,.162,red,0,-.449],[2.061,.541,.113,red,0,-.334]],16);
      for(const s of sides) {
        rock(soot,s*.397,.511,0,.272,.446,.254);
        rock(armor,s*.431,.246,.09,.342,.251,.435,steel);
        rock(honey,s*.431,.425,.134,.324,.093,.363,gold);
        jewel(armor,.43*s,.55,.398,.247,.276,.136);
        stem(soot,[[s*.801,1.797,0,.302],[s*1.036,1.178,.126,.264]]);
        rock(red,s*1.118,1.088,.246,.389,.444,.423);
        rock(armor,s*1.146,.878,.333,.395,.335,.409,steel);
        rock(gold,s*1.131,1.285,.259,.388,.105,.42);
        rock(armor,s*.926,1.823,.007,.563,.383,.563,red);
        rock(honey,s*.941,1.756,.021,.576,.087,.589,gold);
        stem(bone,[[s*1.04,2.058,0,.183,honey],[s*1.301,2.507,-.027,0]],7);
        if(!far) {
          stem(bone,[[s*1.314,1.99,.064,.139,honey],[s*1.684,2.194,.062,0]],7);
          for(let i=-1;i<=1;i++){
            const x=1.164+i*.189;
            stem(steel,[[s*x,.937,.633,.112],[s*x,.691,.695,.103],[s*(x-.047),.486,.734,0,bone]],6);
          }
          jewel(red,s*.943,1.817,.594,.136,.19,.092);
        }
      }
      form([[.574,.657,.366,soot],[.855,.589,.37,armor],[1.563,.886,.569,steel],[1.957,.729,.413,armor]],10);
      form([[.817,.64,.417,honey],[.953,.661,.447,gold]],10);
      for(const s of sides) {
        stem(gold,[[s*.735,1.829,.3,.101],[s*.488,1.693,.505,.085],[0,1.395,.583,.083]],6);
        stem(soot,[[s*.592,1.31,.367,.051],[s*.319,1.131,.434,.069],[0,1.026,.457,.04]],5);
      }
      jewel(soot,0,1.405,.551,.351,.442,.132);
      jewel(gold,0,1.436,.673,.26,.322,.097);
      jewel(fire,0,1.44,.734,.179,.238,.132);
      rock(soot,0,2.354,.153,.641,.498,.567);
      form([[2.431,.76,.611,armor,0,.09],[2.733,.714,.555,steel,0,.047],[2.947,.432,.437,armor],[3.042,.136,.231,armor]],12);
      for (const s of sides) {
        stem(bone, [[s*.489,2.644,.002,.246,honey],[s*.794,2.72,.022,.244,0xd9944b],
          [s*1.031,2.921,.065,.193],[s*1.147,3.248,.113,.116],[s*1.069,3.596,.156,0,0xfff9e2]],9);
        stem(honey,[[s*.56,2.67,0,.264],[s*.69,2.701,.014,.273,gold]],9);
        stem(hot,[[s*.085,2.259,.688,.04],[s*.327,2.333,.705,.081],[s*.521,2.415,.624,0]],6,.55);
        stem(0xffed6b,[[s*.147,2.258,.729,.015],[s*.356,2.345,.75,.036],[s*.465,2.397,.681,0]],5);
        stem(gold,[[0,2.391,.778,.054],[s*.422,2.535,.706,.071],[s*.737,2.706,.414,.047],[s*.851,2.947,.346,0]],6);
        stem(armor,[[s*.562,2.456,.488,.149],[s*.52,2.106,.519,.145],[s*.381,1.855,.663,0]],6);
        if(!far) {
          stem(bone,[[s*.327,1.995,.671,.065],[s*.314,2.18,.763,0]]);
          stem(red,[[s*.405,2.592,.55,.083],[s*.543,2.996,.38,0]]);
        }
      }
      jewel(gold,0,2.771,.619,.239,.534,.186);
      jewel(fire,0,2.799,.762,.123,.285,.079);
      jewel(steel,0,2.044,.692,.213,.319,.142);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    geo.setAttribute('pigment',new THREE.Float32BufferAttribute(pigment,1));
    geo.computeBoundingSphere();
    return geo;
  }

  const cache = new Map();
  let material;
  function getModel(type, far) {
    const key = type + (far ? ':far' : ':near');
    if (!cache.has(key)) {
      const geometry = sculpt(type,far);
      geometry.computeBoundingBox();
      cache.set(key, { key, geometry });
    }
    if (!material) {
      material = new THREE.MeshBasicMaterial({ vertexColors:true, toneMapped:false });
      material.onBeforeCompile = shader => {
        shader.vertexShader = 'attribute float pigment;\n' + shader.vertexShader.replace(
          '#include <color_vertex>',
          '#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\n vColor.rgb = color.rgb + pigment * instanceColor;\n#endif'
        );
      };
    }
    return cache.get(key);
  }
  const sizes = {
    slime: [1.92, .84], goblin: [2.05, .61], golem: [2.50, 1.10],
    ghost: [2.22, .61], spider: [1.82, 1.24], boss: [3.60, 1.47]
  };
  function appearance(record, shape, hex) {
    const type=species(shape,record.type);
    record.shape=type;
    record.coat = new THREE.Color(/^#[\da-f]{6}$/i.test(hex) ? hex : palette[type]);
    record.visualHeight=sizes[type][0];
    record.radius=sizes[type][1];
  }

  // 服务端每 400ms 给出一批落点。逻辑锚点、光圈、点击与实例模型使用同一个插值位置。
  function advance(m, now) {
    const step=m.motion;
    if (!step?.moving) return;
    const t=Math.max(0, Math.min(1, (now-step.start)/400));
    m.position.lerpVectors(step.from,step.to,t);
    m.yaw=step.yaw+step.turn*Math.min(1,t*2);
    if (t===1) step.moving=false;
  }
  function move(m, x, y, z, now) {
    // 新协议每批落点共用接收时间，高速巡逻也需要插值。旧协议的大跳变按传送处理。
    const legacy=now==null;
    now ??= performance.now();
    advance(m,now);
    const step=m.motion ||= { from:new THREE.Vector3(), to:new THREE.Vector3() };
    const p=m.position;
    step.from.copy(p);
    step.to.set(x,y,z);
    const dist2=p.distanceToSquared(step.to);
    if ((legacy && dist2>64) || dist2<1e-8) {
      step.moving=false;
      p.copy(step.to);
      return;
    }
    const yaw=Math.atan2(x-p.x,z-p.z);
    step.yaw=m.yaw ?? yaw;
    step.turn=Math.atan2(sin(yaw-step.yaw),cos(yaw-step.yaw));
    step.start=now;
    step.moving=true;
  }

  // 批次仅在容量不足时扩容，复用同一份模型。非场内的实例不进入绘制或点选。
  function allocate(scene, old, geometry, mat, count) {
    if (old && old.instanceMatrix.count >= count) return old;
    if (old) { scene.remove(old); old.dispose(); }
    const cap = 2 ** Math.ceil(Math.log2(Math.max(8,count)));
    const mesh = new THREE.InstancedMesh(geometry,mat,cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled=false;
    scene.add(mesh);
    return mesh;
  }
  function commit(mesh, count, colors) {
    mesh.count = count;
    mesh.visible = count>0;
    if (!count) return;
    mesh.boundingSphere = null;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0,16*count);
    mesh.instanceMatrix.needsUpdate = true;
    if (colors) {
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0,3*count);
      mesh.instanceColor.needsUpdate=true;
    }
  }
  // 一次绘制全部近处接触阴影，无纹理，边缘透明。
  function shadowModel() {
    const g=new THREE.CircleGeometry(1,14).rotateX(-PI/2);
    const c=new Float32Array(g.attributes.position.count*4);
    c[0]=.01; c[1]=.006; c[2]=.037; c[3]=.46;
    g.setAttribute('color',new THREE.BufferAttribute(c,4));
    return { geometry:g, material:new THREE.MeshBasicMaterial({
      vertexColors:true, transparent:true, depthWrite:false, toneMapped:false
    }) };
  }
  class Field {
    constructor(scene) {
      this.scene=scene;
      this.batches=new Map();
      this.visible=[];
      this.matrix=new THREE.Matrix4();
      this.frustum=new THREE.Frustum();
      this.bounds=new THREE.Sphere();
      this.last=-Infinity;
      this.dirty=true;
    }
    update(monsters, camera, now) {
      if (!this.dirty && now-this.last<33) return;
      this.last=now;
      this.dirty=false;
      for(const batch of this.batches.values()) batch.list.length=0;
      const mat=this.matrix, b=this.bounds;
      camera.updateMatrixWorld();
      this.frustum.setFromProjectionMatrix(mat.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
      this.visible.length=0;
      for(const m of monsters.values()) {
        if (!m.group.actorEdit?.editing) advance(m,now);
        const p=m.group.position;
        b.center.set(p.x,p.y-1+m.visualHeight*.5,p.z);
        b.radius=(m.shape==='boss'?2.7:2.05)*Math.max(1,m.group.scale.x,m.group.scale.y,m.group.scale.z);
        if (this.frustum.intersectsSphere(b)) this.visible.push(m);
      }
      // 密集画面优先给身边的怪物保留细节。只统计镜头内数量，避免远处刷怪影响近景。
      let nearCount=0;
      const detailRange=Math.max(14,Math.min(36,360/Math.sqrt(this.visible.length || 1)));
      for(const m of this.visible) {
        const p=m.group.position;
        const d2=camera.position.distanceToSquared(p);
        const range=m.shape==='boss' ? detailRange*1.8 : detailRange;
        const far=!m.selectedRing && d2 > range*range;
        if (!far) nearCount++;
        const model=getModel(m.shape,far);
        let batch=this.batches.get(model.key);
        if(!batch) {
          batch={model,far,list:[],mesh:null};
          this.batches.set(model.key,batch);
        }
        batch.list.push(m);
      }
      if (nearCount) {
        this.shadow ||= shadowModel();
        this.shadows=allocate(this.scene,this.shadows,this.shadow.geometry,this.shadow.material,nearCount);
      }
      let j=0;
      for(const batch of this.batches.values()) {
        const {model,far,list}=batch;
        if(!list.length) { commit(batch.mesh,0); continue; }
        const mesh=batch.mesh=allocate(this.scene,batch.mesh,model.geometry,material,list.length);
        for(let i=0;i<list.length;i++) {
          const m=list[i], p=m.group.position;
          const wave=far ? 0 : sin(now*.0027+p.x*1.7+p.z*.9);
          const h=1+wave*(m.shape==='slime' ? .044 : .014);
          const y=p.y-1;
          // 站桩沿用朝向镜头的原展示方式，行走后保留行进朝向。
          const yaw=m.yaw ?? (Math.atan2(camera.position.x-p.x,camera.position.z-p.z) - .16);
          const g=m.group;
          if (g.actorEdit?.rotated) mat.makeRotationFromQuaternion(g.quaternion);
          else mat.makeRotationY(yaw);
          mat.scale(g.scale);
          for(let k=4;k<7;k++) mat.elements[k]*=h;
          mat.setPosition(p.x,y+(m.shape==='ghost'?wave*.09:0),p.z);
          mesh.setMatrixAt(i,mat);
          mesh.setColorAt(i,m.coat);
          if(!far) {
            mat.makeScale(m.radius*1.31*g.scale.x,1,m.radius*1.15*g.scale.z).setPosition(p.x,y+.021,p.z);
            this.shadows.setMatrixAt(j++,mat);
          }
        }
        commit(mesh,list.length,true);
      }
      if(this.shadows) commit(this.shadows,j);
    }
    pick(raycaster, detailed=false) {
      let best=Infinity, result=null;
      for(const {mesh,list} of this.batches.values()) {
        if (!list.length) continue;
        const hit=raycaster.intersectObject(mesh,false)[0];
        if(hit && hit.distance<best) {
          result=list[hit.instanceId].group.userData.monsterId;
          best=hit.distance;
        }
      }
      return detailed && result!=null ? {id:result,distance:best} : result;
    }
  }

  // 管理页使用同一网格和着色规则。每次只绘一帧，不开启后台动画循环。
  const previews = new Map();
  function preview(renderer,type,hex) {
    const record={};
    appearance(record,type,hex);
    type=record.shape;
    let card=previews.get(type);
    if(!card) {
      const {geometry}=getModel(type,false);
      const scene=new THREE.Scene(), mesh=new THREE.InstancedMesh(geometry,material,1);
      scene.add(mesh);
      const center=geometry.boundingBox.getCenter(new THREE.Vector3());
      const camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,40);
      camera.position.copy(center).add(new THREE.Vector3(2.55,2.48,10));
      camera.lookAt(center);
      camera.updateMatrixWorld();
      const box=new THREE.Box3(), v=new THREE.Vector3(), pos=geometry.attributes.position;
      for(let i=0;i<pos.count;i++) box.expandByPoint(v.fromBufferAttribute(pos,i).applyMatrix4(camera.matrixWorldInverse));
      const half=Math.max(box.max.x-box.min.x,box.max.y-box.min.y)*.556;
      box.getCenter(v);
      camera.left=v.x-half; camera.right=v.x+half;
      camera.top=v.y+half; camera.bottom=v.y-half;
      camera.updateProjectionMatrix();
      card={scene,mesh,camera};
      previews.set(type,card);
    }
    card.mesh.setColorAt(0,record.coat);
    card.mesh.instanceColor.needsUpdate=true;
    renderer.setClearColor(0x000000,0);
    renderer.render(card.scene,card.camera);
  }
  root.MonsterVisuals = { palette, appearance, move, Field, preview };
})(window);
