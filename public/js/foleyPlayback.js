// 角色和宠物的一次性音效。解码和音量均复用 SoundManager，旧模板的整段脚步另走循环。
(function () {
  'use strict';
  const catalog = window.GenesisSounds;
  const clamp = x => Math.max(0, Math.min(1, x));
  class FoleyPlayback {
    constructor(sm) {
      this.sm = sm;
      this.previous = new Map();
      this.failed = new Map();
      this.revision = 0;
      this.petToken = 0;
      const saved = parseFloat(localStorage.getItem('sm_pet'));
      this.petVolume = Number.isFinite(saved) ? clamp(saved) : .85;
      const slider = document.getElementById('pet-sfx-volume');
      if (slider) {
        const output = document.getElementById('pet-sfx-level');
        const update = () => {
          slider.value = Math.round(this.petVolume * 100);
          output.textContent = slider.value + '%';
        };
        update();
        slider.addEventListener('input', () => { this.setPetVolume(slider.value/100); update(); });
      }
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) { this.revision++; this.stopPet(); sm.stopMoveLoop(); }
      });
    }
    load(anim, weapon) {
      this.revision++;
      const sm = this.sm;
      sm.stopMoveLoop();
      sm.stopLoop('weapon_hum');
      sm._currentAnimSounds = anim;
      sm._currentWeaponSounds = weapon;
      // 仅预热常用动作，宠物和次要攻击在第一次需要时解码。
      const warm = new Set();
      for (const key of ['walk','run','jump','land','sprint_start','attack1','hit','hit_impact']) {
        const type = key === 'hit_impact' ? 'weapon' : 'anim';
        const slot = sm._normalizeSlot((type === 'weapon' ? weapon : anim)[key]);
        if (slot?.muted || slot?.volume === 0) continue;
        const builtIn = catalog.defaults(type, key, slot);
        const files = builtIn.length ? builtIn : slot?.urls;
        if (files) for (const url of files) warm.add(url);
      }
      const hum = sm._normalizeSlot(weapon.equip_hum);
      if (hum?.urls.length && !hum.muted && hum.volume > 0)
        sm.startLoop('weapon_hum', hum.urls[0], .35 * hum.volume);
      return sm.preload([...warm]);
    }
    available(url) { return (this.failed.get(url) || 0) <= Date.now(); }
    steps(mode) {
      const slot = this.sm._normalizeSlot(this.sm._currentAnimSounds[mode]);
      return !slot?.urls.length || slot.muted || slot.volume === 0 ||
        !!catalog.defaults('anim', mode, slot).length || !this.available(slot.urls[0]);
    }
    pick(files) {
      const prev = this.previous.get(files[0]);
      const choices = files.filter(url => url !== prev && this.available(url));
      const url = choices.length ? choices[Math.floor(Math.random()*choices.length)] :
        files.find(u => this.available(u));
      if (url) this.previous.set(files[0], url);
      return url;
    }
    async play(files, volume, options={}) {
      const sm = this.sm, ctx = sm.getContext();
      if (!ctx || ctx.state === 'closed' || document.hidden || !volume) return;
      const stamp = Date.now(), rev = this.revision;
      const pet = options.petToken != null;
      let url = this.pick(files);
      let buf = url && (sm._buffers[url] || await sm._loadBuffer(url));
      if (!buf && options.fallback?.length) {
        if (url) this.failed.set(url, Date.now()+60000);
        url = this.pick(options.fallback);
        buf = url && (sm._buffers[url] || await sm._loadBuffer(url));
      }
      if (!buf && url) this.failed.set(url, Date.now()+60000);
      if (!buf || ctx.state === 'suspended' || document.hidden || rev !== this.revision || ctx !== sm.getContext() ||
          (pet && options.petToken !== this.petToken) || Date.now()-stamp > (pet ? 750 : 240)) return;
      if (pet && !this.petVolume) return;
      const source = ctx.createBufferSource(), gain = ctx.createGain();
      source.buffer = buf;
      gain.gain.value = clamp(volume) * (pet ? this.petVolume : 1);
      source.connect(gain);
      if (pet && ctx.createStereoPanner && options.pan) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = Math.max(-1,Math.min(1,options.pan));
        gain.connect(panner);
        panner.connect(sm.getSfxGain());
      } else gain.connect(sm.getSfxGain());
      if (pet) {
        this.pet = { source, gain, volume };
        source.onended = () => { if (this.pet?.source === source) this.pet = null; };
      }
      source.start(0);
    }
    playPet(profile, cue, volume=1, pan=0) {
      const files = catalog.urls('pet', profile+'_'+cue);
      if (!files.length || !this.petVolume || !volume) return;
      this.stopPet();
      return this.play(files, volume, {pan, petToken:this.petToken});
    }
    stopPet() {
      this.petToken++;
      if (!this.pet) return;
      const {gain,source} = this.pet;
      this.pet = null;
      const t = this.sm.getContext().currentTime;
      gain.gain.setTargetAtTime(0,t,.015);
      source.stop(t+.06);
    }
    setPetVolume(volume) {
      if (!Number.isFinite(volume)) return;
      this.petVolume = clamp(volume);
      if (!this.petVolume) this.stopPet();
      else if (this.pet)
        this.pet.gain.gain.setTargetAtTime(this.pet.volume*this.petVolume,this.sm.getContext().currentTime,.015);
      localStorage.setItem('sm_pet',this.petVolume);
    }
  }
  window.FoleyPlayback = FoleyPlayback;
})();
