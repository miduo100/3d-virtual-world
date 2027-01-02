// Offline checks for both profile adapters and the shared panel. Run with node --test.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const read = file => require('node:fs').readFileSync(require('node:path').join(__dirname, '../public', file), 'utf8');

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.events = {};
    this.dataset = {};
    this.row = {};
    this.classes = new Set();
    this.classList = { toggle: (key, on) => on ? this.classes.add(key) : this.classes.delete(key) };
  }
  set innerHTML(_) { assert.fail('Profile data must be rendered as text'); }
  set textContent(v) { this.children = []; this.valueText = String(v); }
  get textContent() { return (this.valueText || '') + this.children.map(c => c.textContent).join(''); }
  appendChild(el) { this.children.push(el); }
  replaceChildren() { this.textContent = ''; }
  closest() { return this.row; }
  querySelectorAll(tag) { return this.children.flatMap(c => c.tag === tag ? [c] : c.querySelectorAll(tag)); }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  addEventListener(type, cb) { this.events[type] = cb; }
  click() { if (!this.disabled) { this.clicked = true; return this.events.click?.(); } }
}

const proposal = { id: 'suggestion', fromWorldName: 'World <img src=x>', name: 'New <b>', bio: '' };
function panel(scene, policy) {
  const html = read(scene ? 'play.html' : 'index.html');
  const adapter = scene ? 'playShell' : 'main';
  const scripts = [...html.matchAll(/<script src="\/?js\/(homeProfile|main|playShell|federationTravel)\.js\?v=20270102-(?:profile10|bag11|home12|home13|ml1|ml2)"/g)].map(m => m[1]);
  assert.deepEqual(scripts, ['federationTravel', 'homeProfile', adapter]);
  const nodes = Object.fromEntries([...html.matchAll(/\bid="([\w-]+)"/g)].map(m => [m[1], new Element('div')]));
  const basic = new Element('button');
  const document = {
    head: new Element('head'), body: new Element('body'), createElement: tag => new Element(tag),
    getElementById: id => nodes[id], querySelector: () => basic
  };
  const f = {
    locale: 'zh-CN', calls: [], prompts: [], reads: 0, accepted: false, closed: false, basic,
    save: nodes['save-profile-btn'], note: nodes['pf-home-policy'], name: nodes['profile-nickname'],
    bio: nodes['profile-bio'], email: nodes['profile-email'], realname: nodes['profile-realname'],
    badge: nodes[scene ? 'hudUser' : 'btn-profile'],
    data: {
      character: { name: 'Original', bio: 'Old bio', realname: 'Private', ...(!scene && { user_email: 'a@example.test' }) },
      user: scene ? { id: 'owner', email: 'a@example.test' } : undefined,
      profilePolicy: policy
    }
  };
  const get = () => { f.reads++; return structuredClone(f.data); };
  const put = (method, path, body) => {
    f.calls.push({ method, path, body: structuredClone(body) });
    if (f.submit) return f.submit();
    if (body.confirmHome) return { success: true, pending: true };
    if (body.decision === 'accept') Object.assign(f.data.character, { name: proposal.name, bio: proposal.bio });
    f.data.profilePolicy = { mode: 'home' };
    return { success: true };
  };
  const close = () => { f.closed = true; w.HomeProfile.close(); };
  const character = { name: 'Original' };
  const w = vm.createContext({
    document, setTimeout() {}, clearTimeout() {},
    addEventListener(type, handler) { if (type === 'genesis:locale') f.switch = () => { f.locale = 'en-US'; handler(); }; },
    confirm(msg) { f.prompts.push(msg); return f.accepted; },
    PlayerText: { locale: () => f.locale, t: key => key, message: x => x },
    FederationTravel: { managed: () => f.managed },
    localStorage: { getItem: key => key === 'userId' ? 'owner' : 'character' },
    GAME_STATE: { characterId: 'character', characterData: { character } }, gameWorld: null,
    state: { token: 'session', character }, updateHud() {},
    API: { getCharacter: get, request: put },
    apiFetch: (path, opts) => opts ? put(opts.method, path, opts.body) : get(),
    closeProfilePanel: close, closeProfilePage: close, loadProfileTemplates() {}, loadCharacterTemplates() {}
  });
  w.window = w;
  vm.runInContext(read('js/homeProfile.js'), w);
  // Run each page's real adapter without starting WebGL or the scene iframe.
  const entry = read('js/' + adapter + '.js').match(/^( *)async function loadProfileData\(\) \{[\s\S]+?^\1\}/m)[0];
  f.open = vm.runInContext('(' + entry + ')', w);
  f.ui = w.HomeProfile;
  f.character = character;
  f.toast = document.body.children[0];
  f.path = scene ? '/api/scene/profile' : '/users/character/character/profile';
  return f;
}

