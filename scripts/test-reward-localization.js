'use strict';
// Exercise both inventory pages with synthetic codes and a private translation.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const item = Object.freeze({
  reward_name: '节日礼盒', reward_desc: 'Use at the shop',
  reward_desc_i18n: {sourceLocale: 'en-US', translation: '前往商店使用'},
  code: '测试<A>&B', platform_url: 'https://example.test/gift?a=1&b=2'
});

async function page(admin = false) {
  const fields = new Map();
  function element() {
    return {
      style: {}, children: [], dataset: {}, events: {}, textContent: '',
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.append(node); },
      replaceChildren(...nodes) { this.children = nodes; },
      addEventListener(key, fn) { this.events[key] = fn; },
      setAttribute() {}, querySelectorAll() { return []; },
      querySelector(selector) { return get(selector); }
    };
  }
  function get(id) {
    if (!fields.has(id)) fields.set(id, element());
    return fields.get(id);
  }
  const entries = [{kind: 'reward', original: item.reward_name, sourceLocale: 'zh-CN', translation: 'Holiday Box'}];
  if (admin) entries.push({kind: 'rewardPool', original: item.reward_name, sourceLocale: 'zh-CN', translation: 'Holiday Pool'});
  const env = vm.createContext({
    URL, URLSearchParams, location: new URL('https://example.test/'),
    i18n: {admin, read() { return 'synthetic-admin'; }, currentLocale:'en-US', getCurrentLocale() { return this.currentLocale; }},
    addEventListener() {}, setInterval() {}, setTimeout() {}, clearTimeout, AbortController,
    navigator: {clipboard: {async writeText(value) { env.copied = value; }}},
    document: {readyState: 'loading', body: element(), addEventListener() {}, getElementById: get,
      createElement: element, querySelectorAll() { return []; }},
    async fetch(url) {
      if (url === '/api/scene/inventory') return {ok: true, json: async () => ({items: [item]})};
      assert.equal(url, admin ? '/api/admin/translations/entries' : '/api/display-translations');
      return {ok: true, json: async () => ({items: entries})};
    }
  });
  env.window = env;
  function load(name) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', name + '.js'), 'utf8'), env, {filename:name});
  }
  load('i18n/content');
  assert.equal(await env.i18n.contentReady, true);
  return {env, get, load};
}

for (const name of ['main','playShell']) test(name + ' inventory displays bilingual labels and copies the original code', async () => {
  const {env, get, load} = await page();
  load('i18n/player');
  load('js/portalLocale');
  load('js/federationTravel');
  load('js/' + name);
  if (name === 'main') env.renderInventoryItems([item]);
  else await get('hudBag').events.click();
  const card = get('inventory-list').children[0];
  assert.match(card.innerHTML, />Holiday Box<\/span>/);
  card.events.click();
  const html = () => env.document.body.children.at(-1).innerHTML;
  assert.match(html(), />Use at the shop<\/span>/);
  assert.match(html(), /测试&lt;A&gt;&amp;B/);
  assert.match(html(), /href="https:\/\/example.test\/gift\?a=1&amp;b=2"/);
  get('#copy-code-btn').events.click();
  assert.equal(env.copied, item.code);
  env.i18n.currentLocale = 'zh-CN';
  card.events.click();
  assert.match(html(), />节日礼盒<\/span>/);
  assert.match(html(), />前往商店使用<\/span>/);
  assert.equal(env.i18n.content('reward', item.reward_desc), item.reward_desc);
  const openLabel = {dataset: {ptSource: item.reward_desc, ptLocale: 'en-US', ptTranslation: '前往商店使用'}};
  env.document.querySelectorAll = q => q === '[data-pt-source]' ? [openLabel] : [];
  env.PlayerText.refresh();
  assert.equal(openLabel.textContent, '前往商店使用');
  env.i18n.currentLocale = 'en-US';
  env.PlayerText.refresh();
  assert.equal(openLabel.textContent, item.reward_desc);
});

test('admin reward pools use a separate name and preserve the original binding', async () => {
  const {env, get, load} = await page(true);
  load('i18n/adminLocale');
  load('js/adminEconomy');
  const pool = Object.freeze({id:'pool-1', pool_name:item.reward_name, available_codes:1, total_codes:1});
  env.AdminEconomy.renderPools([pool]);
  const grid = get('pools-content').children[0].children[0];
  assert.equal(grid.children[0].children[0].textContent, 'Holiday Pool');
  assert.equal(env.i18n.content('reward', pool.pool_name), 'Holiday Box');
  env.showPickupRuleModal = id => { env.selection = id; };
  grid.children[2].children[2].onclick();
  assert.equal(env.selection, pool.id);
});
