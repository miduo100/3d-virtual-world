'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('新站向导在填世界地址时提示奖励归属，中英文字典各有一份', () => {
  const html = read('src/installer/page.html');
  assert.match(html, /data-i18n="s2Hint"[\s\S]*data-i18n="homeRewardsHint"[\s\S]*id="worldUrl"/);
  const source = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const dict = vm.runInNewContext('(' + source.match(/var I18N = (\{[\s\S]*?\});\s+var LANG/)[1] + ')');
  assert.match(dict.zh.homeRewardsHint, /注册.*家园.*重试.*旧站/);
  assert.match(dict.en.homeRewardsHint, /registered.*home.*retries.*Older worlds/);
});

test('新装及升级文档均说明独立检查奖励能力，发行包保留协议', () => {
  for (const name of ['install', 'update']) {
    const guide = read('scripts/release-' + name + '.md');
    assert.match(guide, /world\.homeRewards/);
    assert.ok(guide.includes('docs/联邦家园奖励协议.md'));
  }
  assert.ok(read('scripts/build-release.py').includes('docs/联邦家园奖励协议.md'));
  const contract = read('docs/联邦家园奖励协议.md');
  for (const mode of ['server', 'legacy-local', 'legacy-monster', 'unknown']) {
    assert.ok(contract.includes('| `'+ mode + '` |'));
  }
});
