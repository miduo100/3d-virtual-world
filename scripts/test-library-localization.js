'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function fixture() {
  const items = [
    {kind:'character',original:'晨星',sourceLocale:'zh-CN',translation:'Morning Star'},
    {kind:'character',original:'A guard',sourceLocale:'en-US',translation:'一名卫士'},
    {kind:'weapon',original:'晨星',sourceLocale:'zh-CN',translation:'Dawn Blade'},
    {kind:'action',original:'晨星',sourceLocale:'zh-CN',translation:'Star’s "Rise" & Fall'},
    {kind:'action',original:'招架',sourceLocale:'zh-CN',translation:'Parry'},
    {kind:'action',original:'防御',sourceLocale:'zh-CN',translation:'Defend'}
  ];
  const animation = {platform:'other',anim_key:'attack1',name:'晨星',label:'招架',description:'防御',id:'a1'};
  const list = {}, button = {classList:{add(){},remove(){}}};
  const page = {hasAttribute:()=>false,querySelector:()=>button};
  const requests = [];
  const env = vm.createContext({
    AbortController, setTimeout, clearTimeout, addEventListener(){},
    i18n:{currentLocale:'en-US', getCurrentLocale(){return this.currentLocale;}},
    document:{
      addEventListener(){},querySelectorAll:()=>[],
      getElementById:id=>({'anim-library-content':page,'anim-library-list':list})[id]
    },
    localStorage:{getItem:()=>null},
    async fetch(url){
      requests.push(url);
      return {ok:true,json:async()=>url==='/api/display-translations'?{items}:{animations:[animation]}};
    }
  });
  env.window=env;
  for(const file of ['i18n/content.js','i18n/player.js','js/animLibMenu.js']){
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../public',file),'utf8'),env,{filename:file});
  }
  await env.i18n.contentReady;
  return {env, requests, list, animation, button};
}

test('a profile translates the template, description and equipped weapon independently', async()=>{
  const {env}=await fixture();
  const template=Object.freeze({name:'晨星',description:'A guard',weapon_config:Object.freeze({weapon_name:'晨星'})});
  const render=()=>env.PlayerText.templateInfoHtml(template).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  assert.equal(render(),'Selected: Morning Star · Weapon Dawn Blade A guard');
  env.i18n.currentLocale='zh-CN';
  assert.equal(render(),'已选择: 晨星 · 武器 晨星 一名卫士');
  assert.doesNotMatch(env.PlayerText.templateInfoHtml({name:'<em>new</em>'}),/<em>/);
});

test('animation cards escape translated text, retain the platform filter and preserve source data', async()=>{
  const {env,requests,list,animation,button}=await fixture();
  await env.AnimLibMenu.filterByPlatform('other',button);
  assert.match(list.innerHTML,/Star’s &quot;Rise&quot; &amp; Fall/);
  assert.match(list.innerHTML,/Parry · Defend/);
  assert.match(list.innerHTML,/deleteAnim\('a1', this\.dataset\.name\)/);
  env.i18n.currentLocale='zh-CN';
  await env.AnimLibMenu.loadPage();
  assert.match(requests.at(-1),/platform=other$/);
  assert.match(list.innerHTML,/晨星/);
  assert.match(list.innerHTML,/招架 · 防御/);
  assert.equal(animation.name,'晨星');
  assert.equal(animation.anim_key,'attack1');
});
