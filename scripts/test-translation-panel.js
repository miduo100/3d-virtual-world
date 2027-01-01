'use strict';
// node --test scripts/test-translation-panel.js
// Run the actual browser scripts with an in-memory form and deterministic API responses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const entry = {kind:'scene', original:'长寿门', sourceLocale:'zh-CN', translation:'Longevity Gate'};
const ok = data => ({ok:true, json:async () => data});
const failed = {ok:false, status:503};
const event = {preventDefault() {}};
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return {promise, resolve};
}

async function fixture() {
  const fields = {}, listeners = {}, calls = [];
  const state = {
    token:'admin-A', items:[entry], calls,
    settings:{enabled:true, auto:true, model:'', providers:[{id:1,name:'Chat'}],
      site:'zh-CN', providerId:1, dailyLimit:10, used:1}
  };
  function element() {
    return {
      dataset:{}, style:{}, options:[], children:[], value:'', textContent:'',
      setAttribute() {}, focus() {}, reportValidity() { return !!this.value; },
      add(opt) { this.options.push(opt); },
      replaceChildren(...nodes) { this.options = nodes; this.children = nodes.slice(); },
      append(node) { this.children.push(node); },
      insertRow() { const row = element(); this.append(row); return row; },
      insertCell() { return this.insertRow(); },
      querySelectorAll(query) {
        if (query !== '[data-withdraw]') return [];
        return field('list').children.flatMap(row => row.children[3].children.filter(b => 'withdraw' in b.dataset));
      }
    };
  }
  const byId = id => fields[id] ??= element();
  const field = id => byId('tr-' + id);
  const i18n = {currentLocale:'zh-CN', getCurrentLocale() { return this.currentLocale; }};
  const env = vm.createContext({
    console, i18n, setTimeout, clearTimeout, AbortController,
    document:{getElementById:id => id === 'world-intro' ? null : byId(id), createElement:element, addEventListener() {}},
    localStorage:{getItem:() => state.token},
    Option:class { constructor(text,value) { this.value = value; } },
    confirm:() => true,
    addEventListener(key,callback) { (listeners[key] ??= []).push(callback); },
    async fetch(url, options) {
      const method = options.method || 'GET';
      const body = options.body && JSON.parse(options.body);
      const key = method + ' ' + url.split('/').pop();
      calls.push({key,body});
      if (state[key]) return state[key](body);
      if (key === 'GET display-translations') return ok({items:state.items});
      if (key === 'GET settings') return ok({...state.settings});
      if (key === 'PUT settings') return ok({...body, auto:body.enabled && body.auto});
      if (key === 'DELETE entry') { state.items = []; return ok({ok:true}); }
      throw new Error('Unexpected API request ' + key);
    }
  });
  env.window = env;
  for (const file of ['content.js','translationPanel.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/i18n', file), 'utf8'), env, {filename:file});
  }
  await i18n.contentReady;
  const open = env.TranslationPanel.open;
  await open();
  field('reset').onclick();
  return Object.assign(state, {
    field, open, i18n,
    switchLocale() {
      i18n.currentLocale = 'en-US';
      listeners['genesis:locale'].forEach(fn => fn());
    },
    input(id, value) { field(id).value = value; field(id).oninput(); },
    action(index) { return field('list').children.find(row => row.children[1].textContent === entry.original).children[3].children[index]; }
  });
}

test('paste, IME and explicit language choice handle both directions', async () => {
  const {input,field} = await fixture();
  input('original','Sunset Gate');
  assert.equal(field('source').value,'en-US');
  input('original','3D 长寿门');
  assert.equal(field('source').value,'zh-CN');
  field('source').value = 'en-US';
  field('source').onchange();
  input('original','长寿门');
  assert.equal(field('source').value,'en-US');
});

test('locale changes and settings toggles never unlock a running AI request', async () => {
  const f = await fixture();
  const reply = deferred();
  f['POST draft'] = () => reply.promise;
  f.input('original','Sunset Gate');
  const button = f.field('draft');
  const pending = button.onclick();
  f.switchLocale();
  f.field('enabled').checked = false;
  f.field('enabled').onchange();
  f.field('enabled').checked = true;
  f.field('enabled').onchange();
  assert.equal(button.disabled,true);
  await button.onclick();
  const drafts = f.calls.filter(c => c.key === 'POST draft');
  assert.equal(drafts.length,1);
  assert.equal(drafts[0].body.sourceLocale,'en-US');
  f.field('reset').onclick();
  f.input('original','Sunset Gate');
  reply.resolve(ok({name:'落日门'}));
  await pending;
  assert.equal(f.field('output').value,'');
  assert.equal(button.disabled,false);
  f['POST draft'] = () => ok({name:'落日门'});
  await button.onclick();
  assert.equal(f.field('output').value,'落日门');
});