for (const scene of [false, true]) {
  const page = scene ? 'scene' : 'world';
  test(page + ' / visitor confirms just the public fields, can cancel, and keeps drafts across locale switches', async () => {
    const f = panel(scene, { mode: 'visit', homeName: 'World A' });
    await f.open();
    assert.match(f.note.textContent, /World A/);
    assert.match(f.note.textContent, /24 小时/);
    for (const field of [f.realname, f.email]) {
      assert.ok(field.disabled && field.row.hidden);
      assert.equal(field.value, '');
    }
    f.name.value = ' New ';
    f.bio.value = '';
    await f.save.click();
    assert.equal(f.calls.length, 0);
    f.switch();
    assert.match(f.note.textContent, /Home approval required/);
    f.accepted = true;
    await f.save.click();
    assert.equal(f.prompts.length, 2);
    assert.deepEqual(f.calls, [{ method: 'PUT', path: f.path, body: { name: 'New', bio: '', confirmHome: true } }]);
    assert.equal(f.character.name, 'Original');
    assert.ok(f.closed);
    assert.match(f.toast.textContent, /24 hours/);
  });

  for (const decision of ['accept', 'reject']) {
    test(page + ' / ' + decision + ' uses only the displayed suggestion ID and reloads the home profile', async () => {
      const f = panel(scene, { mode: 'home', pending: proposal });
      f.ui.mark(f.data.profilePolicy);
      f.ui.remind();
      assert.match(f.toast.textContent, /待确认/);
      assert.ok(f.badge.classes.has('pf-review'));
      await f.open();
      assert.ok(f.basic.clicked);
      for (const value of ['Original', 'Old bio', proposal.name, proposal.fromWorldName, '（空）']) {
        assert.ok(f.note.textContent.includes(value));
      }
      f.switch();
      assert.match(f.note.textContent, /Proposed changes/);
      const buttons = f.note.querySelectorAll('button');
      const result = buttons[decision === 'accept' ? 0 : 1].click();
      await f.save.click();
      await result;
      assert.deepEqual(f.calls, [{ method: 'PUT', path: f.path, body: { decision, pendingId: proposal.id } }]);
      assert.equal(f.reads, 2);
      assert.ok(!f.closed && f.note.hidden && !f.badge.classes.has('pf-review'));
      assert.equal(f.character.name, decision === 'accept' ? proposal.name : 'Original');
      assert.equal(f.character.bio, decision === 'accept' ? '' : 'Old bio');
      assert.equal(f.bio.value, decision === 'accept' ? '' : 'Old bio');
      assert.equal(f.email.value, 'a@example.test');
    });
  }

  test(page + ' / legacy local profile keeps full save, legacy visitor and readonly sessions cannot save', async () => {
    const f = panel(scene);
    await f.open();
    await f.save.click();
    assert.deepEqual(f.calls, [{ method: 'PUT', path: f.path,
      body: { name: 'Original', bio: 'Old bio', email: 'a@example.test', realname: 'Private' } }]);
    for (const policy of [undefined, { mode: 'readonly' }, { mode: 'unknown' }]) {
      f.managed = true;
      f.data.profilePolicy = policy;
      await f.open();
      assert.ok(f.email.row.hidden && f.realname.row.hidden && f.save.disabled && f.name.disabled && f.bio.disabled);
      assert.match(f.note.textContent, /直接登录家园/);
      await f.save.click();
      assert.equal(f.calls.length, 1);
    }
  });
}

test('saving locally warns about discarding an existing suggestion, conflicts refresh the comparison', async () => {
  const f = panel(false, { mode: 'home', pending: proposal });
  await f.open();
  await f.save.click();
  assert.match(f.prompts[0], /忽略/);
  assert.equal(f.calls.length, 0);
  f.submit = () => {
    f.data.profilePolicy.pending = { ...proposal, name: 'Newer' };
    throw Object.assign(new Error(), { code: 'PROFILE_CONFLICT' });
  };
  await f.note.querySelectorAll('button')[0].click();
  assert.match(f.toast.textContent, /已变更/);
  assert.match(f.note.textContent, /Newer/);
  assert.equal(f.character.name, 'Original');
});

test('local email is preserved on a blank edit, optional if already absent, and conflicts keep edits', async () => {
  const f = panel(false, { mode: 'home' });
  await f.open();
  f.email.value = '';
  await f.save.click();
  assert.equal(f.calls.length, 0);
  f.email.value = 'used@example.test';
  f.name.value = 'My draft';
  f.submit = () => { throw Object.assign(new Error(), { code: 'PROFILE_CONFLICT' }); };
  await f.save.click();
  assert.match(f.toast.textContent, /邮箱/);
  assert.equal(f.name.value, 'My draft');
  assert.ok(!f.save.disabled);
  f.data.character.user_email = null;
  await f.open();
  f.submit = null;
  await f.save.click();
  assert.equal('email' in f.calls[1].body, false);
});
