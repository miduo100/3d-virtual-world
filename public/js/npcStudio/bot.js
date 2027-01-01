// 星铃 · 悬浮接待员。局部坐标 +Z 朝前，Y=0 为地面。所有外形和动作均在本地构造。
(function (host) {
  'use strict';
  host.GenesisBot = function GenesisBot(THREE) {
    const {sin, cos, PI} = Math;
    const ivory = 0xfff9e7, pearl = 0xc5d4dd, orange = 0xff7023, amber = 0xffb641;
    const ink = 0x15223b, steel = 0x394963, cyan = 0x44f4ff, ice = 0xecffff;
    const surface = new THREE.MeshStandardMaterial({
      vertexColors:true, roughness:.47, metalness:.07, flatShading:true
    });
    const diode = new THREE.MeshBasicMaterial({vertexColors:true, toneMapped:false});
    const parts = new Map();
    function joint(name, parent, x=0, y=0, z=0) {
      const node = new THREE.Group();
      node.name = name;
      if (parent) parent.add(node);
      node.position.set(x,y,z);
      return node;
    }

    // 每个关节仅生成外壳和自发光两种批次。截面沿局部 Z 排列，半径可独立变化。
    const vert = [-PI/2,0,0], across = [0,PI/2,0];
    function loft(node, color, center, rings, power=1, sides=16, rotation=[0,0,0], lit=false) {
      if (!parts.has(node)) parts.set(node, new Map());
      const batches = parts.get(node), mat = lit ? diode : surface;
      if (!batches.has(mat)) batches.set(mat,{p:[], c:[], idx:[]});
      const {p,c,idx} = batches.get(mat);
      const base = p.length / 3;
      const rot = new THREE.Euler(...rotation), point = new THREE.Vector3();
      const tint = new THREE.Color(color);
      const signed = v => Math.sign(v)*Math.pow(Math.abs(v),power);
      for (let k=0;k<rings.length;k++) {
        const [depth,w,h=w,col=color] = rings[k];
        tint.setHex(col);
        for(let j=0;j<sides;j++) {
          const a=(j+.5)*2*PI/sides;
          point.set(w*signed(cos(a)), h*signed(sin(a)), depth).applyEuler(rot);
          p.push(point.x+center[0],point.y+center[1],point.z+center[2]);
          c.push(tint.r,tint.g,tint.b);
          if (k) {
            const i = base + (k-1)*sides + j;
            const next = j===sides-1 ? i-sides+1 : i+1;
            idx.push(i,next,next+sides, i,next+sides,i+sides);
          }
        }
      }
      const end=base+(rings.length-1)*sides;
      for(let j=1;j<sides-1;j++) idx.push(base,base+j+1,base+j,end,end+j,end+j+1);
    }
    function bead(node, color, center, w,h,d, rotation, lit=false, power=1, sides=12) {
      loft(node,color,center,[
        [-d,w*.37,h*.37],[-d*.70,w*.79,h*.79],[0,w,h],
        [d*.70,w*.79,h*.79],[d,w*.37,h*.37]
      ],power,sides,rotation,lit);
    }
    function tile(node,color,center,w,h,d,rot,lit=false,power=.52,sides=16) {
      loft(node,color,center,[
        [-d,w*.8,h*.8],[-d*.65,w,h],[d*.65,w,h],[d,w*.8,h*.8]
      ],power,sides,rot,lit);
    }

    const root = joint('GenesisBot');
    const hover = joint('Hover',root);
    const head = joint('Head',hover,0,1.218,0);
    const antenna = joint('Beacon',head,.133,.302,-.039);
    const face = joint('Display',head,0,-.006,.376);
    const smile = joint('Smile',face,0,-.051,.006);
    const jet = joint('Jet',hover,0,.366,0);
    const eyes = [], hands = [];
    const origin=[0,0,0];

    // 鼓起的陶瓷机壳，后脑留一圈蓝灰色检修盖。
    loft(head,ivory,origin,[
      [-.337,.253,.179],[-.306,.355,.254],[-.214,.429,.306],
      [-.065,.454,.32],[.113,.457,.315],[.217,.438,.294],
      [.282,.407,.265],[.302,.333,.223]
    ],.67,24);
    tile(head,steel,[0,.003,-.324],.236,.145,.028);
    tile(head,orange,[0,.003,-.341],.215,.128,.024);
    for (const x of [-.082,0,.082]) tile(head,ink,[x,0,-.365],.017,.071,.006);
    loft(head,ink,origin,[
      [.221,.4,.251],[.27,.422,.272],[.322,.389,.246],[.347,.35,.223]
    ],.67,24);
    loft(head,0x293f62,origin,[
      [.302,.392,.248],[.336,.367,.232],[.365,.314,.195,0x10213c],[.373,.236,.156,0x08152c]
    ],.69,24,undefined,true);
    // 上沿的小橘色定位标。天线由球铰和两段套管组成。
    tile(head,orange,[0,.288,.188],.056,.023,.075,[-.39,0,0]);
    tile(antenna,steel,origin,.061,.061,.042,vert);
    loft(antenna,ink,origin,[[.025,.027],[.185,.017]],1,10,vert);
    tile(antenna,orange,[0,.062,0],.039,.039,.036,vert);
    bead(antenna,orange,[0,.209,0],.074,.074,.074);
    bead(antenna,0xffdb54,[0,.214,.047],.047,.047,.033,undefined,true);
    bead(antenna,ice,[-.015,.227,.073],.014,.014,.01,undefined,true);

    for (const s of [-1,1]) {
      // 耳罩，外侧为同轴灯环。
      tile(head,ink,[s*.443,0,0],.159,.178,.056,across,false,.75);
      tile(head,orange,[s*.489,0,0],.146,.158,.056,across,false,.76);
      tile(head,amber,[s*.535,0,0],.105,.113,.015,across,false,.8);
      tile(head,steel,[s*.549,0,0],.086,.092,.013,across,false,.9);
      bead(head,cyan,[s*.562,0,0],.061,.061,.012,across,true);
      const eye = joint(s<0?'EyeL':'EyeR',face,s*.151,.023,.003);
      eyes.push(eye);
      tile(eye,0x117997,origin,.055,.091,.003,undefined,true,.78);
      tile(eye,cyan,[0,.005,.003],.046,.082,.004,undefined,true,.78);
      bead(eye,ice,[-.014,.052,.009],.017,.019,.003,undefined,true);
      // 两道腮红紧贴面板弧面。
      for(const i of [0,1]) {
        tile(face,0xff925b,[s*(.217+.035*i),-.084,-.003],.009,.021,.003,[0,s*.10,-.38],true);
      }
    }
    // 笑弧采用连续色带，纵向收放表现发音。
    const curve=new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(-.062,0,0),new THREE.Vector3(0,-.084,0),new THREE.Vector3(.062,0,0)
    );
    const lip=new THREE.TubeGeometry(curve,10,.009,6,false);
    const lipTint=new THREE.Color(cyan);
    const rgb=new Float32Array(lip.attributes.position.count*3);
    for(let i=0;i<rgb.length;i+=3) lipTint.toArray(rgb,i);
    lip.setAttribute('color',new THREE.BufferAttribute(rgb,3));
    smile.add(new THREE.Mesh(lip,diode));
    for(const s of [-1,1]) bead(smile,cyan,[s*.062,0,0],.009,.009,.009,undefined,true);

    // 球形颈轴、肩环、收腰机身和菱形能源徽记。
    bead(hover,ink,[0,.898,0],.136,.121,.124);
    tile(hover,cyan,[0,.9,0],.14,.134,.015,vert,true,.94);
    loft(hover,ivory,origin,[
      [.465,.158,.131],[.513,.212,.167],[.642,.264,.218],
      [.764,.288,.224],[.826,.265,.201],[.853,.199,.142]
    ],.8,20,vert);
    loft(hover,orange,origin,[
      [.785,.286,.223],[.801,.298,.231],[.848,.273,.209],[.874,.197,.16]
    ],.82,20,vert);
    const diamond = [.19,0,PI/4];
    tile(hover,orange,[0,.647,.212],.097,.097,.028,diamond);
    tile(hover,ink,[0,.647,.235],.071,.071,.022,diamond);
    tile(hover,cyan,[0,.647,.255],.042,.042,.01,diamond,true);
    // 后背可见一只深色动力仓和三枚指示灯。
    tile(hover,ink,[0,.65,-.2],.144,.134,.047);
    for(let i=-1;i<=1;i++) tile(hover,i>0?amber:cyan,[0,.65+.048*i,-.249],.078,.011,.004,undefined,true);
    loft(hover,steel,origin,[[.353,.174],[.377,.182],[.445,.162],[.487,.196],[.52,.191]],1,16,vert);
    tile(hover,orange,[0,.455,0],.194,.194,.026,vert,false,.94);
    tile(hover,cyan,[0,.376,0],.184,.184,.011,vert,true,1);
    // 悬停脉冲分成外侧浅蓝喷流和白色内焰，不依赖半透明材质。
    loft(jet,cyan,origin,[
      [-.193,.016,.016,0x088de6],[-.109,.089,.089,0x10d7fa],[-.065,.117],[-.005,.143]
    ],1,12,vert,true);
    for(let i=0;i<4;i++) {
      const a=i*PI/2;
      loft(jet,ice,[sin(a)*.132,-.006,cos(a)*.132],[[-.128,.004],[-.044,.033],[0,.043]],.9,8,[-PI/2+.5,a,0,'YXZ'],true);
    }
    for (const s of [-1,1]) {
      tile(hover,steel,[s*.275,.733,0],.08,.085,.054,across);
      tile(hover,amber,[s*.326,.733,0],.054,.06,.015,across);
      const hand=joint(s<0?'HandL':'HandR',hover,s*.444,.633,.03);
      hands.push(hand);
      tile(hand,orange,[0,.092,0],.094,.081,.046,vert);
      tile(hand,ink,[0,.054,0],.09,.078,.023,vert);
      tile(hand,ivory,origin,.098,.081,.073);
      for(let j=-1;j<=1;j++) {
        const y = j===0 ? -.096 : -.083;
        bead(hand,ivory,[j*.062,y,.009],.034,.061,.058,[0,0,.067*j],false,.66,10);
      }
      bead(hand,pearl,[-s*.093,-.044,.031],.044,.061,.044,[0,0,s*.55]);
      tile(hand,orange,[0,.004,.074],.045,.031,.01,undefined,false,.93,12);
      tile(hand,amber,[0,.003,.084],.024,.015,.004,undefined,true,.96,12);
    }

    for(const [node,batches] of parts) {
      for(const [mat,{p,c,idx}] of batches) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
        g.setAttribute('color',new THREE.Float32BufferAttribute(c,3));
        g.setIndex(idx);
        g.computeVertexNormals();
        const mesh = new THREE.Mesh(g,mat);
        mesh.name = node.name + (mat===diode?'_Light':'_Shell');
        mesh.castShadow = mesh.receiveShadow = mat===surface;
        node.add(mesh);
      }
    }
    parts.clear();
    function animate(t,gesture=0,speak=0) {
      const wave = Math.min(1, Math.max(0, Math.min(gesture,1-gesture)*4.6));
      const raise = wave*wave*(3-2*wave);
      const swing = sin(gesture*PI*7);
      const bob = sin(t*2.75);
      const syllable = speak*(.55+.27*sin(18*t)+.18*sin(27*t));
      hover.position.y=.032*bob+.028*raise;
      hover.rotation.z=.025*sin(t*1.62);
      head.rotation.set(.038*sin(2.75*t-.5)+syllable*.11, .116*sin(t*1.12), .052*sin(t*1.67)-.098*raise);
      antenna.rotation.z=-.39+.066*sin(2.75*t-1.3)+.05*raise*swing;
      const blink=1-.94*Math.pow(Math.max(0,cos(1.82*t+2.23)),140);
      for(const eye of eyes) eye.scale.y=blink*(1-.14*raise);
      smile.scale.set(1+raise*.25-syllable*.31,1+syllable*1.12,1);
      jet.scale.y=1+.125*sin(t*17)+.078*sin(t*23)+.16*bob;
      hands[0].position.y=.633+.033*sin(t*2.75-.8);
      hands[0].rotation.z=-.18+.10*sin(t*1.65);
      hands[1].position.set(.444+.195*raise+.035*raise*swing,.633+.027*sin(t*2.75+.3)+.504*raise,.03+.191*raise);
      hands[1].rotation.z=.18+.09*sin(t*1.65)+raise*(PI-.45+.40*swing);
      hands[1].rotation.y=-.22*raise;
    }
    animate(0);
    return {root,animate};
  };
})(window);
