'use strict';

const { TRI_THRESHOLD } = require('../modelDecimate');

// Match explicit tags first, then the user-facing and source names. Do not
// persist a guess or classify a chair as a building from its bundle name.
const rules = {
  plant:/植物|树|草|花卉|花丛|花坛|花朵|绿植|盆栽|灌木|竹子|蘑菇|南瓜|\b(?:plant|planter|potted|tree|grass|flower|fern|pine|bush|hedge|shrub|petal|leaf|leaves|clover|bamboo|oak|palm|mushroom|pumpkin|vegetation|flora)s?\b/i,
  furniture:/家具|桌|椅|凳|柜|床|沙发|茶几|书架|置物架|讲台|台灯|路灯|餐具|\b(?:furniture|bench(?:es)?|chair|stool|table|desk|cabinet|sofa|couch|bed|shelf|shelves|wardrobe|lamp|bookshelf|bookcase|armchair|dresser|nightstand|ottoman)s?\b/i,
  character:/人物|角色|人像|男生|女生|学生|老师|士兵|战士|军人|红军|儿童|小孩|女孩|男孩|男人|女人|人形|小人|老人|青年|少女|机器人|动漫人物|\b(?:character|actor|avatar|human|npc|man|woman|male|female|soldier|student|kid|girl|boy|people|child|person|robot)s?\b/i,
  building:/建筑|房屋|房子|住宅|商铺|商店|大楼|楼房|楼梯|教学楼|办公楼|产业园|城堡|宫殿|寺庙|屋顶|亭子|高塔|塔楼|围墙|桥梁|工厂|车站|教室|展厅|展馆|大厅|博物馆|体育馆|图书馆|\b(?:building|build|house|home|shop|store|villa|castle|tower|village|apartment|cottage|hut|office|structure|structural|temple|roof|wall|door|window|bridge|station|school|porch|church|architecture|fortress|fence|barn|watchtower|gate|hall|chapel|windmill)s?\b/i
};
const labels={building:'建筑',furniture:'家具',plant:'植物',character:'人物',other:'其他'};
const states=['light','lod','heavy','optimize','decimated','unknown','unsupported','missing','empty'];

function classify(row) {
  for (const label of [row.category,row.tags,row.auto_tags,row.display_name,row.file_name]) {
    if (!label) continue;
    const text=String(label).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_0-9]/g,' ');
    for (const [category,rx] of Object.entries(rules)) if (rx.test(text)) return category;
  }
  return 'other';
}

function status(row) {
  if (row.no_mesh) return 'empty';
  if (row.missing || !row.faces) return 'unknown';
  if (row.is_decimated) return 'decimated';
  if (row.faces < TRI_THRESHOLD) return 'light';
  if (row.has_lod) return 'lod';
  // Prioritize repeated static geometry. A high triangle count alone is not
  // sufficient reason to replace an animated or skinned original everywhere.
  if (row.can_decimate && row.usage_count >= 2 && !row.animations && !row.skins) return 'optimize';
  return 'heavy';
}

function prepare(row, query) {
  const library_category=classify(row);
  if (query && ![row.display_name,row.file_name,row.path,row.saved_file_name,
    row.category,row.tags,row.auto_tags,row.description,library_category,labels[library_category],row.id]
    .some(v=>v!=null && String(v).toLowerCase().includes(query))) return null;
  return {...row,library_category};
}

const names=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
function pageOf(rows, input) {
  const categories={all:0};
  for (const key of Object.keys(labels)) categories[key]=0;
  const performance={all:0};
  for (const key of states) performance[key]=0;
  const matching = [];
  for (const row of rows) {
    row.performance=status(row);
    const categoryMatch=!input.category || input.category==='all' || input.category===row.library_category;
    const flags=[row.missing?'missing':row.performance];
    if (!row.supports_decimation) flags.push('unsupported');
    if (row.has_lod && row.performance!=='lod' && !row.missing) flags.push('lod');
    const stateMatch=!input.performance || input.performance==='all' || flags.includes(input.performance);
    if (categoryMatch) {
      performance.all++;
      for(const flag of flags) performance[flag]++;
    }
    if (stateMatch) {
      categories.all++;
      categories[row.library_category]++;
      if (categoryMatch) matching.push(row);
    }
  }
  // Input is in descending upload order. Stable sorts preserve that tiebreak.
  if (input.sort==='name') matching.sort((a,b)=>names.compare(a.display_name||a.file_name,b.display_name||b.file_name));
  if (input.sort==='faces') matching.sort((a,b)=>(b.faces||0)-(a.faces||0));
  if (input.sort==='usage') matching.sort((a,b)=>b.usage_count-a.usage_count);
  // Keep broken links discoverable without crowding out usable assets.
  matching.sort((a,b)=>Number(!!(a.missing||a.no_mesh))-Number(!!(b.missing||b.no_mesh)));
  const total=matching.length;
  const pageSize=Math.max(1,Math.min(100,parseInt(input.pageSize,10)||24));
  const page=Math.max(1,Math.min(Math.ceil(total/pageSize),parseInt(input.page,10)||1));
  return {
    success:true, total,page,pageSize, counts:{categories,performance},
    models:matching.slice((page-1)*pageSize,page*pageSize)
  };
}
module.exports={prepare,pageOf,status,classify};
