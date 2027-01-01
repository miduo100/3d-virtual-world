'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../public/i18n/i18n.js'), 'utf8');
const pack = { language_switch: 'Language', sample: '{{x}} / {{x}}' };
function page({path = '/', storage = {}, languages = ['zh-Hans'], api = () => ({}), files = () => pack} = {}) {
  const calls = [];
  const events = [];
  const window = {dispatchEvent: e => events.push(e.detail.locale)};
  const localStorage = {
    getItem: key => storage[key] ?? null,
    setItem: (key, val) => { storage[key] = String(val); },
    removeItem: key => { delete storage[key]; }
  };
  const fetch = async (url, options) => {
    let value;
    if (url.startsWith('/i18n/')) value = await files(url);
    else {
      calls.push({url, ...options});
      value = await api(url, options);
    }
    return {ok: !!value, status: value ? 200 : 404, json: async () => value};
  };
  vm.runInNewContext(script, {
    location: {pathname: path}, navigator: {languages}, window, document: {documentElement: {}},
    console: {warn() {}, error: console.error}, fetch, localStorage, setTimeout, clearTimeout,
    AbortController, CustomEvent: class {constructor(name, init) {this.detail = init.detail;}}
  });
  return {i: window.i18n, calls, storage, events};
}
const player = {token: 'tokA', userId: 'A'};
const saved = 'genesis.locale.player.A';

test('guest choice survives refresh, stays separate from admin and replaces repeated parameters', async () => {
  const {i, calls, storage} = page();
  await i.init();
  assert.equal(i.tp('sample',{x:'$1'}), '$1 / $1');
  assert.equal(await i.setLocaleLocal('en-US'), true);
  assert.equal(await i.setLocaleLocal('xx'), false);
  assert.equal(calls.length, 0);
  const guest = page({storage}).i;
  const admin = page({storage, path:'/admin.html'}).i;
  await Promise.all([guest.init(), admin.init()]);
  assert.equal(guest.currentLocale,'en-US');
  assert.equal(admin.currentLocale,'zh-CN');
});

test('unsupported browser uses site default, supported languages follow browser order', async () => {
  const fallback = page({languages:['fr'], api: () => ({language: 'en-US'})});
  await fallback.i.init();
  assert.equal(fallback.calls[0].url, '/api/config/language');
  assert.equal(fallback.i.currentLocale,'en-US');
  const browser = page({languages:['fr-FR','en-GB','zh']});
  await browser.i.init();
  assert.equal(browser.i.currentLocale,'en-US');
  assert.equal(browser.calls.length,0);
});

test('remote preference refreshes cache and same-page login reloads the new account', async () => {
  const {i, storage} = page({storage:{...player,[saved]:'zh-CN'},
    api: (url, options) => ({language:options.headers.Authorization === 'Bearer tokA' ? 'en-US':'zh-CN'})});
  await i.init();
  assert.equal(i.currentLocale, 'en-US');
  Object.assign(storage, {userId:'B',token:'tokB'});
  await i.syncAccount();
  assert.equal(i.currentLocale,'zh-CN');
  assert.equal(storage[saved],'en-US');
  assert.equal(storage['genesis.locale.player.B'],'zh-CN');
});

test('account change while loading a language cannot write to the next account', async () => {
  let release;
  const {i, storage, calls} = page({storage:{...player},files:url => url.includes('en-US') ?
    new Promise(resolve => {release = resolve;}) : pack});
  await i.init();
  const operation = i.setLocaleLocal('en-US');
  Object.assign(storage, {userId:'B',token:'tokB'});
  release(pack);
  assert.equal(await operation, false);
  assert.equal(calls.some(c => c.method === 'PUT'),false);
  assert.equal(storage['genesis.locale.player.B'],undefined);
});

test('a stale server response cannot overwrite a later manual choice', async () => {
  let release;
  const {i,storage,calls} = page({storage:{...player},api: (url,options) =>
    options.method ? {} : new Promise(resolve => {release = resolve;})});
  const startup = i.init();
  await i.setLocaleLocal('en-US');
  release({language:'zh-CN'});
  await startup;
  await i._save;
  assert.equal(i.currentLocale, 'en-US');
  assert.equal(storage[saved],'en-US');
  assert.equal(calls.filter(c => c.method === 'PUT').length,1);
  await i.setLocaleLocal('zh-CN',{persist:false});
  assert.equal(calls.filter(c => c.method === 'PUT').length,1);
});

test('login selection retries offline saves, only for the same admin, without updating global language', async () => {
  const key = 'genesis.locale.admin.5';
  const storage = {...player, adminToken:'admin',adminUser:'{"id":5}',[key]:'en-US',[key+'.pending']:'en-US'};
  const a = page({storage,path:'/admin.html',api:() => {throw Error('offline');}});
  await a.i.init();
  await a.i._save;
  assert.equal(storage[key+'.pending'],'en-US');
  const b = page({storage,path:'/world_editor.html'});
  await b.i.init();
  await b.i._save;
  assert.equal(b.i.currentLocale,'en-US');
  assert.equal(b.calls.length,1);
  assert.equal(b.calls[0].url,'/api/language-preferences/admin');
  assert.equal(b.calls[0].headers.Authorization,'Bearer admin');
  assert.equal(storage[key+'.pending'],undefined);
});

test('an unavailable translation does not suppress a concurrent successful startup', async () => {
  const {i} = page({files:url=>url.includes('en-US')?null:pack});
  const [started,switched] = await Promise.all([i.init(),i.setLocaleLocal('en-US')]);
  assert.equal(started,true);
  assert.equal(switched,false);
  assert.equal(i.currentLocale,'zh-CN');
});

test('last fast switch wins, including queued writes with a rotating token', async () => {
  let release;
  const {i,storage,calls} = page({storage:{...player},api:(url,options)=>options.method ?
    new Promise(resolve=>{release=resolve;}) : {}});
  await i.init();
  await i.setLocaleLocal('en-US');
  await i.setLocaleLocal('zh-CN');
  storage.token='rotated';
  release({});
  await i._save;
  assert.equal(i.currentLocale,'zh-CN');
  assert.equal(storage[saved + '.pending'],'zh-CN');
  assert.equal(calls.filter(c=>c.method==='PUT').length,1);
});
