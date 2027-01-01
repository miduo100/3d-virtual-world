'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function load(name, env) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public', name + '.js'), 'utf8'), env);
}

test('an embedded work receives its preferred language, later updates and can unsubscribe', async () => {
  const callbacks = {};
  const parent = {
    postMessage(request) {
      if (request.method !== 'init') return;
      callbacks.message({source:parent, data:{
        __genesis:1, kind:'rpc-result', id:request.id, ok:true,
        result:{locale:'en-US', scene:{slug:'test'}, claimedRewardKeys:['sample']}
      }});
    }
  };
  const window = {parent, navigator:{language:'zh-CN'}, localStorage:{getItem(){}},
    addEventListener(name, fn){callbacks[name] = fn;}};
  load('sdk/genesis-sdk', {window, setTimeout(){}, setInterval(){}});
  const sdk = window.Genesis;
  const ctx = await sdk.ready;
  assert.equal(ctx.locale,'en-US');
  const received = [];
  const off = sdk.on('locale', lang => received.push(lang));
  const change = (source, locale) => callbacks.message({source,data:{__genesis:1,kind:'locale',locale}});
  change({}, 'zh-CN');
  change(parent, 'invalid');
  assert.equal(ctx.locale,'en-US');
  change(parent, 'zh-CN');
  assert.equal(sdk.context.locale,'zh-CN');
  off();
  change(parent, 'en-US');
  assert.deepEqual(received,['zh-CN']);
  assert.equal(sdk.context.claimedRewardKeys[0],'sample');
  assert.equal(ctx.scene.slug, 'test');
});

test('a standalone work can choose English without a platform session', async () => {
  const window = {navigator:{language:'en-GB'},addEventListener() {}};
  window.parent = window;
  load('sdk/genesis-sdk', {window, setInterval(){}});
  const ctx = await window.Genesis.ready;
  assert.equal(ctx.standalone,true);
  assert.equal(ctx.locale,'en-US');
});

test('a world sign redraws on its original canvas and preserves its target and original data', async () => {
  const env = {window:null, document:{addEventListener(){}}, addEventListener(){},
    i18n:{currentLocale:'en-US', getCurrentLocale(){return this.currentLocale;}},
    fetch:async()=>({ok:true, json:async()=>({items:[]})}), AbortController,setTimeout,clearTimeout};
  env.window = env;
  load('i18n/content',env);
  await env.i18n.contentReady;
  load('js/portalLocale',env);
  load('js/world',env);
  const world = Object.create(env.World.prototype);
  const ad = {_isAdSlot:true,name:'淘宝网',target_url:'https://example.com/'};
  const strings = [];
  const ctx = {clearRect(){},strokeText(){},fillText(s){strings.push(s);}};
  const texture = {image:{getContext(){return ctx;}}};
  world.generatedBuildings = new Map([['ad',{_isAdSlot:true,data:ad,adLabel:{material:{map:texture}}}]]);
  world.portals = new Map([['ad',ad]]);
  world.refreshPortalLabels();
  assert.equal(env.PortalLocale.field(ad),'Taobao');
  assert.equal(env.i18n.content('character','淘宝网'),'淘宝网');
  env.i18n.currentLocale = 'zh-CN';
  world.refreshPortalLabels();
  assert.deepEqual(strings,['Taobao','淘宝网']);
  assert.equal(ad.name,'淘宝网');
  assert.equal(ad.target_url,'https://example.com/');
  assert.equal(texture.needsUpdate,true);
});
