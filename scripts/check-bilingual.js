// npm run check:i18n — read source only. Never execute page code or access a server.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '../public');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
// The public root also contains imported games with independent language packs.
// Recurse only through first-party scripts and partials.
function* files(dir, suffix) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const name = path.posix.join(dir, entry.name);
    if (entry.isFile() && name.endsWith(suffix)) yield name;
    if (dir && entry.isDirectory() && !['lib', 'libs', 'vendor'].includes(entry.name)) {
      yield* files(name, suffix);
    }
  }
}
const errors = new Set();
const warnings = new Set();
const references = { html: 0, i18n: 0, editor: 0, player: 0 };

// Both {name} (legacy code) and {{name}} (i18n.tp) exist in the site.
function checkPair(where, zh, en) {
  const tokens = s => (s.match(/\{\{?[\w.-]+\}\}?/g) || []).sort().join(' ');
  if (tokens(zh) !== tokens(en)) {
    errors.add(where + ' 占位符不一致，中文 [' + tokens(zh) + ']，英文 [' + tokens(en) + ']');
  }
}

function flatten(dict, prefix = '', result = new Map()) {
  for (const [key, value] of Object.entries(dict)) {
    const name = prefix + key;
    if (typeof value === 'string') result.set(name, value);
    else if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, name + '.', result);
    else errors.add(name + ' 应为字符串或翻译分组');
  }
  return result;
}

// Count suffixes are intentionally omitted in English.
const omittedUnits = new Set(['adminWorld.agUnitTracks', 'adminWorld.agUnitKeyframes', 'adminWorld.agUnitMeshes']);
function checkDictionary(label, zh, en) {
  for (const key of new Set([...zh.keys(), ...en.keys()])) {
    const where = label + ' ' + key;
    if (!zh.get(key)?.trim()) errors.add(where + ' 缺少中文');
    else if (!en.has(key) || (!en.get(key).trim() && !omittedUnits.has(key))) errors.add(where + ' 缺少英文');
    else checkPair(where, zh.get(key), en.get(key));
  }
  return zh;
}

const shared = checkDictionary('public/i18n',
  flatten(JSON.parse(read('i18n/zh-CN.json'))), flatten(JSON.parse(read('i18n/en-US.json'))));

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
function visit(node, callback) {
  callback(node);
  ts.forEachChild(node, child => visit(child, callback));
}

// Only literal dictionary entries are allowed here. Read escaped quotes and newlines
// from the syntax tree in the same way as runtime JavaScript.
function dictionary(source, variable) {
  function entries(obj) {
    const values = Object.create(null);
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop) || !prop.name.text) throw Error('无法读取词典条目 ' + prop.getText());
      const key = prop.name.text;
      if (Object.hasOwn(values, key)) errors.add(source.fileName + ' ' + variable + ' 重复键 ' + key);
      const value = prop.initializer;
      if (ts.isObjectLiteralExpression(value)) values[key] = entries(value);
      else if (ts.isStringLiteralLike(value)) values[key] = value.text;
      else errors.add(source.fileName + ' ' + key + ' 需要静态译文');
    }
    return values;
  }
  let result;
  visit(source, node => {
    if (ts.isVariableDeclaration(node) && node.name.text === variable &&
        node.initializer && ts.isObjectLiteralExpression(node.initializer)) result = entries(node.initializer);
  });
  if (!result) throw Error(source.fileName + ' 找不到词典 ' + variable);
  return result;
}

const playerSource = parse('i18n/player.js', read('i18n/player.js'));
const player = flatten(dictionary(playerSource, 'en'));
for (const [key, value] of player) {
  if (!value.trim()) errors.add('i18n/player.js ' + key + ' 缺少英文');
  checkPair('i18n/player.js ' + key, key, value);
}
for (const [code, key] of Object.entries(dictionary(playerSource, 'errorCodes'))) {
  if (!player.has(key)) errors.add('i18n/player.js ' + code + ' 缺少英文 ' + key);
}

