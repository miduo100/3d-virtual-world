/* 主世界与预览使用相同的角色 ID。所有造型均由本地代码创建。 */
(function(host){
  'use strict';
  const list=[
    ['guide','铃禾','旅行向导','#f7e3ae','#995224','提着小挎包的向导。靠近时她会歪一下头，举起手和你打招呼。'],
    ['sage','青岚','山居长老','#c5e8dc','#205f5e','手杖里悬着一块青玉。向他问路时，他会点头，慢慢抬起手。'],
    ['bot','浮光','服务机器人','#cfe6fa','#285581','总在半空等候的小助手。喜欢用亮起的眼睛回应来访者。'],
    ['smith','赤陶','工坊铁匠','#f4cfb6','#873e2c','刚从炉边离开的铁匠。戴着护目镜，手里还握着短柄锻锤。'],
    ['keeper','卷卷','图书管理员','#eeddb8','#82501c','抱着书的猫头鹰。听见动静时，会从镜片后面看向你。'],
    ['guard','星翎','城门守卫','#dddaf5','#4d487f','身披银甲，左手持盾。遇到旅人时，会抬起右手致意。']
  ].map(([id,name,role,tint,ink,bio])=>Object.freeze({id,name,role,tint,ink,bio}));
  function create(THREE,id){
    if(!list.some(p=>p.id===id))throw Error('Unknown NPC '+id);
    if(id==='bot')return host.GenesisBot(THREE);
    if(id==='keeper')return host.GenesisKeeper(THREE);
    return host.GenesisPerson(THREE,id);
  }
  host.NpcStudio=Object.freeze({list:Object.freeze(list),create});
})(window);

