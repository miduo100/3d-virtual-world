'use strict';

// One local session with temporary tables only. No stored credentials, live grants or model calls.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {Client} = require('pg');

test('MCP translation batches, personal inventory and public glossary',async t=>{
  const root = path.join(__dirname,'..');
  const config = require('dotenv').parse(fs.readFileSync(path.join(root,'.env')));
  assert.ok(['localhost','127.0.0.1','::1'].includes(config.DB_HOST));
  assert.equal(config.DB_NAME,({'3010':'genesis_aigame','3002':'virtual_world'})[config.PORT]);
  const client = new Client({host:config.DB_HOST,port:config.DB_PORT,user:config.DB_USER,password:config.DB_PASSWORD,database:config.DB_NAME});
  await client.connect();
  const query = client.query.bind(client);
  try {
    await query('SET search_path TO pg_temp,pg_catalog');
    await query('CREATE TEMP TABLE admin_users (id int primary key, is_active boolean); INSERT INTO admin_users VALUES(1,true)');
    for (const file of ['add_localization.sql','add_mcp_admin.sql']) {
      const sql = fs.readFileSync(path.join(root,'database/migrations',file),'utf8').split('-- Capture changes')[0];
      await query(sql.replaceAll('CREATE TABLE IF NOT EXISTS','CREATE TEMP TABLE IF NOT EXISTS'));
    }
    await query(`
      CREATE TEMP TABLE character_templates(id int,name text,description text,is_active boolean,access_level text);
      INSERT INTO character_templates VALUES(1,'小店主','Shop keeper',true,'public'),(2,'私有模板',null,true,'admin');
      CREATE TEMP TABLE template_skills(template_id int,skill_name text);
      INSERT INTO template_skills VALUES(1,'治疗');
      CREATE TEMP TABLE animation_library(name text,label text,description text,is_active boolean);
      INSERT INTO animation_library VALUES('挥砍','挥砍',null,true),('Slide','Slide',null,true),('停用动作',null,null,false);
      CREATE TEMP TABLE weapons(id int,name text,is_active boolean);
      INSERT INTO weapons VALUES(1,'星剑',true);
      CREATE TEMP TABLE weapon_skills(weapon_id int,skill_name text);
      INSERT INTO weapon_skills VALUES(1,'Spark');
      CREATE TEMP TABLE pet_profiles(id uuid,name text,message text,appearance text,status text,hidden boolean,origin_pet_id uuid);
      INSERT INTO pet_profiles VALUES
        (gen_random_uuid(),'奶糖','等你回来','A white kitten','ready',false,null),
        (gen_random_uuid(),'奶糖','等你回来',null,'building',false,null),
        (gen_random_uuid(),'待审宠物',null,null,'pending',false,null),
        (gen_random_uuid(),'隐身宠物',null,null,'ready',true,null),
        (gen_random_uuid(),'离线访客',null,null,'ready',false,gen_random_uuid());
      CREATE TEMP TABLE reward_pools(id int,pool_name text,description text);
      INSERT INTO reward_pools VALUES(1,'节日礼包','Internal notes'),(2,'remote_rewards','Remote');
      CREATE TEMP TABLE reward_codes(id int,pool_id int,reward_name text,reward_desc text,code text,platform_url text,expires_at date);
      INSERT INTO reward_codes VALUES
        (1,1,'礼券','Use at checkout','PRIVATE123','https://example.org/',null),
        (2,1,'礼券','Use at checkout','PRIVATE124',null,null),
        (3,1,'礼券','Code PRIVATE125','PRIVATE125',null,null),
        (4,1,'礼券','Open https://example.org/','PRIVATE126',null,null),
        (5,2,'远程奖励','外部说明','PRIVATE127',null,null);
      CREATE TEMP TABLE player_inventory(id int,code_id int,user_id int,is_used boolean,acquired_at timestamp,used_at timestamp);
      INSERT INTO player_inventory VALUES(10,1,1,false,now(),null);
      CREATE TEMP TABLE scene_apps(app_id int,enabled boolean);
      INSERT INTO scene_apps VALUES(1,true);
      CREATE TEMP TABLE scene_reward_rules(app_id int,title text,desc_text text,enabled boolean);
      INSERT INTO scene_reward_rules VALUES(1,'Cliff gift','Collect {n}',true);
      CREATE TEMP TABLE world_pickup_rules(name text);
      INSERT INTO world_pickup_rules VALUES('周末发放');
      CREATE TEMP TABLE world_tasks(world_id text,status text,visibility text,source_template text,origin text,reward jsonb);
      INSERT INTO world_tasks VALUES('site','published','human_only','admin_route_v1','human','{"label":"路线礼包"}'),
        ('other','published','public',null,null,'{"label":"异站礼包"}');
      INSERT INTO mcp_admin_settings(site,enabled) VALUES('test',true)`);
    process.env.ADMIN_JWT_SECRET = randomUUID();
    require.cache[require.resolve('../src/database/db')] = {exports:{query,pool:{connect:async()=>({query,release(){}})}}};
    const {invoke,confirmTool} = require('../src/routes/mcpAdmin/approvals');
    const {tools} = require('../src/routes/mcpAdmin/translations');
    const {entries,inventorySelect} = require('../src/services/displayTranslations');
    const registry = new Map([...tools,...require('../src/routes/mcpAdmin/catalog'),confirmTool].map(t=>[t.name,t]));
    const auth = {site:'test',worldId:'site',adminId:1,tokenId:randomUUID(),mode:'chat',
      scopes:['system','library','economy'],allowWrite:true};
    const addGrant = grant=>query(`INSERT INTO mcp_admin_tokens(id,site,admin_id,name,prefix,token_hash,scopes,mode,allow_write,expires_at)
      VALUES($1,'test',1,'test','test',$2,$3,'chat',true,now()+interval '1 hour')`,[grant.tokenId,randomUUID(),grant.scopes]);
    await addGrant(auth);
    const call = (name,args={},grant=auth)=>invoke(registry.get(name),args,grant,registry);
    const scan = (args,grant)=>call('admin_translation_scan',args,grant);
    const batch = (entries,options={},grant)=>call('admin_translate_batch',{entries,...options},grant);
    const confirm = ({id,confirmationCode},decision='confirm',grant)=>call('admin_confirm_change',{id,confirmationCode,decision},grant);
    const pairs = [
      ['character','小店主','Shop Owner'],['action','Slide','滑行'],['weapon','星剑','Star Sword'],
      ['pet','奶糖','Toffee'],['pet','等你回来','Waiting for you'],['pet','A white kitten','一只白猫'],
      ['reward','礼券','Voucher'],['rewardDetail','Use at checkout','结账时使用'],['rewardPool','节日礼包','Holiday gifts']
    ].map(([kind,original,translation])=>({kind,original,translation}));
    await t.test('scans deduplicated fields in both directions, respecting scope and visibility',async()=>{
      const all = await scan();
      assert.doesNotMatch(JSON.stringify(all),/PRIVATE|https:|待审宠物|隐身宠物|离线访客|私有模板|停用动作|异站礼包|远程奖励|挥砍/);
      assert.ok(all.items.some(i=>i.original==='路线礼包'));
      assert.equal(all.items.find(i=>i.original==='奶糖').occurrences,2);
      assert.equal(all.items.find(i=>i.original==='Slide').targetLocale,'zh-CN');
      assert.equal(all.items.find(i=>i.original==='星剑').targetLocale,'en-US');
      assert.equal(all.coverage.find(c=>c.kind==='rewardDetail').skipped,2);
      assert.equal((await scan({limit:2})).nextOffset,2);
      assert.equal((await scan({kinds:['action'],missingOnly:false})).items.find(i=>i.original==='挥砍').status,'builtin');
      const limited = {...auth,scopes:['system','library']};
      assert.ok(!(await scan({},limited)).items.some(i=>i.kind.startsWith('reward')));
      await assert.rejects(scan({kinds:['rewardDetail']},limited),{code:'DENIED'});
      await assert.rejects(batch(pairs,{},limited),{code:'DENIED'});
      await assert.rejects(batch(pairs,{}, {...auth,allowWrite:false}),{code:'DENIED'});
      await assert.rejects(batch([pairs[0],pairs[0]]),{code:'INVALID_ARGUMENT'});
      await assert.rejects(batch([{kind:'reward',original:'Collect {n}',translation:'收集'}]),{code:'INVALID_ARGUMENT'});
      await assert.rejects(batch([{...pairs[0],translation:'<b>html</b>'}]),{code:'INVALID_ARGUMENT'});
      await assert.rejects(batch([{...pairs[0],original:'私有模板'}]),{code:'STALE_PREVIEW'});
    });
    await t.test('preview, cancellation, stale input and atomic approval',async()=>{
      const preview = await batch(pairs,{previewOnly:true});
      assert.equal(preview.status,'preview');
      assert.equal(preview.preview.changes.length,pairs.length);
      assert.equal((await confirm(await batch(pairs),'cancel')).status,'cancelled');
      const stale = await batch(pairs);
      await query("UPDATE pet_profiles SET hidden=true WHERE name='奶糖'");
      assert.equal((await confirm(stale)).status,'failed');
      assert.deepEqual(await entries(query,true),[]);
      await query("UPDATE pet_profiles SET hidden=false WHERE name='奶糖'");
      const ticket = await batch(pairs);
      assert.equal(ticket.status,'pending');
      assert.deepEqual(await entries(query,true),[]);
      const saved = await confirm(ticket);
      assert.equal(saved.status,'approved',JSON.stringify(saved.result));
      assert.equal(saved.result.saved,pairs.length);
      await assert.rejects(batch(pairs),{code:'TRANSLATION_EXISTS'});
      const edit = await batch([{...pairs[0],translation:'Shopkeeper'}],{replaceExisting:true});
      await query("UPDATE display_translations SET translation='Manual' WHERE kind='character'");
      assert.equal((await confirm(edit)).status,'failed');
      assert.equal((await query("SELECT translation FROM display_translations WHERE kind='character'")).rows[0].translation,'Manual');
      assert.equal((await scan({kinds:['pet']})).items.length,0);
    });
    await t.test('no delivery of private details, retired pets or redeemable values to public clients',async()=>{
      const visible = await entries(query);
      assert.equal(visible.find(i=>i.original==='Slide').sourceLocale,'en-US');
      assert.equal(visible.find(i=>i.original==='奶糖').translation,'Toffee');
      assert.doesNotMatch(JSON.stringify(visible),/Use at checkout|节日礼包|PRIVATE/);
      assert.equal((await entries(query,true)).length,pairs.length);
      const general = await call('admin_system_catalog',{collection:'translations'});
      assert.doesNotMatch(JSON.stringify(general),/Use at checkout|节日礼包|奶糖/);
      assert.equal((await query(inventorySelect,[2])).rowCount,0);
      const [item] = (await query(inventorySelect,[1])).rows;
      assert.equal(item.reward_desc_i18n.translation,'结账时使用');
      assert.equal(item.reward_desc,'Use at checkout');
      assert.equal(item.code,'PRIVATE123');
      assert.equal(item.platform_url,'https://example.org/');
      await query("UPDATE pet_profiles SET hidden=true WHERE name='奶糖'");
      assert.ok(!(await entries(query)).some(e=>e.kind==='pet'));
    });

    const operator = {...auth,tokenId:randomUUID(),scopes:['system','federation','library']};
    await addGrant(operator);
    const [north,south,west,locked] = Array.from({length:4},()=>randomUUID());
    await query(`CREATE TEMP TABLE portals(
      id uuid PRIMARY KEY, name text, description text, source_locale text,
      translations jsonb DEFAULT '{}', updated_at timestamp DEFAULT now(),
      is_active boolean DEFAULT true, show_in_list boolean DEFAULT true, portal_type text DEFAULT 'local',
      position jsonb DEFAULT '{"x":1,"z":3}', target_position jsonb DEFAULT '{"x":-2,"z":8}', target_scene_slug text)`);
    await query(`INSERT INTO portals(id,name,description,source_locale,translations,portal_type,target_scene_slug) VALUES
      ($1,'城门','通往集市','zh-CN','{}','scene','market'),
      ($2,'城门',null,'zh-CN','{}','local',null),
      ($3,'West Gate','Visit the lake','en-US','{"zh-CN":{"name":"西门","locked":false}}','remote',null),
      ($4,'东门',null,'zh-CN','{"en-US":{"name":"East Gate","locked":true}}','local',null)`,
    [north,south,west,locked]);
    const portals = (options={})=>scan({kinds:['portal'],...options},operator);
    const readPortal = async id=>(await query('SELECT * FROM portals WHERE id=$1',[id])).rows[0];
    const gateName = {kind:'portal',portalId:north,field:'name',sourceLocale:'zh-CN',original:'城门',translation:'Market Gate'};
    const gateInfo = {...gateName,field:'description',original:'通往集市',translation:'To the market'};
    const lakeInfo = {...gateInfo,portalId:west,sourceLocale:'en-US',original:'Visit the lake',translation:'去湖边看看'};
    const skill = {kind:'character',original:'治疗',translation:'Heal'};
    await t.test('portal scans require both permissions and separate identical names by portal and field',async()=>{
      await assert.rejects(scan({kinds:['portal']}),{code:'DENIED'});
      await assert.rejects(scan({kinds:['portal']},{...operator,scopes:['federation']}),{code:'DENIED'});
      await assert.rejects(batch([gateName]),{code:'DENIED'});
      assert.ok(!(await scan()).coverage.some(c=>c.kind==='portal'));
      assert.ok((await scan({},operator)).coverage.some(c=>c.kind==='portal'));
      const {items,coverage} = await portals();
      assert.equal(coverage[0].missing,4);
      assert.deepEqual(items.filter(i=>i.original==='城门').map(i=>i.portalId).sort(),[north,south].sort());
      assert.equal(items.find(i=>i.portalId===north && i.field==='description').targetLocale,'en-US');
      assert.equal(items.find(i=>i.portalId===west).targetLocale,'zh-CN');
      const page1 = await portals({limit:2});
      const page2 = await portals({limit:2,offset:page1.nextOffset});
      assert.deepEqual([...page1.items,...page2.items],items);
      assert.equal(page2.nextOffset,null);
      const mixed = {kinds:['portal','character']};
      const first = await scan({...mixed,limit:3},operator);
      const last = await scan({...mixed,limit:3,offset:first.nextOffset},operator);
      assert.deepEqual([...first.items,...last.items],(await scan(mixed,operator)).items);
      assert.equal(last.nextOffset,null);
      const complete = await portals({missingOnly:false});
      assert.equal(complete.items.find(i=>i.portalId===locked).status,'published');
      assert.equal(complete.items.find(i=>i.portalId===locked).translation,'East Gate');
      const editLocked = {...gateName,portalId:locked,original:'东门',translation:'Eastern Gate'};
      await assert.rejects(batch([editLocked],{replaceExisting:true},operator),{code:'TRANSLATION_LOCKED'});
      assert.deepEqual((await readPortal(locked)).translations,{'en-US':{name:'East Gate',locked:true}});
      await assert.rejects(batch([gateName,gateName],{},operator),{code:'INVALID_ARGUMENT'});
      await assert.rejects(batch([{...gateName,field:'target_scene_slug'}],{},operator),{code:'INVALID_ARGUMENT'});
      await assert.rejects(batch([{...gateName,sourceLocale:'en-US'}],{},operator),{code:'STALE_PREVIEW'});
      await assert.rejects(batch([{...gateName,translation:'x'.repeat(201)}],{},operator),{code:'INVALID_ARGUMENT'});
    });
    await t.test('an edited portal invalidates the entire pending portal and glossary batch',async()=>{
      const stale = await batch([skill,gateInfo,lakeInfo],{},operator);
      assert.equal(stale.status,'pending');
      await query("UPDATE portals SET description='新路线' WHERE id=$1",[north]);
      assert.equal((await confirm(stale,'confirm',operator)).status,'failed');
      assert.deepEqual((await readPortal(north)).translations,{});
      assert.deepEqual((await readPortal(west)).translations,{'zh-CN':{name:'西门',locked:false}});
      assert.ok(!(await entries(query,true)).some(i=>i.original===skill.original));
      await query('UPDATE portals SET description=$1 WHERE id=$2',[gateInfo.original,north]);
    });
    await t.test('confirmation rechecks federation permission even for mixed batches',async()=>{
      const ticket = await batch([skill,gateName],{},operator);
      await query("UPDATE mcp_admin_tokens SET scopes=ARRAY['system','library'] WHERE id=$1",[operator.tokenId]);
      const result = await confirm(ticket,'confirm',operator);
      assert.equal(result.status,'failed');
      assert.equal(result.result.code,'DENIED');
      assert.deepEqual((await readPortal(north)).translations,{});
      assert.ok(!(await entries(query,true)).some(i=>i.original===skill.original));
      await query('UPDATE mcp_admin_tokens SET scopes=$2 WHERE id=$1',[operator.tokenId,operator.scopes]);
    });
    await t.test('one approval translates both portal fields and a skill without changing destinations or originals',async()=>{
      const before = await readPortal(north);
      const changes = [gateName,skill,gateInfo,lakeInfo];
      const ticket = await batch(changes,{},operator);
      assert.equal(ticket.status,'pending');
      assert.deepEqual(await readPortal(north),before);
      const result = await confirm(ticket,'confirm',operator);
      assert.equal(result.status,'approved',JSON.stringify(result.result));
      assert.equal(result.result.saved,changes.length);
      const after = await readPortal(north);
      assert.deepEqual({...after,translations:before.translations,updated_at:before.updated_at},before);
      assert.equal(after.translations['en-US'].name,'Market Gate');
      assert.equal(after.translations['en-US'].description,'To the market');
      assert.deepEqual((await readPortal(south)).translations,{});
      const zh = (await readPortal(west)).translations['zh-CN'];
      assert.equal(zh.name,'西门');
      assert.equal(zh.description,'去湖边看看');
      assert.equal(zh.locked,false);
      assert.deepEqual((await portals()).items.map(i=>i.portalId),[south]);
      assert.equal((await portals({missingOnly:false})).items.find(i=>i.portalId===north && i.field==='name').translation,'Market Gate');
      assert.equal((await entries(query)).find(i=>i.original===skill.original).translation,skill.translation);
      assert.equal((await query("SELECT count(*)::int AS n FROM display_translations WHERE kind='portal'")).rows[0].n,0);
    });
    await t.test('active unlisted and legacy portals are translatable, inactive and locked fields stay untouched',async()=>{
      const legacy = randomUUID(), closed = randomUUID();
      await query(`INSERT INTO portals(id,name,description,is_active,show_in_list) VALUES
        ($1,'Forest Gate','  ',true,false),($2,'暂停开放',null,false,true)`,[legacy,closed]);
      await query("UPDATE portals SET description='不要补译' WHERE id=$1",[locked]);
      await query(`UPDATE portals SET translations='{"en-US":{"name":"Old Gate","needs_review":{"name":true},"locked":false}}'
        WHERE id=$1`,[south]);
      const {items} = await portals();
      assert.deepEqual(items.map(i=>i.portalId).sort(),[legacy,south].sort());
      assert.equal(items.find(i=>i.portalId===legacy).sourceLocale,'en-US');
      const lockedText = {...gateInfo,portalId:locked,original:'不要补译',translation:'Keep the original'};
      await assert.rejects(batch([lockedText],{},operator),{code:'TRANSLATION_LOCKED'});
      const renew = {...gateName,portalId:south,translation:'South Gate'};
      const ticket = await batch([renew],{},operator);
      assert.equal((await confirm(ticket,'confirm',operator)).status,'approved');
      const en = (await readPortal(south)).translations['en-US'];
      assert.equal(en.name,'South Gate');
      assert.ok(!en.needs_review?.name);
      assert.deepEqual((await readPortal(locked)).translations,{'en-US':{name:'East Gate',locked:true}});
    });
  } finally { await client.end(); }
});
