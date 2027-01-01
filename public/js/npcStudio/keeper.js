// 原创馆员「栗页」。+Z 正面，脚底为原点。每个活动关节仅提交一份顶点色网格。
(function (global) {
  'use strict';
  global.GenesisKeeper = function (THREE) {
    const { PI, sin, cos } = Math;
    const side = [-1, 1], root = new THREE.Group();
    root.name = 'Chestnut · Owl Librarian';
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: .83, metalness: .03, flatShading: true
    });
    const blocks = new Map();
    function joint(parent, name, x=0, y=0, z=0) {
      const g = new THREE.Group();
      g.name = name;
      g.position.set(x,y,z);
      parent.add(g);
      blocks.set(g, { vertices:[], colors:[] });
      return g;
    }
    // 将零件烘入其父关节的局部空间，保留棱面。输入几何体均由本文件生成。
    function part(parent, geo, tint, x,y,z, rx=0,ry=0,rz=0) {
      const { vertices,colors } = blocks.get(parent);
      const color = new THREE.Color(tint);
      geo.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x,y,z);
      const pos = geo.attributes.position, index = geo.index;
      for(let i=0,n=index ? index.count : pos.count; i<n; i++) {
        const v = index ? index.getX(i) : i;
        vertices.push(pos.getX(v),pos.getY(v),pos.getZ(v));
        colors.push(color.r,color.g,color.b);
      }
      geo.dispose();
    }
    function oval(g,c,x,y,z,w,h,d,rx=0,ry=0,rz=0,n=12) {
      part(g,new THREE.SphereGeometry(1,n,Math.max(5,n/2)).scale(w,h,d),c,x,y,z,rx,ry,rz);
    }
    function tile(g,c,x,y,z,w,h,d,rz=0) {
      part(g,new THREE.BoxGeometry(w,h,d),c,x,y,z,0,0,rz);
    }
    function ring(g,c,x,y,z,r,t,n=24) {
      part(g,new THREE.TorusGeometry(r,t,6,n),c,x,y,z);
    }
    // 各层为 [局部高度、横向半径、纵向半径、横移、纵移]，逐层收边。
    function loft(g,c,x,y,z,rows,n=14,rz=0) {
      const p=[], ids=[];
      for(let j=0;j<rows.length;j++) {
        const [h,w,d,dx=0,dz=0]=rows[j];
        for(let k=0;k<n;k++) {
          const a=2*PI*k/n, i=j*n+k, q=j*n+(k+1)%n;
          p.push(dx+w*sin(a),h,dz+d*cos(a));
          if(j) ids.push(i-n,q-n,q, i-n,q,i);
        }
      }
      const end=n*(rows.length-1);
      for(let k=2;k<n;k++) ids.push(0,k,k-1, end,end+k-1,end+k);
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
      geo.setIndex(ids);
      part(g,geo,c,x,y,z,0,0,rz);
    }

    const cocoa=0x582839, chestnut=0x98462c, caramel=0xcc6836, buff=0xf79b4b,
      vanilla=0xffedc1, linen=0xffd895, ink=0x21182a, iris=0xf5901d,
      gold=0xffc347, bronze=0xb15421, navy=0x113546, teal=0x006678,
      lagoon=0x06a49e, turquoise=0x56f8d4, wine=0x76233b, red=0xc13d3c;
    const base=joint(root,'Talons'), body=joint(root,'Mantle'), head=joint(body,'Head',0,1.156,0);
    const bill=joint(head,'Lower beak',0,-.098,.403);
    const eyes=[],wings=[],brows=[];

    // 三趾足和短扇尾。
    for(const s of side) {
      oval(base,bronze,.158*s,.126,.035,.077,.09,.085);
      for(let i=-1;i<=1;i++) {
        oval(base,0xf89726,.165*s+.062*i,.064,.126,.052,.064,.143-.028*Math.abs(i),0,i*.18,0,10);
        oval(base,0xffcb53,.165*s+.078*i,.047,.237-.026*Math.abs(i),.036,.035,.048,0,i*.18,0,8);
      }
    }
    for(const s of [-1,0,1]) {
      oval(body,cocoa,.105*s,.288,-.302,.11,.216,.07,.68,0,.29*s);
      oval(body,caramel,.116*s,.236,-.348,.076,.12,.037,.68,0,.29*s);
    }
    loft(body,chestnut,0,0,0,[
      [.111,.178,.165],[.17,.292,.236],[.345,.382,.331],[.57,.375,.328],
      [.735,.339,.311],[.895,.241,.221]
    ],18);
    oval(body,linen,0,.425,.14,.308,.313,.214,0,0,0,16);
    for(const s of side) for(let j=0;j<2;j++) {
      oval(body,caramel,s*(.075+.103*j),.261+.042*j,.313-.032*j,.022,.05,.012,0,0,-s*.43,8);
    }
    // 后摆与金边肩巾。前襟有镶蓝绿宝石的领扣。
    loft(body,navy,0,0,-.127,[[.205,.328,.29],[.229,.366,.311],[.681,.394,.303],[.822,.294,.218]],18);
    loft(body,teal,0,0,-.128,[[.251,.369,.314],[.65,.397,.305],[.829,.302,.224]],18);
    loft(body,gold,0,0,-.126,[[.232,.367,.312],[.252,.372,.315]],18);
    loft(body,teal,0,0,0,[[.633,.306,.302],[.684,.41,.346],[.787,.417,.355],[.883,.331,.307]],18);
    loft(body,lagoon,0,0,0,[[.724,.414,.357],[.78,.436,.362],[.844,.397,.33]],18);
    loft(body,gold,0,0,0,[[.681,.41,.348],[.704,.418,.352]],18);
    tile(body,bronze,0,.731,.362,.132,.132,.033,PI/4);
    tile(body,gold,0,.735,.38,.119,.119,.025,PI/4);
    tile(body,teal,0,.735,.397,.085,.085,.016,PI/4);
    part(body,new THREE.OctahedronGeometry(.051),turquoise,0,.735,.411);
    // 斗篷上的星图绣章。绣线贴合衣摆曲率，背面也能辨认馆员。
    tile(body,navy,0,.461,-.439,.193,.193,.013,PI/4);
    tile(body,gold,0,.461,-.449,.164,.164,.01,PI/4);
    tile(body,teal,0,.461,-.457,.137,.137,.009,PI/4);
    part(body,new THREE.OctahedronGeometry(1).scale(.034,.082,.014),vanilla,0,.461,-.465);
    part(body,new THREE.OctahedronGeometry(1).scale(.068,.021,.014),vanilla,0,.461,-.465);
    for(const s of side) {
      part(body,new THREE.OctahedronGeometry(1).scale(.024,.039,.014),gold,.181*s,.461,-.396);
      part(body,new THREE.OctahedronGeometry(1).scale(.012,.02,.011),vanilla,.235*s,.461,-.36);
    }

    for(const s of side) {
      const wing=joint(body,s>0?'Greeting wing':'Book wing',.345*s,.673,.052);
      wings.push(wing);
      // 展翼时层叠的飞羽随肩关节一起摆动。
      oval(wing,cocoa,.036*s,-.136,.127,.132,.247,.131,-.79,0,0,14);
      for(let i=-1;i<=1;i++) {
        oval(wing,i===0?caramel:chestnut,(.046+i*.051)*s,-.188,.216-i*.034,
          .068,.228-Math.abs(i)*.022,.084,-.78-i*.11,0,-.17*s,10);
      }
      oval(wing,caramel,.068*s,-.063,.077,.114,.152,.135,-.87);
      for(let i=-1;i<=1;i++) {
        oval(wing,buff,.166*s,-.076+.046*i,.109+.065*i,.015,.058,.029,-.78,0,0,8);
      }
    }

    // 厚封皮、书脊、金色护角和菱形星章。展开后两页绕同一书脊转动。
    const book=joint(body,'Atlas',0,.428,.557);
    const covers=[];
    tile(book,wine,0,0,.003,.052,.361,.075);
    for(const h of [-.143,-.11,.11,.143]) tile(book,gold,0,h,.007,.059,.016,.079);
    for(const s of side) {
      const leaf=joint(book,s<0?'Front cover':'Back cover');
      covers.push(leaf);
      tile(leaf,vanilla,s*.173,0,-.045,.329,.323,.066);
      tile(leaf,linen,s*.174,0,-.049,.33,.326,.011);
      tile(leaf,wine,s*.18,0,0,.36,.359,.038);
      tile(leaf,red,s*.18,0,.019,.337,.333,.011);
      tile(leaf,wine,s*.183,0,.026,.255,.259,.009);
      for(const f of side) {
        tile(leaf,gold,s*.182,f*.13,.033,.266,.009,.009);
        tile(leaf,gold,s*(.182+f*.129),0,.033,.008,.265,.009);
        tile(leaf,gold,s*.333,f*.154,.024,.05,.046,.027);
        tile(leaf,gold,s*.312,f*.13,.04,.035,.035,.009,PI/4);
      }
      tile(leaf,gold,s*.18,0,.037,.103,.103,.012,PI/4);
      tile(leaf,wine,s*.18,0,.046,.076,.076,.01,PI/4);
      part(leaf,new THREE.OctahedronGeometry(.042).scale(.72,1,.54),vanilla,s*.18,0,.057);
    }
    tile(covers[0],turquoise,-.102,-.199,-.048,.05,.094,.009);

    // 头顶、耳簇、奶油色眼盘。眼睛与眼镜分离以便独立眨眼。
    loft(head,chestnut,0,0,0,[
      [-.332,.183,.166],[-.292,.337,.257],[-.205,.452,.329],[-.071,.502,.368],
      [.096,.491,.369],[.23,.432,.331],[.324,.317,.252],[.366,.146,.136]
    ],20);
    for(const s of side) {
      loft(head,cocoa,.323*s,.172,-.032,[
        [-.07,.117,.14],[.057,.134,.129,.032*s],[.202,.083,.075,.082*s,-.028],
        [.327,.007,.012,.149*s,-.038]
      ],10);
      loft(head,buff,.34*s,.174,.044,[
        [.02,.081,.102],[.14,.058,.058,.044*s,-.007],[.243,.006,.009,.094*s,-.028]
      ],8);
      oval(head,caramel,.216*s,-.015,.252,.258,.282,.123,0,s*.24,-s*.15,16);
      oval(head,vanilla,.203*s,-.029,.274,.244,.263,.124,0,s*.21,-s*.15,18);
      for(let j=0;j<3;j++){
        oval(head,buff,s*(.294+j*.032),-.161+.015*j,.382-j*.012,.012,.028,.01,0,0,-.36,8);
      }
      const eye=joint(head,s<0?'Left eye':'Right eye',s*.201,.011,.391);
      eyes.push(eye);
      oval(eye,cocoa,0,0,0,.139,.145,.037,0,0,0,18);
      oval(eye,iris,0,-.004,.011,.129,.133,.039,0,0,0,18);
      oval(eye,ink,-.009*s,.008,.031,.102,.114,.034,0,0,0,20);
      oval(eye,0xfffefa,-.04,.053,.064,.033,.038,.012);
      oval(eye,0xffdb94,.037,-.03,.064,.013,.015,.007,0,0,0,8);
      ring(head,bronze,.201*s,.009,.41,.17,.02);
      ring(head,gold,.201*s,.011,.421,.17,.014);
      oval(head,gold,s*.385,.022,.402,.021,.028,.031);
      oval(head,bronze,s*.416,.028,.268,.014,.016,.153,0,-.24*s,0,8);
      const brow=joint(head,s<0?'Left brow':'Right brow',.209*s,.21,.343);
      brows.push(brow);
      oval(brow,cocoa,0,0,0,.141,.034,.046,0,.2*s,-.071*s,12);
      oval(brow,linen,.008*s,.011,.022,.134,.021,.039,0,.2*s,-.071*s,12);
    }
    // 三片额羽与短喙。
    for(const s of [-1,0,1]) {
      oval(head,s===0?linen:buff,s*.061,.247+.018*Math.abs(s),.322-.012*Math.abs(s),
        .022,.06,.015,-.43,0,-s*.42,8);
    }
    tile(head,gold,0,.037,.415,.072,.018,.023);
    loft(bill,0xe77523,0,0,0,[[-.079,.018,.012,0,.01],[-.013,.059,.049],[0,.047,.055]],8);
    loft(head,gold,0,0,.421,[[-.146,.009,.014,0,.042],[-.084,.073,.078],[-.014,.035,.036,0,-.014]],8);

    for(const [g,{vertices,colors}] of blocks) {
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
      geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
      geo.computeVertexNormals();
      const mesh=new THREE.Mesh(geo,material);
      mesh.name=g.name+' · facets';
      mesh.castShadow=mesh.receiveShadow=true;
      g.add(mesh);
    }
    blocks.clear();

    function animate(t=0,gesture=0,speak=0) {
      const breath=sin(2.17*t), hello=sin(PI*gesture)**2;
      const glance=Math.max(0,cos(1.04*t+2.31))**5 * (1-hello)*(1-speak);
      const flap=hello*sin(6*PI*gesture), syllable=speak*(.52+.48*sin(t*17));
      const blink=Math.max(0,cos(1.82*t+2.7))**180;
      body.position.y=.008*breath+.022*hello;
      head.rotation.set(.031+.032*breath+.174*glance+.1*syllable-.055*hello,
        .086*sin(.94*t)-.142*hello,.045*cos(1.29*t)+.12*hello+.049*flap,'YXZ');
      for(const eye of eyes) eye.scale.y=1-.95*blink;
      for(const brow of brows) brow.position.y=.21+.018*hello+.009*syllable;
      bill.rotation.x=-.45*syllable;
      bill.position.y=-.098-.033*syllable;
      book.rotation.set(.355+.024*breath+.144*glance,.074*hello,.045*hello);
      book.position.y=.428+.012*glance-.031*hello;
      covers[0].rotation.y=-.494-.037*glance;
      covers[1].rotation.y=.494+.036*glance;
      wings[0].rotation.x=-.036*glance;
      wings[1].rotation.set(-.04*glance,1.19*hello,1.58*hello+.25*flap,'ZXY');
    }
    animate();
    return { root, animate };
  };
})(window);
