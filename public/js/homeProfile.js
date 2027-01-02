// 主世界与作品外壳共用的资料面板。审批信息只留在外壳，不写入 SDK 的 user/character。
(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const panel = byId('pf-main');
  const note = byId('pf-home-policy');
  const save = byId('save-profile-btn');
  const label = byId('pf-save-label');
  const basic = document.querySelector('#profile-nav button[data-page="1"]');
  const entry = byId('btn-profile') || byId('hudUser');
  const fields = ['nickname', 'bio', 'realname', 'email'].map(key => byId('profile-' + key));
  const [nickname, bio, realname, email] = fields;
  const text = (zh, en) => PlayerText.locale() === 'en-US' ? en : zh;
  let active, reminder, toastTimer;

  const style = document.createElement('style');
  style.textContent = `
    #pf-main:not([data-profile="home"]) .pf-head p:is(.pf-t1,.pf-t2),
    #pf-main:not([data-profile="home"])[data-page="2"] #save-profile-btn,
    #pf-main[data-profile="readonly"] #save-profile-btn,
    #save-profile-btn.is-hidden { display:none }
    #btn-profile.pf-review { outline:2px solid #ffd56d; outline-offset:3px }
    #hudUser.pf-review::before, #profile-nav .pf-review::after {
      content:""; display:inline-block; flex:none; width:7px; height:7px;
      border-radius:50%; margin-right:4px; background:#ffd56d }
    #pf-home-policy { margin:0 0 16px; padding:12px; border:1px solid #34564c;
      border-radius:12px; color:#c3e3d6; background:#11251f; font-size:13px;
      line-height:1.55; overflow-wrap:anywhere }
    #pf-home-policy strong { color:#ffdb8a }
    #pf-home-policy .pf-compare { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(185px,100%),1fr));
      gap:8px; margin:10px 0 }
    .pf-compare > div { background:#081713; border-radius:8px; padding:10px }
    .pf-compare b { color:#66e5ac }
    .pf-compare small { display:block; color:#9eb9b0; margin-top:5px }
    .pf-compare bdi { display:block; white-space:pre-wrap; color:#eefbf4 }
    #pf-home-policy .pf-decisions { display:flex; flex-wrap:wrap; align-items:center; gap:8px }
    #pf-home-policy button { min-height:36px; height:auto; white-space:normal; padding:8px 14px }
    #pf-home-policy button:disabled, #profile-form :disabled { opacity:.7 }
    #pf-notice { position:fixed; z-index:5001; bottom:calc(24px + env(safe-area-inset-bottom));
      left:50%; transform:translateX(-50%); box-sizing:border-box; max-width:min(92vw,500px);
      width:max-content; padding:12px 18px; border:1px solid #437960; border-radius:12px;
      background:#0d201af5; color:#e0fff0; font:14px/1.5 system-ui,sans-serif;
      text-align:center; overflow-wrap:anywhere; pointer-events:none }
  `;
  document.head.appendChild(style);

  function add(parent, tag, value, className) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value != null) el.textContent = value;
    parent.appendChild(el);
    return el;
  }

  const toast = add(document.body, 'div');
  toast.id = 'pf-notice';
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  function notify(message, duration = 5000) {
    clearTimeout(toastTimer);
    toast.hidden = false;
    toast.textContent = message;
    toastTimer = setTimeout(() => { toast.hidden = true; }, duration);
  }

  function mark(policy) {
    const pending = policy?.mode === 'home' && !!policy.pending?.id;
    reminder = !active && pending;
    entry.classList.toggle('pf-review', pending);
    basic.classList.toggle('pf-review', pending);
  }

  function remind() {
    if (!reminder) return;
    reminder = false;
    notify(text('有资料修改待确认，请打开个人资料中的「基本资料」。',
      'Review a pending change in Profile → Basic Info.'));
  }

  function compare(parent, title, values) {
    const col = add(parent, 'div');
    add(col, 'b', title);
    add(col, 'small', text('昵称', 'Nickname'));
    add(col, 'bdi', values.name);
    add(col, 'small', text('简介（个性签名）', 'Bio'));
    add(col, 'bdi', values.bio || text('（空）', '(empty)'));
  }

  // 切换语言时只重绘说明和已保存的对照值，保留玩家正在编辑的内容。
  function render() {
    if (!active) return;
    const { policy, current } = active;
    const { mode, homeName, pending } = policy;
    label.textContent = mode === 'visit' ? text('提交家园', 'Send to home') : text('保存', 'Save');
    note.replaceChildren();
    note.hidden = mode === 'home' && !pending?.id;
    if (mode === 'visit') {
      add(note, 'strong', text('家园确认后生效', 'Home approval required'));
      if (homeName) add(note, 'bdi', ' · ' + homeName);
      add(note, 'div', text('这里只能提交昵称和简介。请在 24 小时内回家园打开个人资料确认，确认前资料保持不变。',
        'Only your nickname and bio can be submitted here. Review them in your home profile within 24 hours. Nothing changes until you approve.'));
    } else if (mode === 'readonly') {
      note.textContent = text('当前会话只能查看资料。请直接登录家园修改。', 'This profile is read-only. Sign in directly to your home world to edit it.');
    } else if (pending?.id) {
      add(note, 'strong', text('待确认的资料修改', 'Pending profile change'));
      add(note, 'div', text('提交来源', 'Submitted from') + ' · ' + (pending.fromWorldName || text('其他世界', 'Another world')));
      const grid = add(note, 'div', null, 'pf-compare');
      compare(grid, text('家园当前资料', 'Current home profile'), current);
      compare(grid, text('外站建议', 'Proposed changes'), pending);
      const actions = add(note, 'div', null, 'pf-decisions');
      for (const [decision, title] of [['accept', text('确认更新家园', 'Update home profile')], ['reject', text('忽略', 'Ignore')]]) {
        const button = add(actions, 'button', title, decision === 'accept' ? 'pf-save' : 'pf-btn');
        button.id = 'pf-home-' + decision;
        button.type = 'button';
        button.disabled = active.busy;
        button.addEventListener('click', () => active?.policy.pending === pending && submit(decision));
      }
    }
    const scroll = byId('profile-scroll');
    panel.classList.toggle('has-more', scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 6);
  }

  function lock(busy) {
    const { mode } = active.policy;
    active.busy = busy;
    save.disabled = busy || mode === 'readonly';
    fields.forEach(input => {
      const privateField = input === realname || input === email;
      const hide = privateField && mode !== 'home';
      if (privateField) input.closest('.pf-fld').hidden = hide;
      input.disabled = save.disabled || hide;
    });
    note.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  }

  async function refresh(view, opening) {
    try {
      const data = await view.read();
      if (view !== active) return;
      const c = data.character || {};
      const u = data.user || {};
      // 未升级的本站接口无 profilePolicy，保留原有本地编辑。无法识别的新模式只读。
      const policy = data.profilePolicy ?? { mode: window.FederationTravel?.managed?.() ? 'readonly' : 'home' };
      view.policy = ['home', 'visit', 'readonly'].includes(policy.mode) ? policy : { mode: 'readonly' };
      const home = view.policy.mode === 'home';
      view.current = { name: c.name || '', bio: c.bio || '' };
      nickname.value = view.current.name;
      bio.value = view.current.bio;
      realname.value = home ? c.realname || '' : '';
      view.originalEmail = home ? c.user_email || u.email || '' : '';
      email.value = view.originalEmail;
      byId('profile-userid').textContent = String(data.userId || u.id || c.user_id || view.userId || '').slice(0, 8) + '...';
      byId('profile-level').textContent = c.level || 1;
      const joined = c.created_at || c.createdAt;
      byId('profile-joindate').textContent = joined ? new Date(joined).toLocaleDateString(PlayerText.locale()) : '-';
      const title = byId('pf-name-text');
      title.removeAttribute('data-i18n');
      title.textContent = c.name || u.username || '-';
      panel.dataset.profile = view.policy.mode;
      mark(view.policy);
      lock(false);
      render();
      if (opening && home && view.policy.pending?.id) basic.click();
      if (c.name) view.updatePublic(c.name, c.bio || '');
    } catch (e) {
      if (view === active) notify(text('加载个人资料失败，请重新打开。', 'Unable to load your profile. Please reopen it.'));
    }
  }

  function close() {
    active = null;
    note.hidden = true;
    note.replaceChildren();
    fields.forEach(input => { input.value = ''; });
    save.disabled = true;
  }

  function open(options) {
    close();
    active = { ...options, policy: { mode: 'readonly' } };
    panel.dataset.profile = 'readonly';
    label.removeAttribute('data-i18n');
    lock(true);
    return refresh(active, true);
  }

  async function submit(decision) {
    const view = active;
    if (!view || view.busy || view.policy.mode === 'readonly') return;
    const visit = view.policy.mode === 'visit';
    let body;
    if (decision) {
      if (visit || !view.policy.pending?.id) return;
      body = { decision, pendingId: view.policy.pending.id };
    } else {
      const name = nickname.value.trim();
      if (!name) return notify(text('昵称不能为空', 'Enter a nickname.'));
      if (!visit && view.originalEmail && !email.value.trim()) {
        return notify(text('邮箱不能为空，请在账号信息中填写有效邮箱。', 'Enter a valid email address in Account Info.'));
      }
      if (visit && !window.confirm(text('将昵称和简介提交给家园？需在 24 小时内回家园确认才会生效。',
        'Send this nickname and bio to your home world? You must approve them there within 24 hours before they take effect.'))) return;
      if (!visit && view.policy.pending?.id && !window.confirm(text('直接保存当前表单将忽略待确认的外站建议。确定保存？',
        'Saving this form will discard the pending changes from the other world. Save anyway?'))) return;
      body = visit ? { name, bio: bio.value, confirmHome: true }
        : { name, bio: bio.value, realname: realname.value };
      if (!visit && email.value.trim()) body.email = email.value.trim();
    }
    lock(true);
    try {
      const result = await view.write(body);
      if (active !== view) return;
      if (!result?.success || (visit && !result.pending)) throw new Error();
      mark(null);
      if (decision) {
        notify(decision === 'accept' ? text('家园资料已更新', 'Home profile updated.')
          : text('已忽略，家园资料未改动。', 'Ignored. Your home profile is unchanged.'));
        await refresh(view, false);
      } else {
        if (!visit) view.updatePublic(result.character?.name || body.name, result.character?.bio ?? body.bio);
        view.close();
        notify(visit ? text('已提交，尚未生效。请在 24 小时内回家园打开个人资料确认。',
          'Submitted for review. Open your home profile within 24 hours to approve the changes. They are not active yet.')
          : text('个人资料已保存', 'Profile saved.'), visit ? 7000 : 2500);
      }
    } catch (e) {
      if (active !== view) return;
      if (e.code === 'PROFILE_CONFLICT' && !decision) {
        lock(false);
        notify(visit ? text('家园资料已变更，请从家园重新传送。', 'Your home profile changed. Travel from your home world again.')
          : text('该邮箱已被其他账号使用。', 'That email address is already in use.'));
        return;
      }
      if (e.code === 'PROFILE_CONFLICT' || e.code === 'PROFILE_HOME_ONLY') {
        notify(e.code === 'PROFILE_CONFLICT'
          ? text('资料或建议已变更，请核对最新内容。', 'The profile or suggestion has changed. Check the latest details.')
          : text('请直接登录家园修改资料。', 'Sign in directly to your home world to edit your profile.'));
        await refresh(view, false);
        return;
      }
      lock(false);
      notify(e.code === 'PROFILE_INVALID' ? text('请检查资料的格式和长度。', 'Check the format and length of your profile.')
        : text('提交失败，请重试。', 'Unable to submit. Please try again.') + ' ' + (PlayerText.message(e.message, e.code) || ''));
    }
  }

  save.addEventListener('click', () => submit());
  window.addEventListener('genesis:locale', render);
  window.HomeProfile = { mark, remind, open, close };
})();
