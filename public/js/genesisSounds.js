// 主世界、模板编辑器和资产清单共用一个只读清单。文件名不含世界地址。
(function () {
  'use strict';
  const root = '/audio/genesis-v1/';
  const groups = {
    anim: {
      walk: 4, run: 4, sprint_start: 2, jump: 2, land: 2, land_heavy: 2,
      attack1: 1, attack_slash: 1, attack_swing: 1, attack_uppercut: 1,
      attack_stab: 1, attack2: 1, attack3: 1, hit: 2
    },
    weapon: { hit_impact: 3 },
    pet: { cat_greet: 2, cat_happy: 2, dog_greet: 2, dog_happy: 2 }
  };
  const bank = new Map();
  const empty = Object.freeze([]);
  const assets = [];
  for (const [type, group] of Object.entries(groups)) {
    for (const [key, count] of Object.entries(group)) {
      const files = Array.from({length:count}, (_,i) => root + key + '-' + (i+1) + '.wav');
      bank.set(type + '/' + key, Object.freeze(files));
      for (const url of files) assets.push(Object.freeze({type, key, url}));
    }
  }
  function urls(type, key) { return bank.get(type + '/' + key) || empty; }

  // 仅升级核对过的旧版内置包路径。管理员的上传文件、变体和显式静音不受影响。
  function defaults(type, key, slot) {
    const files = urls(type, key);
    if (!files.length || slot?.muted || slot?.volume === 0) return empty;
    if (!slot?.urls?.length) return slot?.synth ? empty : files;
    const old = '/uploads/character-templates/sounds/' + (type === 'weapon' ? 'weapon_' : '') + key + '.mp3';
    return slot.urls.length === 1 && slot.urls[0] === old ? files : empty;
  }
  const api = Object.freeze({ urls, defaults, assets:Object.freeze(assets) });
  if (typeof window !== 'undefined') window.GenesisSounds = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
