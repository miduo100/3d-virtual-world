'use strict';
// node --test scripts/test-pet-localization.js — run browser scripts against in-memory APIs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const THREE = require('three');
const tick = () => new Promise(resolve => setImmediate(resolve));
const labels = [
  {original:'豆豆', translation:'Bean', sourceLocale:'zh-CN'},
  {original:'亲友', translation:'Friends & family', sourceLocale:'zh-CN'},
  {original:'Orange cat', translation:'橘猫', sourceLocale:'en-US'}
].map(item => ({...item, kind:'pet'}));

async function page() {
  const pet = {id:'cat', name:'豆豆', message:'亲友', appearance:'Orange cat', owner_alias:'豆豆',
    status:'building', pos_x:1, like_count:3, pet_count:9};
  const fields = {}, listeners = [];
  const element = () => ({
    style:{}, dataset:{}, setAttribute(){}, addEventListener(){}, contains(){ return false; },
    querySelector:field, querySelectorAll:() => [], showModal(){},
    getContext:() => ({fillRect(){}, fillText(){}})
  });
  function field(id) { return fields[id] ??= element(); }
  const env = vm.createContext({
    URLSearchParams, FormData, setTimeout, clearTimeout, AbortController, performance,
    document:{readyState:'loading', addEventListener(){}, querySelectorAll:() => [], getElementById:field, createElement:element,
      body:{appendChild(el){fields[el.id] = el;}}},
    i18n:{currentLocale:'en-US', getCurrentLocale(){ return this.currentLocale; }},
    localStorage:{getItem:() => 'local'},
    addEventListener(type, fn) { if (type === 'genesis:locale') listeners.push(fn); },
    async fetch(url) {
      const data = url === '/api/display-translations' ? {items:labels} :
        {success:true, pets:[{...pet}], pet:{...pet}, total:1, can_auto_describe:true};
      return {ok:true, status:200, headers:{get:() => null}, json:async () => data};
    }
  });
  env.window = env;
  function load(file) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/' + file + '.js'), 'utf8'), env, {filename:file});
  }
  load('i18n/content');
  load('i18n/player');
  load('i18n/adminLocale');
  assert.equal(await env.i18n.contentReady, true);
  function switchTo(locale) {
    env.i18n.currentLocale = locale;
    listeners.forEach(fn => fn());
  }
  return {field, env, load, pet, switchTo};
}

test('公开宠物卡片双向翻译，编辑保留原文，未公开同名资料不套用译文', async () => {
  const {field, env, load, pet} = await page();
  load('js/petCenter');
  const list = field('pet-center-root');
  await env.PetCenter.loadList();
  assert.match(list.innerHTML, />Bean<.*>Friends &amp; family<.*Owner.*豆豆.*>Orange cat</);
  env.PetUpload.open(null, pet);
  assert.equal(field('pet-up-name').value, pet.name);
  assert.equal(field('pet-up-msg').value, pet.message);
  assert.equal(field('pet-up-appearance').value, pet.appearance);
  env.i18n.currentLocale = 'zh-CN';
  await env.PetCenter.loadList();
  assert.match(list.innerHTML, />豆豆<.*>亲友<.*>橘猫</);
  for (const overrides of [{status:'pending'}, {status:'rejected'}, {status:'ready',hidden:true}]) {
    Object.assign(pet, overrides);
    await env.PetCenter.loadList();
    assert.doesNotMatch(list.innerHTML, /data-pt-kind="pet"|橘猫/);
  }
});

test('后台列表、详情和互动计数显示译文，审核状态保留原文', async () => {
  const {field, env, load, pet} = await page();
  field('page-pets').dataset.ready = '1';
  env.document.getElementById = id => ['pets-qr','pets-behavior'].includes(id) ? null : field(id);
  const detail = {dataset:{op:'detail'}, closest:() => ({dataset:{id:pet.id}})};
  const list = field('pets-tbody');
  list.querySelectorAll = () => [detail];
  load('js/adminPets');
  await env.AdminPets.load();
  assert.match(list.innerHTML, />Bean<.*title="Friends &amp; family"/);
  detail.onclick();
  await tick();
  assert.match(field('pets-mask').innerHTML, />Bean<.*>Likes<.* 3 .*Pats<.* 9.*Friends &amp; family.*Appearance.*Orange cat/s);
  pet.status = 'pending';
  await env.AdminPets.load();
  assert.match(list.innerHTML, />豆豆<.*title="亲友"/);
});

test('主世界互动面板绑定双语文案，点赞和抚摸保留独立计数', async () => {
  const {field, env, load, switchTo} = await page();
  let start, frame, click;
  Object.assign(env, {
    gameWorld:{scene:new THREE.Scene(), camera:new THREE.PerspectiveCamera(),
      renderer:{domElement:{addEventListener(name,fn){ click = fn; }}}},
    player:{position:new THREE.Vector3()}, innerWidth:375, innerHeight:640,
    setInterval(fn){start=fn;}, clearInterval(){}, requestAnimationFrame(fn){frame=fn;},
    THREE:{...THREE, Clock:class {getDelta(){return 0;}},
      Raycaster:class {setFromCamera(){} intersectObjects(list){return [{object:list[0]}];}}}
  });
  load('js/worldPets');
  start();
  await tick();
  frame();
  click({clientX:300,clientY:400,stopPropagation(){}});
  const panel = field('pet-panel');
  assert.match(panel.innerHTML, /data-pt-kind="pet" data-pt-source="豆豆">Bean<.*Owner.*豆豆.*Appearance.*Orange cat.*Friends &amp; family/);
  assert.match(panel.innerHTML, /data-pt="点赞">Like<.*data-cnt="like">3<.*data-pt="抚摸">Pet<.*data-cnt="pet">9</);
  const nodes = {
    '[data-pt-source]': Array.from(panel.innerHTML.matchAll(/data-pt-kind="(\w+)" data-pt-source="([^"]+)"/g),
      ([,ptKind,ptSource]) => ({dataset:{ptKind,ptSource}})),
    '[data-pt]': Array.from(panel.innerHTML.matchAll(/data-pt="([^"]+)"/g), ([,pt]) => ({dataset:{pt}}))
  };
  env.document.querySelectorAll = sel => nodes[sel] || [];
  const text = sel => nodes[sel].map(el => el.textContent);
  switchTo('zh-CN');
  assert.deepEqual(text('[data-pt-source]'), ['豆豆','橘猫','亲友']);
  assert.deepEqual(text('[data-pt]'), ['主人','外貌','点赞','抚摸']);
  switchTo('en-US');
  assert.deepEqual(text('[data-pt-source]'), ['Bean','Orange cat','Friends & family']);
  assert.deepEqual(text('[data-pt]'), ['Owner','Appearance','Like','Pet']);
});
