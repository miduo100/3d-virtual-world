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

// Run the synchronous part of loadingMask only. The test pack deliberately omits
// world.load* so first paint and missing-key fallback use the same language.
function mountMask({i, storage}) {
  let click;
  const picker = {addEventListener(name, handler) { if (name === 'click') click = handler; }};
  const mask = {
    style: {},
    set innerHTML(html) {
      this.labels = [...html.matchAll(/data-lm="(\w+)"/g)].map(([,lm]) => ({dataset: {lm}}));
      this.buttons = [...html.matchAll(/<button [^>]*lang="([^"]+)"/g)].map(([,lang]) => ({
        lang, closest() { return this; }, setAttribute(k, v) { this[k] = v; }
      }));
    },
    querySelector(selector) { if (selector === '.lm-languages') return picker; },
    querySelectorAll(selector) { return selector === '[data-lm]' ? this.labels : this.buttons; }
  };
  const document = {
    readyState:'loading', documentElement:{}, head:{appendChild(){}}, body:{appendChild(){}},
    getElementById() {}, addEventListener() {}, createElement(tag) { return tag === 'div' ? mask : {}; }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/loadingMask.js'), 'utf8'), {
    window:{i18n:i}, document, localStorage:{getItem:key => storage[key] ?? null}
  });
  const title = () => mask.labels.slice(0,2).map(node => node.textContent).join('');
  const select = lang => click({target:mask.buttons.find(b => b.lang === lang)});
  return {mask, document, title, select};
}

test('first paint follows the player before any pack loads, including missing labels and repeat visits', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.ok(html.indexOf('i18n/i18n.js') >= 0 && html.indexOf('i18n/i18n.js') < html.indexOf('js/loadingMask.js'));
  assert.ok(html.indexOf('i18n/worldLocale.js') > 0 && html.indexOf('i18n/worldLocale.js') < html.indexOf('js/lib/three.min.js'));
  const storage = {'genesis.locale.admin':'zh-CN'};
  const guest = page({storage,languages:['en-GB','zh-CN']});
  const {mask,document,title,select} = mountMask(guest);
  assert.equal(guest.i.initialized, false);
  assert.equal(document.documentElement.lang, 'en-US');
  assert.equal(mask.labels.length, 4);
  assert.equal(title(), 'Opening your world');
  assert.equal(storage['genesis.locale.player'], undefined);
  await select('zh-CN');
  assert.equal(title(), '正在开启你的世界');
  assert.equal(storage['genesis.locale.player'], 'zh-CN');
  assert.equal(guest.calls.length, 0);
  storage.genesis_entered_world = '1';
  const again = mountMask(page({storage,languages:['en-US']}));
  assert.equal(again.mask.style.display, 'none');
  assert.equal(again.title(), '正在开启你的世界');
});

test('an early click survives a late account preference and leaves the admin language alone', async () => {
  let reply;
  const storage = {...player,'genesis.locale.admin':'zh-CN',[saved]:'zh-CN'};
  const loggedIn = page({storage,languages:['en-US'],api:(_,opts) => opts.method ? {} : new Promise(r => {reply = r;})});
  const {title,select,mask} = mountMask(loggedIn);
  assert.equal(title(), '正在开启你的世界');
  const pending = select('en-US');
  const startup = loggedIn.i.init();
  assert.equal(title(), 'Opening your world');
  await pending;
  reply({language:'zh-CN'});
  await startup;
  await loggedIn.i._save;
  assert.equal(title(), 'Opening your world');
  assert.equal(mask.buttons.find(b => b['aria-pressed'] === 'true').lang, 'en-US');
  assert.equal(storage['genesis.locale.admin'], 'zh-CN');
  assert.equal(storage[saved], 'en-US');
  assert.ok(loggedIn.calls.every(c => c.url === '/api/language-preferences/player'));
});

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
