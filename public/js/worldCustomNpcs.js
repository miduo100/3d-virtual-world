/* Shared main-world NPCs. Appearance and interaction are independent. */
(function () {
  'use strict';
  const api = '/api/custom-npc/';
  const catalog = new Map(window.NpcStudio.list.map(shape => [shape.id, shape]));
  const imagePalette = { tint: '#c8f8de', ink: '#18564a' };
  const imagePath = /^\/uploads\/custom-npcs\/[a-f0-9-]{36}\.webp$/;
  const isImage = n => n.appearance_type === 'image';
  const palette = n => isImage(n) ? imagePalette : catalog.get(n.shape_id);
  const petOpen = () => document.getElementById('pet-upload-overlay')?.style.display === 'flex';
  const blocked = () => window.__sceneOverlayOpen || petOpen() || !!document.getElementById('loginBtn');
  const actors = new Map();
  const raf = window.requestAnimationFrame.bind(window);
  const ray = new THREE.Raycaster();
  const locale = () => window.i18n?.getCurrentLocale?.() === 'en-US' ? 'en-US' : 'zh-CN';
  const tr = (zh, en) => locale() === 'en-US' ? en : zh;
  // Read translations without changing the source records compared by refresh().
  const field = (row, key) => row.translations?.[locale()]?.[key] || row[key] || '';
  const token = () => window.GAME_STATE?.isGuest ? '' : localStorage.getItem('token');
  const pos = () => window.player?.position;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  let world, canvas, roster = [], nearest, chat, loading, lastScan = 0, lastFrame = 0;
  let nextPoll = 0, petOwnerId = null;

  async function refresh() {
    if (!world || loading) return;
    nextPoll = performance.now() + 12000;
    const req = loading = new AbortController();
    const timeout = setTimeout(() => req.abort(), 10000);
    try {
      const res = await fetch(api + 'active', {cache: 'no-store', signal: req.signal});
      if (!res.ok) return;
      const rows = await res.json();
      if (loading !== req || !Array.isArray(rows)) return;
      roster = rows.filter(n => ['chat', 'chat_pet', 'pet_upload'].includes(n.click_action) &&
        (isImage(n) ? imagePath.test(n.image_url) : catalog.has(n.shape_id)) &&
        n.position && [n.position.x, n.position.z].every(Number.isFinite));
      const fresh = new Map(roster.map(n => [n.id, n]));
      for (const [id, actor] of actors) {
        if (!actor.group.actorEdit?.editing && JSON.stringify(actor.data) !== JSON.stringify(fresh.get(id))) remove(actor);
      }
      lastScan = 0;
    } catch (e) {
      if (!req.signal.aborted) console.warn('[WorldCustomNpcs] refresh failed', e);
    } finally {
      clearTimeout(timeout);
      if (loading === req) loading = null;
    }
  }

  function drawNameplate(map, name, color) {
    const c = map.image;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.font = '600 42px system-ui, sans-serif';
    const width = Math.min(508, ctx.measureText(name).width + 64);
    ctx.fillStyle = 'rgba(11,25,36,.86)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect((512 - width) / 2, 6, width, 76, 38);
    else ctx.rect((512 - width) / 2, 6, width, 76);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(name, 256, 45, width - 40);
    map.needsUpdate = true;
  }

  // The label is a depth-tested sprite, so walls can occlude it.
  function nameplate(name, color) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 88;
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    drawNameplate(map, name, color);
    const badge = new THREE.Sprite(new THREE.SpriteMaterial({map, depthWrite: false, toneMapped: false}));
    badge.scale.set(2.75, .473, 1);
    badge.position.y = 2.18;
    return badge;
  }

  function ground(a, now) {
    const p = a.group.position;
    const spawn = world.spawnPoint?.position;
    const reference = spawn && distance(p, spawn) <= 2 ? spawn.y : a.data.position.y;
    const h = world.getGroundHeight?.({x: p.x, y: (reference || 0) + 2, z: p.z});
    if (Number.isFinite(h)) p.y = h;
    a.groundAt = now + 1500;
  }

  // A single transparent sprite pivots around its feet. Its texture is attached
  // before _ownResources collects the material, even if decoding is still pending.
  function imageCharacter(data, badge) {
    const map = new THREE.Texture();
    map.colorSpace = THREE.SRGBColorSpace;
    const root = new THREE.Mesh(new THREE.PlaneGeometry(1,1).translate(0,.5,0), new THREE.MeshBasicMaterial({
      side: THREE.DoubleSide,
      map, transparent: true, alphaTest: .025, depthWrite: false, toneMapped: false
    }));

    root.position.y = .025;
    root.visible = false;
    badge.position.y = 1.25;
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      const w = image.naturalWidth, h = image.naturalHeight;
      if (!w || !h) return;
      const ratio = Math.min(2.15 / w, 1.85 / h);
      root.scale.set(w * ratio, h * ratio, 1);
      badge.position.y = Math.max(.75, root.scale.y + .34);
      map.image = image;
      map.needsUpdate = true;
      root.visible = true;
    };
    // The nameplate stays active if a photo is temporarily unavailable.
    image.onerror = () => { root.visible = false; };
    image.src = data.image_url;
    return {
      root,
      dispose() {
        image.onload = image.onerror = null;
        if (!image.complete) image.removeAttribute('src');
      }
    };
  }

  function spawn(data) {
    const name = field(data, 'name');
    const badge = nameplate(name, palette(data).tint);
    const model = isImage(data) ? imageCharacter(data, badge) : NpcStudio.create(THREE, data.shape_id);
    const group = new THREE.Group();
    const {x, y, z} = data.position;
    world.setupEditableActor(group, 'custom-npc', data.id, 'NPC · ' + name, data.position);
    group.name = 'custom-npc-' + data.id;
    group.position.set(x, y || 0, z);
    const foot = new THREE.Mesh(new THREE.CircleGeometry(.42, 28),
      new THREE.MeshBasicMaterial({color: 0x102131, transparent: true, opacity: .19, depthWrite: false}));
    foot.rotation.x = -Math.PI / 2;
    foot.position.y = .018;
    group.add(model.root, badge, foot);
    const actor = {data, model, group, badge, release: world._ownResources(group), near: false,
      phase: Math.random() * 5, waveAt: -5000, speakUntil: 0, groundAt: 0, lastAnim: 0};
    if (data.auto_ground && !data.position.manualHeight) ground(actor, performance.now());
    actors.set(data.id, actor);
    world.scene.add(group);
    return actor;
  }

  function remove(a) {
    if (a.group.actorEdit?.editing) world.buildingManager?.deselectObject();
    if (chat?.actor === a) closeChat(false);
    if (press?.a === a) press = null;
    if (nearest === a) {
      nearest = null;
      hint.hidden = true;
    }
    a.group.removeFromParent();
    a.model.dispose?.();
    a.release();
    actors.delete(a.data.id);
  }

  function greet(a, key, now) {
    const text = field(a.data, key);
    a.waveAt = now;
    a.hintKey = key;
    a.hintUntil = now + 4800;
    if (text) a.speakUntil = now + Math.min(3600, 550 + text.length * 95);
  }

  function available(a) {
    const p = pos(), q = a.group.position;
    return p && Math.abs(p.y - q.y) <= 4 && distance(q, p) <= a.data.detect_range;
  }

  // Bound mesh creation and keep dormant NPCs as data only.
  function scan(now) {
    const p = pos();
    const wanted = roster.map(n => ({n, d: distance(p, n.position)}))
      .filter(({n, d}) => d < Math.max(36, n.detect_range + 3) + (actors.has(n.id) ? 6 : 0))
      .sort((a, b) => a.d - b.d).slice(0, 12);
    const ids = new Set(wanted.map(w => w.n.id));
    for (const a of actors.values()) if (!a.group.actorEdit.editing && !ids.has(a.data.id)) remove(a);
    let spawned = false;
    nearest = null;
    for (const {n, d} of wanted) {
      let a = actors.get(n.id);
      if (!a) {
        if (spawned) continue;
        spawned = true;
        a = spawn(n);
      }
      if (!available(a)) {
        if (chat?.actor === a) closeChat(false);
        a.near = false;
        continue;
      }
      if (!a.near && (n.greet_trigger === 'approach' || n.greet_trigger === 'both')) {
        greet(a, 'greeting', now);
      }
      a.near = true;
      if (!nearest || d < distance(p, nearest.data.position)) nearest = a;
    }
    updateHint(now);
  }

  function animate(a, now, dt) {
    const {data: n, group, model} = a;
    const p = pos(), home = n.position, q = group.position;
    const d = distance(p, home);
    if (d > 16 && !a.near && now - a.lastAnim < 85) return;
    a.lastAnim = now;
    a.badge.visible = d < 18 || a.near;

    // One small step toward a visitor. Never follow them away from the marker.
    if (!group.actorEdit.editing && n.approach_range > 0) {
      const step = a.near && d > 1.8 && d <= n.approach_range ? Math.min(1, d - 1.8) / d : 0;
      const ease = 1 - Math.exp(-dt * 3);
      const dx = home.x + (p.x - home.x) * step - q.x;
      const dz = home.z + (p.z - home.z) * step - q.z;
      q.x += dx * ease;
      q.z += dz * ease;
      if (Math.abs(dx) + Math.abs(dz) > .02 && a.groundAt - now < 1300) a.groundAt = 0;
    }
    if (!group.actorEdit.editing && !home.manualHeight && n.auto_ground && now >= a.groundAt) ground(a, now);
    if (isImage(n)) {
      if (group.actorEdit.rotated) model.root.quaternion.identity();
      else model.root.quaternion.copy(world.camera.quaternion);
      return;
    }
    if (!group.actorEdit.editing && !group.actorEdit.rotated && n.face_player && a.near && d > .1) {
      const dy = Math.atan2(p.x - q.x, p.z - q.z) - group.rotation.y;
      group.rotation.y += Math.atan2(Math.sin(dy), Math.cos(dy)) * (1 - Math.exp(-dt * 6));
    }
    const t = now * .001 + a.phase;
    const wave = (now - a.waveAt) / 2400;
    const speaking = a.speakUntil > now || (chat?.actor === a && chat.utterance);
    model.animate(t, wave >= 0 && wave < 1 ? wave : 0,
      speaking ? .54 - .31 * Math.cos(18 * t) - .14 * Math.cos(27 * t) : 0);
  }

  const hint = document.createElement('button');
  hint.type = 'button';
  hint.id = 'cnpc-hint';
  hint.hidden = true;
  hint.innerHTML = '<kbd>F</kbd><span><strong></strong><small></small></span>';
  hint.onclick = () => interact(nearest);
  document.body.append(hint);

  function priorInteraction() {
    return window.WorldDoors?._diag()?.nearest || window.WorldInteractions?._diag()?.nearest;
  }

  function updateHint(now) {
    hint.hidden = !nearest || !!chat || !!blocked();
    if (hint.hidden) return;
    const {click_action} = nearest.data;
    const name = field(nearest.data, 'name');
    const label = click_action === 'pet_upload'
      ? tr('找「' + name + '」新增宠物', 'Add a pet with ' + name)
      : tr('与「' + name + '」对话', 'Talk to ' + name);
    const extra = now < nearest.hintUntil ? field(nearest.data, nearest.hintKey) : '';
    if (hint.querySelector('strong').textContent !== label) hint.querySelector('strong').textContent = label;
    if (hint.querySelector('small').textContent !== extra) hint.querySelector('small').textContent = extra;
    hint.classList.toggle('cnpc-secondary', !!priorInteraction());
  }

  // Door > gameplay interaction > dialogue NPC > nearby video.
  document.addEventListener('keydown', e => {
    if (!nearest || chat || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey ||
        !/^[fF]$/.test(e.key) || e.isComposing || blocked() ||
        e.target?.matches?.('input,textarea,select') || e.target?.isContentEditable || e.target?.closest?.('dialog[open]') ||
        priorInteraction() || !available(nearest)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) interact(nearest);
  }, true);

  // Remember the target at pointer-down so dragging the camera cannot start a chat.
  let press;
  function onPress(e) {
    press = null;
    if (world.buildingManager?.isAdminMode || chat || e.button !== 0 || e.defaultPrevented || e.cancelBubble || blocked() || !world.camera) return;
    const nearby = [...actors.values()].filter(available);
    if (!nearby.length) return;
    const rect = canvas.getBoundingClientRect();
    ray.setFromCamera({x: (e.clientX - rect.left) * 2 / rect.width - 1,
      y: 1 - (e.clientY - rect.top) * 2 / rect.height}, world.camera);
    const hit = ray.intersectObjects(nearby.map(a => a.group), true).find(hit => hit.object.visible);
    if (!hit) return;
    let node = hit.object;
    while (node.parent && node.parent !== world.scene) node = node.parent;
    const a = nearby.find(actor => actor.group === node);
    if (!a) return;
    press = {a, x: e.clientX, y: e.clientY};
    e.stopImmediatePropagation();
  }

  function onTap(e) {
    const tap = press;
    press = null;
    if (!tap || chat || e.defaultPrevented || e.button !== 0 ||
        Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 8 || !actors.has(tap.a.data.id)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    interact(tap.a);
  }

  const dialog = document.createElement('dialog');
  dialog.id = 'cnpc-dialog';
  dialog.setAttribute('aria-labelledby', 'cnpc-name');
  dialog.innerHTML = [
    '<header><span class="cnpc-avatar" aria-hidden="true"></span>',
    '<div class="cnpc-id"><h2 id="cnpc-name"></h2><span></span></div>',
    '<button type="button" class="cnpc-voice"></button><button type="button" class="cnpc-close">×</button></header>',
    '<div class="cnpc-log" role="log" aria-live="polite"></div>',
    '<div class="cnpc-sound"><span role="status"></span><button type="button"></button></div>',
    '<button type="button" class="cnpc-add-pet" hidden></button>',
    '<div class="cnpc-quick"></div>',
    '<form><input type="text" maxlength="500" enterkeyhint="send" autocomplete="off"><button type="submit"></button></form>',
    '<div class="cnpc-guest"><span></span><button type="button"></button></div>'
  ].join('');
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const input = $('input'), log = $('.cnpc-log'), quick = $('.cnpc-quick');
  const voice = $('.cnpc-voice'), play = $('.cnpc-sound button');
  const canSpeak = !!(window.speechSynthesis && window.SpeechSynthesisUtterance);
  const send = $('form button');
  const addPet = $('.cnpc-add-pet');

  function updateSound() {
    const enabled = chat.actor.data.voice_enabled;
    voice.hidden = !enabled || !canSpeak;
    voice.setAttribute('aria-pressed', String(chat.voice));
    voice.textContent = chat.voice ? tr('自动朗读 · 开', 'Auto · On') : tr('自动朗读 · 关', 'Auto · Off');
    $('.cnpc-sound').hidden = !enabled;
    play.hidden = !canSpeak || !chat.lastReply;
    play.textContent = chat.utterance ? tr('■ 停止', '■ Stop') : tr('▷ 朗读回复', '▷ Read aloud');
    $('.cnpc-sound span').textContent = (!canSpeak || chat.soundError)
      ? tr('语音暂不可用，请阅读文字', 'Voice unavailable. Text is still available.') : '';
  }

  function stopVoice() {
    if (!chat?.utterance) return;
    chat.utterance = null;
    speechSynthesis.cancel();
    updateSound();
  }

  function readAloud() {
    stopVoice();
    if (!canSpeak || !chat?.lastReply || !chat.actor.data.voice_enabled || document.hidden) return;
    const text = chat.lastReply.textContent;
    const u = chat.utterance = new SpeechSynthesisUtterance(text);
    u.lang = /[\u3400-\u9fff]/.test(text) ? 'zh-CN' : 'en-US';
    chat.soundError = false;
    u.onend = u.onerror = e => {
      if (chat?.utterance !== u) return;
      chat.utterance = null;
      if (e.type === 'error') {
        chat.soundError = true;
        chat.voice = false;
      }
      updateSound();
    };
    try { speechSynthesis.speak(u); }
    catch { u.onerror({type: 'error'}); }
    updateSound();
  }
  play.onclick = () => chat.utterance ? stopVoice() : readAloud();
  voice.onclick = () => {
    chat.voice = !chat.voice;
    if (chat.voice) readAloud();
    else stopVoice();
    updateSound();
  };

  function line(kind, text) {
    const item = document.createElement('p');
    item.className = 'cnpc-' + kind;
    item.textContent = text;
    log.append(item);
    while (log.childElementCount > 80) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    return item;
  }

  function reply(text) {
    chat.lastReply = line('answer', text);
    chat.actor.speakUntil = performance.now() + Math.min(5000, 500 + text.length * 95);
    if (chat.voice) readAloud();
    updateSound();
    return chat.lastReply;
  }

  function controls() {
    const guest = !token() || chat.expired || chat.actor.data.click_action === 'pet_upload';
    $('form').hidden = guest;
    $('.cnpc-guest').hidden = !guest;
    send.disabled = !!chat.request || !input.value.trim();
    for (const b of quick.children) b.disabled = !!chat.request;
  }

  async function ask(message, question) {
    const s = chat;
    if (!s || s.request || !message || s.actor.data.click_action === 'pet_upload') return;
    const auth = !s.expired && token();
    controls();
    if (!auth && !question) return;
    stopVoice();
    line('mine', message);
    if (!question) input.value = '';
    if (!auth) return reply(field(question, 'answer'));

    const req = s.request = new AbortController();
    const pending = line('waiting', tr('正在回复…', 'Thinking…'));
    const timeout = setTimeout(() => req.abort(), 45000);
    controls();
    try {
      const result = await fetch(api + encodeURIComponent(s.actor.data.id) + '/chat', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + auth},
        body: JSON.stringify({message, locale: locale(), question_id: question?.id, session_id: s.sessionId,
          character_id: window.GAME_STATE?.characterId || localStorage.getItem('characterId') || undefined}),
        signal: req.signal
      });
      const body = await result.json().catch(() => ({}));
      if (s !== chat) return;
      pending.remove();
      if (result.status === 401 || result.status === 403) {
        s.expired = true;
        if (question) reply(field(question, 'answer'));
        else line('notice', tr('请重新登录后继续提问。', 'Sign in again to continue.'));
      } else if (result.ok && body.reply) {
        reply(body.reply);
      } else {
        line('notice', body.error || tr('暂时无法回复，请稍后重试。', 'No reply yet. Please try again.'));
      }
    } catch {
      if (s !== chat) return;
      pending.remove();
      line('notice', tr('连接失败，请稍后重试。', 'Connection failed. Please try again.'));
      if (!question && !input.value) input.value = message;
    } finally {
      clearTimeout(timeout);
      if (s === chat) {
        s.request = null;
        controls();
      }
    }
  }

  function localizeChat() {
    if (!chat) return;
    const n = chat.actor.data;
    const name = field(n, 'name');
    const petOnly = n.click_action === 'pet_upload';
    $('#cnpc-name').textContent = name;
    $('.cnpc-id span').textContent = field(n, 'tag') || tr('世界居民', 'World resident');
    const avatar = $('.cnpc-avatar');
    if (!avatar.childElementCount) avatar.textContent = n.avatar_emoji || Array.from(name)[0];
    // Only the opening line is live content. Keep the conversation and draft intact.
    const greeting = n.greet_trigger !== 'none' && field(n, 'greeting');
    const opening = greeting || (petOnly
      ? tr('在这里可以用照片创建你的宠物。', 'Use photos to create your pet here.')
      : tr('开始与「' + name + '」对话', 'Chat with ' + name));
    if (!chat.opening) chat.opening = greeting ? reply(greeting) : line('notice', opening);
    else if (chat.opening.textContent !== opening) {
      if (chat.lastReply === chat.opening) stopVoice();
      chat.opening.textContent = opening;
    }
    for (let i = 0; i < quick.children.length; i++) {
      quick.children[i].textContent = field(n.quick_questions[i], 'question');
    }
    if (chat.request) $('.cnpc-waiting').textContent = tr('正在回复…', 'Thinking…');
    $('.cnpc-close').setAttribute('aria-label', tr('结束对话', 'End conversation'));
    input.placeholder = tr('想问点什么？', 'Ask a question…');
    input.setAttribute('aria-label', input.placeholder);
    send.textContent = tr('发送', 'Send');
    addPet.textContent = tr('新增宠物', 'Add a pet');
    $('.cnpc-guest span').textContent = petOnly
      ? tr('登录后即可上传照片，新增宠物', 'Sign in to add a pet using photos')
      : tr('登录后可以自由提问', 'Sign in to ask your own questions');
    $('.cnpc-guest button').textContent = tr('登录', 'Sign in');
    updateSound();
  }

  // Mobile keyboards resize the visual viewport without changing the layout viewport.
  function fitKeyboard() {
    const v = window.visualViewport;
    if (!chat || !v) return;
    dialog.style.setProperty('--visible-height', v.height + 'px');
    dialog.style.setProperty('--keyboard-height', Math.max(0, innerHeight - v.height - v.offsetTop) + 'px');
  }
  window.visualViewport?.addEventListener('resize', fitKeyboard);
  window.visualViewport?.addEventListener('scroll', fitKeyboard);

  function stopMovement() {
    if (window.KEYS) for (const key of Object.keys(window.KEYS)) window.KEYS[key] = false;
    if (window.MOUSE) window.MOUSE.isDragging = false;
    if (typeof mobileControls !== 'undefined' && mobileControls?.joystickActive) {
      mobileControls.handleJoystickEnd();
    }
  }

  // Reuse the exact profile form. Calling open() twice would clear the chosen files.
  function openPetForm(a) {
    if (!a || !available(a) || blocked()) return;
    const needsLogin = !token() || chat?.expired;
    if (chat) closeChat(false);
    if (needsLogin) {
      window.showLoginScreen();
      return;
    }
    if (!window.PetUpload?.open) {
      window.UI?.showNotification(tr('新增宠物', 'Add a pet'),
        tr('宠物表单尚未加载，请刷新后重试。', 'Pet form unavailable. Please refresh.'), 3000);
      return;
    }
    stopMovement();
    window.PetUpload.open();
    petOwnerId = a.data.id;
    hint.hidden = true;
    const first = matchMedia('(pointer: fine)').matches ? 'pet-up-name' : 'pet-up-back';
    document.getElementById(first)?.focus({preventScroll: true});
  }

  function showPhoto(n) {
    const avatar = $('.cnpc-avatar');
    const photo = document.createElement('img');
    photo.alt = '';
    photo.onerror = () => {
      if (photo.parentNode === avatar) avatar.textContent = n.avatar_emoji || Array.from(field(n, 'name'))[0];
    };
    photo.src = n.image_url;
    avatar.append(photo);
  }

  function interact(a) {
    if (!a || chat || !available(a) || blocked()) return;
    const n = a.data;
    if (n.greet_trigger === 'interact' || n.greet_trigger === 'both') greet(a, 'greeting', performance.now());
    const petOnly = n.click_action === 'pet_upload';
    if (petOnly && token()) return openPetForm(a);
    const {tint, ink} = palette(n);
    const sessionId = crypto.randomUUID?.() || crypto.getRandomValues(new Uint32Array(4)).join('-');
    chat = {actor: a, sessionId, voice: false};
    hint.hidden = true;
    dialog.style.setProperty('--tint', tint);
    dialog.style.setProperty('--ink', ink);
    if (isImage(n)) showPhoto(n);
    dialog.classList.toggle('cnpc-pet-login', petOnly);
    addPet.hidden = n.click_action !== 'chat_pet';
    input.value = '';
    log.replaceChildren();
    quick.replaceChildren();
    for (const q of petOnly ? [] : n.quick_questions || []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.onclick = () => ask(button.textContent, q);
      quick.append(button);
    }
    localizeChat();
    controls();
    stopMovement();
    dialog.showModal();
    fitKeyboard();
    if (!chat.expired && token() && matchMedia('(pointer: fine)').matches) input.focus();
  }

  function closeChat(farewell = true) {
    if (!chat) return;
    const a = chat.actor;
    chat.request?.abort();
    stopVoice();
    chat = null;
    dialog.close();
    $('.cnpc-avatar').replaceChildren();
    quick.replaceChildren();
    log.replaceChildren();
    input.value = '';
    a.speakUntil = 0;
    a.hintUntil = 0;
    if (farewell && field(a.data, 'farewell')) greet(a, 'farewell', performance.now());
    updateHint(performance.now());
  }

  $('form').onsubmit = e => { e.preventDefault(); ask(input.value.trim()); };
  addPet.onclick = () => {
    if (chat?.actor.data.click_action === 'chat_pet') openPetForm(chat.actor);
  };
  input.oninput = controls;
  $('.cnpc-close').onclick = () => closeChat();
  $('.cnpc-guest button').onclick = () => {
    closeChat(false);
    window.showLoginScreen();
  };
  dialog.oncancel = e => { e.preventDefault(); closeChat(); };
  dialog.onclick = e => { if (e.target === dialog) closeChat(); };
  window.addEventListener('genesis:locale', () => {
    for (const {data, group, badge} of actors.values()) {
      const name = field(data, 'name');
      group.userData.name = 'NPC · ' + name;
      drawNameplate(badge.material.map, name, palette(data).tint);
    }
    updateHint(performance.now());
    localizeChat();
  });
  // Let native editing, IME composition and form submission work without game shortcuts.
  function intercept(e) {
    const upload = petOpen();
    if (!chat && !upload) return;
    e.stopImmediatePropagation();
    if (e.type === 'keydown' && e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      if (upload) window.PetUpload?.close();
      else closeChat();
    }
  }
  window.addEventListener('keydown', intercept, true);
  window.addEventListener('keyup', intercept, true);

  function detach() {
    loading?.abort();
    loading = null;
    for (const actor of actors.values()) remove(actor);
    press = null;
    petOwnerId = null;
    canvas?.removeEventListener('pointerdown', onPress, true);
    canvas?.removeEventListener('click', onTap, true);
    canvas = world = null;
    roster = [];
    nextPoll = 0;
  }

  function frame(now) {
    raf(frame);
    if (document.hidden) return;
    if (world && world !== window.gameWorld) detach();
    if (!window.gameWorld?.scene || !pos()) return;
    if (!world) {
      world = window.gameWorld;
      canvas = world.renderer.domElement;
      canvas.addEventListener('pointerdown', onPress, true);
      canvas.addEventListener('click', onTap, true);
    }
    if (now >= nextPoll) refresh();
    if (petOwnerId != null && !petOpen()) {
      const actor = actors.get(petOwnerId);
      petOwnerId = null;
      if (actor && available(actor) && field(actor.data, 'farewell')) greet(actor, 'farewell', now);
      lastScan = 0;
    }
    if (window.__sceneOverlayOpen) {
      closeChat(false);
      hint.hidden = true;
      return;
    }
    if (now - lastScan >= 180) {
      lastScan = now;
      scan(now);
    }
    const dt = Math.min(.1, (now - lastFrame) * .001);
    lastFrame = now;
    for (const a of actors.values()) animate(a, now, dt);
  }

  window.WorldCustomNpcs = {
    actors: () => actors.values(),
    saved(id, patch) {
      const actor = actors.get(id);
      if (actor) Object.assign(actor.data.position, patch);
      const row = roster.find(n => n.id === id);
      if (row) Object.assign(row.position, patch);
    },
    refresh,
    _diag: () => ({published: roster.length, nearest: nearest?.data.id, talking: chat?.actor.data.id,
      actors: [...actors.values()].map(a => ({id: a.data.id, name: field(a.data, 'name'), action: a.data.click_action,
        shape: isImage(a.data) ? 'image' : a.data.shape_id,
        position: a.group.position.toArray(), near: a.near}))})
  };
  window.addEventListener('pagehide', detach);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopVoice();
    else nextPoll = 0;
  });
  raf(frame);
})();