function scan(file) {
  const source = read(file);
  const location = index => 'public/' + file + ':' + source.slice(0, index).split('\n').length;
  let messages = shared;
  if (file === 'subscription.html') {
    const dict = dictionary(parse('js/subscription.js', read('js/subscription.js')), 'subscriptionMessages');
    messages = checkDictionary(file, flatten(dict.zh), flatten(dict.en));
  }
  function reference(kind, key, index) {
    references[kind]++;
    const dict = kind === 'player' ? player : messages;
    if (!dict.has(key)) errors.add(location(index) + ' 找不到 ' + kind + ' 翻译键 ' + JSON.stringify(key));
  }
  function attributes(html, offset) {
    for (const match of html.matchAll(/\bdata-(i18n|pt)(?:-title|-placeholder|-aria-label|-loading)?\s*=\s*(["'])(.*?)\2/g)) {
      const [, type, , key] = match;
      if (/\$\{/.test(key) || (type === 'i18n' && !/^[\w.-]*$/.test(key))) continue;
      reference(type === 'pt' ? 'player' : 'html', key, offset + match.index);
    }
  }
  function script(code, offset) {
    if (!/PlayerText|data-(?:i18n|pt)|\bi18n\b|\bweTp?\b/.test(code)) return;
    const tree = parse(file, code);
    if (file === 'admin_login.html' && /const\s+i18n\s*=/.test(code)) {
      const dict = dictionary(tree, 'i18n');
      messages = checkDictionary(file, flatten(dict.zh), flatten(dict.en));
    }
    visit(tree, node => {
      if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        if (node.text.includes('data-')) attributes(node.text, offset + node.getStart() + 1);
      }
      if (!ts.isCallExpression(node)) return;
      const name = node.expression.getText(tree).replaceAll('?.', '.').replace(/^window\./, '');
      let kind, arg = 0;
      if (name === 'weT' || name === 'weTp') kind = 'editor';
      else if (name === 'i18n.t' || name === 'i18n.tp') kind = 'i18n';
      else if (/^PlayerText\.(t|labelHtml|bind|contentHtml)$/.test(name)) {
        kind = 'player';
        if (name === 'PlayerText.bind') arg = 1;
        if (name === 'PlayerText.contentHtml') arg = 2;
      } else return;
      // Dynamic content is not a dictionary key. Check both literal branches of a ternary.
      function literal(value) {
        if (!value) return;
        if (ts.isConditionalExpression(value)) {
          literal(value.whenTrue);
          literal(value.whenFalse);
        } else if (ts.isStringLiteralLike(value)) {
          reference(kind, (kind === 'editor' ? 'worldEditor.' : '') + value.text, offset + value.getStart());
        }
      }
      literal(node.arguments[arg]);
    });
  }
  if (file.endsWith('.js')) return script(source, 0);
  const html = source.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi,
    (block, tag, body, offset) => {
      if (tag?.toLowerCase() === 'script') script(body, offset + block.indexOf('>') + 1);
      return block.replace(/[^\n]/g, ' ');
    });
  attributes(html, 0);
  // Limit advice to static button labels on shared-locale pages. Buttons can also be
  // translated in JavaScript, so these findings are review hints, not build failures.
  if (!source.includes('i18n/i18n.js') && !file.startsWith('partials/')) return;
  for (const match of html.matchAll(/<button\b(?:"[^"]*"|'[^']*'|[^'">])*?>([\s\S]*?)<\/button\s*>/gi)) {
    const label = match[1].replace(/<[^>]+>/g, ' ').trim().replace(/\s+/g, ' ');
    if (/\bdata-(?:i18n|pt|(?:[\w-]+-)?en)\s*=/i.test(match[0]) || /^(中文|English)$/.test(label)) continue;
    if (/[\p{Script=Han}]|[a-z]{3}/iu.test(label)) {
      warnings.add(location(match.index) + ' 按钮「' + label + '」未标记翻译，请添加 data-i18n 或确认脚本已翻译');
    }
  }
}

for (const file of [...files('', '.html'), ...files('partials', '.html'), ...files('js', '.js'), ...files('i18n', '.js')]) scan(file);
for (const message of warnings) console.warn('[提醒] ' + message);
for (const message of errors) console.error('[错误] ' + message);
console.log('语言包 ' + shared.size + ' 键，玩家词典 ' + player.size + ' 键。检查引用数', references);
console.log('错误 ' + errors.size + '，提醒 ' + warnings.size);
if (errors.size) process.exitCode = 1;
