/** 宠物短音效。只读已渲染宠物，不另开计时器或音频上下文。 */
(function () {
  'use strict';
  const PlayerText = window.PlayerText || {
    t: key => key, bind: (el, key) => { el.textContent = key; }
  };

  const choices = ['auto', 'off', 'cat', 'dog'];
  let active = null, nearest = null, moving = false, nextScan = 0;
  let nextAmbient = performance.now() + 12000;
  let demo = null;

  function modelSpecies(scene) {
    // GLTFLoader 将节点 extras 放进 userData。只认明确的物种标记，重名宠物也互不影响。
    let species = '';
    scene?.traverse?.(node => {
      const value = node.userData?.species;
      if (!value) return;
      const key = value === 'cat-option-b' ? 'cat' : value;
      if ((key !== 'cat' && key !== 'dog') || (species && species !== key)) species = 'off';
      else species = key;
    });
    return species || 'off';
  }

  function profile(p) {
    const key = p.sound_profile ?? 'auto';
    if (key === 'cat' || key === 'dog') return key;
    return key === 'auto' && p.rt.mode === 'model' ? p.rt.soundSpecies || 'off' : 'off';
  }

  function stop() {
    if (active) window.soundManager?.stopPetSound?.();
    active = null;
  }

  function release(p) {
    if (nearest === p) nearest = null;
    if (active?.pet === p) stop();
  }

  function emit(p, distance, radius, now, touched) {
    const sm = window.soundManager, key = profile(p);
    if (key === 'off' || !p.rt.group || !(distance <= radius) || document.hidden ||
        !sm?.playPetSound || !sm.isUnlocked?.() || sm.getPetVolume?.() === 0) return;
    const listener = window.player?.position;
    if (!listener) return;
    const right = window.gameWorld?.camera?.matrixWorld?.elements;
    const pan = right ? ((p.rt.x - listener.x) * right[0] + (p.rt.z - listener.z) * right[2]) / Math.max(1, distance) : 0;
    const volume = (touched ? 0.92 : 0.48) * (1 - 0.78 * distance / radius);
    const cue = touched && p.rt.lastPetCue === 'greet' ? 'happy' : 'greet';
    if (touched) p.rt.lastPetCue = cue;
    stop();
    active = { pet: p, radius, key, until: now + 4000 };
    nextAmbient = now + 12000;
    p.rt.nextGreeting = now + 45000;
    sm.playPetSound(key, cue, volume, Math.max(-0.72, Math.min(0.72, pan)));
  }

  function respond(p, distance, radius) {
    emit(p, distance, radius, performance.now(), true);
  }

  function update(sorted, now, distance) {
    if (now < nextScan || document.hidden) return;
    nextScan = now + 240;
    if (active && (!active.pet.rt.group || distance(active.pet) > active.radius ||
        profile(active.pet) !== active.key || now > active.until)) stop();
    // 只在最近的有声模型宠物由走动转为停下时抽一次。初见、刷新和静置不问候。
    let candidate = null;
    for (const pet of sorted) {
      if (distance(pet) > 6) break;
      if (pet.rt.group && pet.rt.mode === 'model' && profile(pet) !== 'off') {
        candidate = pet;
        break;
      }
    }
    const stopped = candidate && candidate === nearest && moving && candidate.rt.speed === 0;
    nearest = candidate;
    moving = !!candidate && candidate.rt.speed > 0;
    if (stopped && now >= nextAmbient && now >= (candidate.rt.nextGreeting || 0) && Math.random() < .45) {
      emit(candidate, distance(candidate), 6, now, false);
    }
  }

  function stopPreview() {
    if (!demo) return;
    if (demo === window.soundManager) demo.stopPetSound?.();
    else demo.pause();
    demo = null;
  }

  async function preview(key, cue) {
    stopPreview();
    const sm = window.soundManager;
    if (sm?.playPetSound) {
      if ([sm.getMasterVolume?.(), sm.getSfxVolume?.(), sm.getPetVolume?.()].includes(0)) {
        throw Error(PlayerText.t("请先打开音效和宠物音量"));
      }
      stop();
      demo = sm;
      return sm.playPetSound(key, cue, .88, 0);
    }
    // 管理页没有主世界的播放器，只试听本地清单中的成品。
    const urls = window.GenesisSounds?.urls('pet', key + '_' + cue);
    if (!urls?.length) throw Error(PlayerText.t("音效尚未加载"));
    const audio = demo = new Audio(urls[0]);
    audio.volume = .65;
    try { await audio.play(); }
    catch (err) { if (audio === demo) throw Error(PlayerText.t("试听失败，请检查音效文件")); }
  }

  function mount(host, selected, save) {
    if (!host) return;
    const control = 'background:#14241f;border:1px solid #396055;border-radius:6px;color:#c9eadc;padding:5px 7px;cursor:pointer;font:inherit';
    host.innerHTML = '<div style="font-size:12px;display:flex;align-items:center;flex-wrap:wrap;gap:6px;color:#b0c9bd">' +
      '<label><span data-pt="声音">' + PlayerText.t("声音") + '</span> <select data-pt-aria-label="宠物声音" aria-label="' + PlayerText.t("宠物声音") + '" style="' + control + '"><option value="auto" data-pt="随模型">' + PlayerText.t("随模型") + '</option>' +
      '<option value="off" data-pt="静音">' + PlayerText.t("静音") + '</option><option value="cat" data-pt="猫咪">' + PlayerText.t("猫咪") + '</option><option value="dog" data-pt="小狗">' + PlayerText.t("小狗") + '</option></select></label>' +
      '<button type="button" data-listen style="' + control + '" data-pt="试听">' + PlayerText.t("试听") + '</button>' +
      (save ? '<button type="button" data-save-sound style="' + control + ';color:#77eabd" data-pt="保存声音">' + PlayerText.t("保存声音") + '</button>' : '') +
      '<small role="status" style="width:100%;font-size:11px;color:#91afa4"></small></div>';
    const select = host.querySelector('select'), listen = host.querySelector('[data-listen]');
    const apply = host.querySelector('[data-save-sound]'), note = host.querySelector('small');
    let current = choices.includes(selected) ? selected : 'auto', cue = 'greet';
    select.value = current;
    function changed() {
      const key = select.value;
      cue = 'greet';
      listen.hidden = key !== 'cat' && key !== 'dog';
      if (apply) apply.hidden = key === current;
      PlayerText.bind(note, key === 'auto' ? '模型未标明猫狗或仅有照片时静音' :
        key === 'off' ? '关闭这只宠物的声音' : '再点试听可切换问候和抚摸声');
    }
    select.onchange = () => { stopPreview(); changed(); };
    changed();
    listen.onclick = async () => {
      const sound = cue;
      cue = cue === 'greet' ? 'happy' : 'greet';
      try { await preview(select.value, sound); }
      catch (e) { note.textContent = e.message; }
    };
    if (apply) apply.onclick = async () => {
      const key = select.value;
      apply.disabled = select.disabled = true;
      try {
        await save(key);
        current = key;
        changed();
        PlayerText.bind(note, '声音已保存');
      } catch (e) { note.textContent = e.message || PlayerText.t("保存声音失败"); }
      finally { apply.disabled = select.disabled = false; }
    };
  }

  function suspend() {
    stop(); stopPreview(); nearest = null; nextAmbient = performance.now() + 12000;
  }
  document.addEventListener('visibilitychange', suspend);
  window.addEventListener('pagehide', suspend);
  window.PetAudio = { modelSpecies, update, respond, release, mount, stopPreview };
})();
