// Local integration test. Use only PostgreSQL temporary tables on the selected local instance.
// The API and DB operations run unchanged. No real AI service or account is used.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const db = require('../src/database/db');

test('personal language, glossary, portal and AI settings',async t=>{
  const expected = new Map([['3010','genesis_aigame'], ['3002','virtual_world']]).get(process.env.PORT);
  assert.ok(expected, 'Unexpected test port');
  assert.equal(process.env.DB_NAME, expected);
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  let server;
  try {
    await query('BEGIN');
    await query('SET LOCAL search_path = pg_temp');
    assert.equal((await query('SELECT current_database() AS db')).rows[0].db, expected);
    const sql = fs.readFileSync(path.join(__dirname,'../database/migrations/add_localization.sql'),'utf8');
    await query(sql.replaceAll('CREATE TABLE','CREATE TEMP TABLE'));
    await query(`
      CREATE TEMP TABLE ai_providers (id int,display_name text,is_enabled boolean,provider_type text);
      INSERT INTO ai_providers VALUES (1,'Local test',TRUE,'chat'),(2,'Not LLM',TRUE,'image'),(3,'Disabled',FALSE,'chat');
      CREATE TEMP TABLE system_config (config_key text PRIMARY KEY, config_value text, description text, updated_at timestamp);
      CREATE TEMP TABLE portals (LIKE public.portals INCLUDING DEFAULTS INCLUDING INDEXES);
      CREATE TEMP TABLE portal_logs (id int,portal_id uuid);
      CREATE TEMP TABLE users (id uuid,username text);
    `);
    // A single transaction holds all fixtures. Serialize pool queries on this test client.
    let chain = Promise.resolve();
    db.query = (...args) => {
      const result = chain.then(() => query(...args));
      chain = result.catch(() => {});
      return result;
    };
    const mock = (name,exports) => {
      const filename = require.resolve('../src/'+name);
      require.cache[filename] = {id:filename,filename,loaded:true,exports};
    };
    const auth = (req,res,next) => {
      if (req.get('Authorization') !== 'fixture') return res.sendStatus(401);
      req.adminUser = {id:1}; req.userId='1'; next();
    };
    mock('middleware/adminAuth',{authenticateAdminToken:auth,logAdminAction:()=>{}});
    mock('middleware/auth',{authenticateToken:auth,isAdmin:auth});
    mock('services/aiProviderService',{getProvider:async()=>({id:1,is_enabled:true,provider_type:'chat'})});
    let calls=0;
    mock('services/llmClient',{chat:async options=>{
      calls++;
      assert.equal(options.retries,0);
      assert.deepEqual(Object.keys(JSON.parse(options.messages[0].content)),['name','description']);
      if (calls===3) throw Error('fake upstream error');
      return {content:JSON.stringify({name:options.system.includes('US English')?'Longevity Gate':'长寿门',description:''})};
    }});
    const app=express();
    app.use(express.json());
    app.use('/api',require('../src/routes/translations'));
    app.use('/api/admin',require('../src/routes/admin'));
    app.use('/api/portal',require('../src/routes/portal'));
    server=app.listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    const send=async(url,method='GET',body,expected=200,token='fixture')=>{
      const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+url,{
        method,headers:{'Content-Type':'application/json','Authorization':token},
        body:body?JSON.stringify(body):undefined
      });
      const text=await res.text();
      assert.equal(res.status,expected,method+' '+url+' '+text.slice(0,140));
      return text.startsWith('{')||text.startsWith('[')?JSON.parse(text):text;
    };
    const api=(key,...args)=>send('admin/translations/'+key,...args);
    await t.test('administrator only, default off, independent scopes',async()=>{
      await api('settings','GET',undefined,401,'');
      const init=await api('settings');
      assert.equal(init.enabled,false);
      assert.deepEqual(init.providers,[{id:1,name:'Local test'}]);
      await api('draft','POST',{name:'长寿门',sourceLocale:'zh-CN'},409);
      assert.equal(calls,0);
      for (const kind of ['admin','player']) {
        await send('language-preferences/'+kind,'PUT',{language:kind==='player'?'en-US':'zh-CN'});
      }
      assert.equal((await send('language-preferences/admin')).language,'zh-CN');
      assert.equal((await send('language-preferences/player')).language,'en-US');
      await send('language-preferences/player','PUT',{language:'invalid'},400);
    });
    await t.test('AI draft in both directions, failed request and atomic daily cap',async()=>{
      const cfg={enabled:true,auto:true,dailyLimit:3,providerId:1};
      await api('settings','PUT',{...cfg,providerId:2},400);
      await api('settings','PUT',cfg);
      const draft={name:'长寿门',sourceLocale:'zh-CN',extra:'never sent'};
      assert.equal((await api('draft','POST',draft)).name,'Longevity Gate');
      assert.equal((await api('draft','POST',{name:'Longevity Gate',sourceLocale:'en-US'})).name,'长寿门');
      await api('draft','POST',draft,502);
      assert.equal((await api('draft','POST',draft,429)).code,'DAILY_LIMIT');
      assert.equal(calls,3);
      assert.equal((await api('settings')).used,3);
    });
    await t.test('publish and withdraw exact text only',async()=>{
      const pair={kind:'reward',original:'礼物',sourceLocale:'zh-CN',translation:'Gift'};
      await api('entry','PUT',pair);
      assert.deepEqual((await send('display-translations')).items,[pair]);
      await api('entry','DELETE',pair);
      assert.deepEqual((await send('display-translations')).items,[]);
    });
    await t.test('round trip a portal with locked English and a scene without coordinates',async()=>{
      const entry={name:'长寿门',description:'',portal_type:'local',position:{x:1,y:2,z:3},target_position:{x:4,y:5,z:6},
        source_locale:'zh-CN',translations:{'en-US':{name:'Longevity Gate',locked:true}}};
      const {portal_id}=await send('admin/portals','POST',entry);
      const [saved]=await send('admin/portals');
      assert.equal(saved.id,portal_id);
      assert.ok(saved.text_revision);
      assert.equal(saved.translations['en-US'].name,'Longevity Gate');
      await send('admin/portals/'+portal_id,'PUT',{...entry,text_revision:'0'},409);
      await send('admin/portals/'+portal_id,'PUT',{...entry,text_revision:saved.text_revision,translations:undefined,name:'长寿南门'});
      const [updated]=await send('portal');
      assert.equal(updated.translations['en-US'].needs_review.name,true);
      assert.equal(updated.translations['en-US'].name,'Longevity Gate');
      await send('admin/portals','POST',{...entry,portal_type:'scene',target_scene_slug:'demo',target_position:null});
      assert.ok((await send('portal')).some(p=>p.target_position===null&&p.target_scene_slug==='demo'));
    });
  } finally {
    if(server) server.close();
    await query('ROLLBACK');
    client.release();
    await db.pool.end();
  }
});
