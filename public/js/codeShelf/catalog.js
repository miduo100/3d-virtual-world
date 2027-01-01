(() => {
  'use strict';
  const api=window.CodeShelf ||= {};
  const categories={
    all:['全部','All'],building:['建筑','Buildings'],effect:['特效','Effects'],
    plant:['植物','Plants'],prop:['道具','Props'],other:['其他','Other']
  };
  const rules={
    plant:/树|植物|花草|草地|森林|盆栽|灌木|tree|plant|grass|flower/i,
    effect:/光柱|灯光|流光|箭头|特效|灯|飞线|云|粒子|烟火|烟花|火焰|particle|spark|effect|cloud|arrow|shader|glow/i,
    building:/小区|城堡|楼|建筑|房|宫殿|展厅|亭|桥|住宅|商铺|castle|house|building|tower|palace/i,
    prop:/展台|自行车|桌|椅|汽车|道具|家具|装饰|道具|bike|chair|prop|stand|car\b/i
  };
  function group(row){
    for(const tag of row.tags||[]){
      const key=Object.keys(categories).find(k=>k!=='all'&&categories[k][0]===tag);
      if(key)return key;
    }
    for(const term of [row.name,...(row.tags||[]),row.description]){
      if(!term)continue;
      const key=Object.keys(rules).find(k=>rules[k].test(term));
      if(key)return key;
    }
    return 'other';
  }
  const version=b=>'2|'+String(b.updated_at||b.created_at||'');
  const valid=(row,data)=>data?.version===version(row)?data:null;
  const memory=new Map();
  let db;
  async function access(id,entry){
    if(!entry&&memory.has(id))return memory.get(id);
    if(entry)memory.set(id,entry);
    try{
      db ||= new Promise(resolve=>{
        const req=indexedDB.open('editor-threejs-previews',1);
        req.onupgradeneeded=()=>req.result.createObjectStore('previews');
        req.onerror=req.onblocked=()=>resolve(null);
        req.onsuccess=()=>resolve(req.result);
      });
      const cache=await db;
      if(!cache)return null;
      return await new Promise(resolve=>{
        const store=cache.transaction('previews',entry?'readwrite':'readonly').objectStore('previews');
        const req=entry?store.put(entry,id):store.get(id);
        req.onsuccess=()=>resolve(req.result);
        req.onerror=()=>resolve(null);
      });
    }catch{return null}
  }
  async function save(row,data){
    const entry={...data,version:version(row)};
    await access(row.id,entry);
    return entry;
  }
  // Page over metadata only. Script bodies are requested explicitly on preview, edit or placement.
  async function load(signal){
    const records=new Map();
    for(let offset=0;;){
      const res=await fetch('/api/threejs-blocks?limit=100&offset='+offset,{signal,cache:'no-store'});
      if(!res.ok)throw Error('HTTP '+res.status);
      const batch=await res.json();
      if(!batch.success||!Array.isArray(batch.blocks))throw Error(batch.error||'Invalid response');
      for(const b of batch.blocks)records.set(b.id,b);
      offset+=batch.blocks.length;
      if(!batch.blocks.length||offset>=batch.total)break;
    }
    return Promise.all(Array.from(records.values(),async b=>{
      b.category=group(b);
      b.stats=valid(b,await access(b.id));
      return b;
    }));
  }
  function motion(b){
    return b.stats?.animated ?? (b.motion_hint||/动态|动画|animated/i.test([b.description,...(b.tags||[])].join(' ')));
  }
  function filter(rows,state){
    const q=state.q.trim().toLowerCase();
    const counts=Object.fromEntries(Object.keys(categories).map(k=>[k,0]));
    const items=rows.filter(b=>{
      if(state.type==='untested'&&b.stats)return false;
      if(state.type==='motion'&&!motion(b)||state.type==='static'&&motion(b))return false;
      if(q&&![b.name,b.description,...(b.tags||[]),...categories[b.category]].some(x=>String(x||'').toLowerCase().includes(q)))return false;
      counts.all++;
      counts[b.category]++;
      return state.category==='all'||b.category===state.category;
    });
    if(state.sort==='name')items.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
    if(state.sort==='updated')items.sort((a,b)=>new Date(b.updated_at)-new Date(a.updated_at));
    if(state.sort==='faces')items.sort((a,b)=>(b.stats?.faces??-1)-(a.stats?.faces??-1));
    return {items,counts};
  }
  api.category=b=>categories[group(b)][0];
  api.catalog={load,save,valid,filter,group,motion,categories};
})();
