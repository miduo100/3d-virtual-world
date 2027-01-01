/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 本机的脚步与碰撞按物理事件发声，GLB、缺动画和游客共用一条路径。
(function () {
  'use strict';
  const states = new WeakMap();
  const own = id => id === (window.GAME_STATE?.characterId ?? window.player?.characterId);
  const hidden = () => document.hidden;
  const blocked = p => p.isFlying || p._flyLanding || p.isTeleporting ||
    p.__tlState?.active || p.health <= 0 || hidden();

  function stopFeet(s) {
    if (s.loop) window.soundManager?.stopMoveLoop?.();
    s.loop = null;
    s.phase = 0;
    s.walking = false;
  }

  function reset(s) {
    stopFeet(s);
    s.armed = false;
    s.airborneJump = false;
    s.boost = false;
    s.delay = 0;
  }

  function begin(p, dpad) {
    let s = states.get(p);
    if (!s) {
      s = {};
      states.set(p, s);
      reset(s);
    }
    const pos = p.position;
    // 帧间写入的位置属于传送、重生或校正，不能给这段距离补脚步或落地声。
    const glb = !!p.worldObject?.userData?.isGlbLoaded;
    if (blocked(p) || glb !== s.glb || Math.abs(pos.x - s.x) + Math.abs(pos.y - s.y) + Math.abs(pos.z - s.z) > 1) reset(s);
    s.glb = glb;
    s.x = pos.x; s.z = pos.z;
    s.grounded = p.isGrounded;
    s.vy = p.velocity.y;
    s.dpad = !!dpad;
    s.jumped = false;
  }

  function jumped(p) {
    // 物理代码接受跳跃时才标记。长按连跳可能在同一帧先落地又起跳。
    const s = states.get(p);
    if (s) s.jumped = true;
  }

  function end(p, moving) {
    const s = states.get(p);
    if (!s) return;
    const pos = p.position;
    const dist = Math.hypot(pos.x - s.x, pos.z - s.z);
    s.x = pos.x; s.y = pos.y; s.z = pos.z;
    const sm = window.soundManager;
    const speed = p.moveSpeed;
    const frames = p._fs || 1;
    if (!sm || blocked(p) || !(speed > 0) || dist > Math.max(3, speed * frames * 6)) {
      reset(s);
      return;
    }
    s.delay = Math.max(0, s.delay - frames);
    // 跳上较高的平台时可能在最高点附近贴地。真起跳要有落地反馈，
    // 只有未经主动起跳的下落才按速度过滤台阶与微小落差。
    const landed = s.armed && !s.grounded && (p.isGrounded || s.jumped) &&
      (s.airborneJump || s.vy < -0.14);
    if (landed) {
      sm.playAnimSound(s.vy < -0.58 ? 'land_heavy' : 'land');
      s.delay = 10;
    }
    if (p.isGrounded || s.jumped) s.airborneJump = s.jumped;
    if (s.jumped) sm.playAnimSound('jump');
    if (p.isGrounded || s.jumped) s.armed = true;
    const chase = p.combatState === 'chasing';
    const sprint = moving && p._sprintRequested && !chase;
    if (!sprint) s.boost = false;
    if (!p.isGrounded || (!moving && !chase) || dist < 0.0001 || p.isAttackingCombo) {
      stopFeet(s);
      return;
    }
    if (sprint && !s.boost) {
      s.boost = true;
      sm.playAnimSound('sprint_start');
      s.delay = Math.max(s.delay, 8);
    }
    const mode = chase || sprint ? 'run' : 'walk';
    if (!sm.usesStepSamples?.(mode)) {
      // 老模板上传的是整串脚步，只启动一次循环，停下时取消未完成的解码播放。
      if (s.loop !== mode) {
        stopFeet(s);
        s.loop = mode;
        sm.startMoveLoop?.(mode);
      }
      return;
    }
    if (s.loop) stopFeet(s);
    // 以默认走/跑速度标定每步距离。用实走距离累计，斜走不加快节拍、沿墙滑动减速。
    const stride = speed * (chase ? 1.5 : (s.dpad ? 0.7 : 1) * (sprint ? 3 : 1));
    const period = mode === 'run' ? 19 : 33;  // 60 fps 下每步的帧数
    if (!s.walking) { s.walking = true; s.phase = 1; }
    else if (s.phase < 1) s.phase += Math.min(frames, dist / stride) / period;
    if (s.phase >= 1 && s.delay <= 0) {
      sm.playAnimSound(mode);
      s.phase = Math.min(s.phase - 1, 0.25);
      s.delay = 8;
    }
  }

  function swing(id, key) {
    if (own(id) && !hidden()) window.soundManager?.playAnimSound?.(key);
  }

  function animation(id, group, key) {
    if (hidden() || typeof key !== 'string' || key === 'idle' || key === 'walk' || key === 'run') return;
    if (own(id)) {
      // 即使动画跳回待机再重启，也不让同一次跳跃、受击或出手重播。
      if (key === 'jump' || key === 'hit' || key.startsWith('attack')) return;
      window.soundManager?.playAnimSound?.(key);
      return;
    }
    const here = window.player?.position;
    if (!here) return;
    const distance = here.distanceTo(group.position);
    if (distance < 12) window.soundManager?.playAnimSound?.(key, 0.5 * (1 - distance / 12));
  }

  function hurt(p, damage) {
    if (p.health > 0 && damage > 0 && !hidden()) window.soundManager?.playAnimSound?.('hit');
  }

  function confirmedHit(p, monster, hit, result) {
    if (hidden() || p !== window.player || p.world !== window.gameWorld ||
        monster.pendingHit !== hit || !(result?.effectiveDamage > 0)) return;
    // 只认本机这一次 HTTP 结算。死亡广播可能已经移除目标，旧目标重生或被替换则忽略。
    const current = p.world.monsters.get(hit.id);
    if (current === monster || (!current && result.isDead)) {
      window.soundManager?.playWeaponSound?.('hit_impact');
    }
  }

  document.addEventListener('visibilitychange', () => {
    const s = states.get(window.player);
    if (s && hidden()) reset(s);
  });
  window.CharacterFoley = { begin, jumped, end, swing, animation, hurt, confirmedHit };
})();