test('a failed AI request keeps the manual translation and unlocks manual publication', async () => {
  const f = await fixture();
  f.action(0).onclick();
  f.input('output','My manual translation');
  f['POST draft'] = () => ({ok:false, status:429, json:async () => ({code:'DAILY_LIMIT'})});
  await f.field('draft').onclick();
  assert.match(f.field('notice').textContent,/上限/);
  assert.equal(f.field('publish').disabled,false);
  assert.equal(f.field('output').value,'My manual translation');
  f['PUT entry'] = body => { f.items = [body]; return ok({ok:true}); };
  await f.field('editor').onsubmit(event);
  assert.equal(f.field('output').value,'');
  f.switchLocale();
  assert.equal(f.i18n.content('scene',entry.original),'My manual translation');
});

test('publishing preserves newer input, prevents duplicate submits and distinguishes a failed list refresh', async () => {
  const f = await fixture();
  const reply = deferred(), started = deferred();
  f['PUT entry'] = () => { started.resolve(); return reply.promise; };
  f.input('original','New work');
  f.input('output','新作品');
  const pending = f.field('editor').onsubmit(event);
  await started.promise;
  f.input('output','未发布的新草稿');
  await f.field('editor').onsubmit(event);
  f['GET display-translations'] = () => failed;
  reply.resolve(ok({ok:true}));
  await pending;
  assert.equal(f.calls.filter(c => c.key === 'PUT entry').length,1);
  assert.equal(f.field('output').value,'未发布的新草稿');
  assert.match(f.field('notice').textContent,/已发布/);
  assert.equal(f.field('publish').disabled,true);
  delete f['GET display-translations'];
  await f.field('retry').onclick();
  assert.equal(f.field('publish').disabled,false);
  assert.equal(f.field('output').value,'未发布的新草稿');
});

test('withdrawal leaves another draft intact and refuses a stale row', async () => {
  const f = await fixture();
  f.input('original','另一个作品');
  f.input('output','A different work');
  f.items = [{...entry,translation:'New translation from another admin'}];
  await f.action(1).onclick();
  assert.equal(f.calls.filter(c => c.key === 'DELETE entry').length,0);
  await f.action(1).onclick();
  assert.equal(f.calls.filter(c => c.key === 'DELETE entry').length,1);
  assert.equal(f.field('output').value,'A different work');
  assert.equal(f.i18n.content('scene',entry.original),entry.original);
});

test('reopening refreshes the list and settings, preserving unsaved editor text', async () => {
  const f = await fixture();
  f.action(0).onclick();
  f.input('output','Working copy');
  f.items = [{...entry,translation:'Updated'}];
  f.settings.used = 4;
  await f.open();
  assert.match(f.field('usage').textContent,/4 \/ 10/);
  assert.equal(f.field('output').value,'Working copy');
  f.field('enabled').checked = false;
  await f.field('service').onsubmit(event);
  assert.equal(f.field('auto').checked,false);
  f.switchLocale();
  assert.equal(f.i18n.content('scene','  长寿门  '),'Updated');
});

test('old servers show upgrade guidance and changing sessions never reuses a draft', async () => {
  const f = await fixture();
  f['GET settings'] = () => ({ok:false,status:404});
  await f.open();
  assert.match(f.field('notice').textContent,/重启/);
  assert.equal(f.field('retry').hidden,false);
  delete f['GET settings'];
  await f.field('retry').onclick();
  f.token = 'admin-B';
  f.input('original','Test');
  await f.field('draft').onclick();
  assert.equal(f.calls.some(c => c.key === 'POST draft'),false);
  assert.match(f.field('notice').textContent,/登录已变更/);
});

test('older and malformed responses cannot replace a newer bilingual glossary', async () => {
  const f = await fixture();
  const first = deferred();
  f['GET display-translations'] = () => first.promise;
  const old = f.i18n.refreshContent();
  const latest = {kind:'scene',original:'Sunset Gate',translation:'落日门',sourceLocale:'en-US'};
  f['GET display-translations'] = () => ok({items:[latest]});
  assert.equal(await f.i18n.refreshContent(),true);
  first.resolve(ok({items:[]}));
  assert.equal(await old,false);
  f['GET display-translations'] = () => ok({items:[null]});
  assert.equal(await f.i18n.refreshContent(),false);
  assert.equal(f.i18n.content('scene','Sunset Gate'),'落日门');
  assert.equal(f.i18n.content('region','Sunset Gate'),'Sunset Gate');
  f.switchLocale();
  assert.equal(f.i18n.content('scene','Sunset Gate'),'Sunset Gate');
});
