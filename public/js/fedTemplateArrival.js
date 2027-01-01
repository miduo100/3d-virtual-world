/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * fedTemplateArrival.js —— 联邦传送到达端「引用式」角色载入（2026-11-30 阶段3）
 *
 * 为什么单独一个文件：
 *   main.js 已 3000+ 行、federationUI.js 1000+ 行，都超过项目 500 行红线，
 *   按规范只能「引用」不能再往里写业务代码（soundFederation.js 同理）。
 *
 * 职责边界（只做四件事，不碰加载器、不碰播放器）：
 *   1. apply(cc, token)   收到 token 后：记下模板来源 → 回源拉整行配置 → 写进 localStorage
 *   2. isActive()         当前角色是否处于「联邦到达」状态（供 main.js 跳过本地模板覆盖）
 *   3. pull(ref, token)   调本服务器代理接口（服务端签名后用私钥去源世界取）
 *   4. 三级降级：拉取成功 → 完整角色；失败但有 glbUrl → 只显示模型；都没有 → 默认角色
 *
 * ⚠️ 三条铁律：
 *   · **绝不抛异常**到 initializeGame —— 任何失败都降级，玩家必须能进世界
 *   · **绝不 alert** —— 模态阻塞会把整个页面 JS 线程卡死（2026-11-30 踩过）
 *   · **不写 selectedTemplateId** —— 一旦写入会触发 main.js:658-663 的「按 ID 反查本地模板
 *     并硬覆盖」，把刚拉来的源世界配置换成目标世界的。所以它必须保持为空。
 */
(function () {
  'use strict';

  // 与 federationUI.js / main.js / world.js 一致的 17 段基础动作
  var ANIM_KEYS = ['idle','walk','run','jump','attack1','attack2','attack3','hit','death',
    'turn_left','turn_right','attack_stab','attack_slash','attack_swing','attack_uppercut','draw_sword','sheath'];

  var SRC_URL_KEY = 'fedSourceWorldUrl';
  var SRC_TEMPLATE_KEY = 'fedSourceTemplateId';

  // 服务端回源超时 3s，这里留 2 倍余量防止本机/链路卡住时无限等待
  var PULL_TIMEOUT_MS = 6000;

  // ─── 工具（隐私模式下 localStorage 可能抛异常）─────────────────
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) { /* 存储满/隐私模式忽略 */ } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }

  /**
   * 当前角色是否处于「联邦到达」状态。
   * 判据：有 fedSourceTemplateId（说明是按引用拉来的角色）+ 本世界没重选模板。
   * 玩家一旦在本世界手动选了模板，selectedTemplateId 会被写回 → 自动退出该状态。
   */
  function isActive() {
    try {
      return !!(lsGet(SRC_TEMPLATE_KEY) && !lsGet('selectedTemplateId'));
    } catch (e) {
      return false;
    }
  }

  /** 调本服务器代理接口（同源，无 CORS 问题；私钥签名在服务端做） */
  async function pull(ref, token) {
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, PULL_TIMEOUT_MS) : null;
    try {
      var res = await fetch('/api/federation/fetch-character-template', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + (token || lsGet('token') || '')
        },
        body: JSON.stringify({ sourceWorldUrl: ref.sourceWorldUrl, templateId: ref.templateId }),
        signal: ctrl ? ctrl.signal : undefined
      });
      var body = await res.json().catch(function () { return {}; });
      if (!res.ok || !body.success || !body.template) {
        var err = new Error((body && body.error) || ('HTTP ' + res.status));
        err.code = (body && body.code) || ('HTTP_' + res.status);
        throw err;
      }
      return body;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 清掉「上一个角色」留在本机的角色配置。
   *
   * 为什么拉取**之前**就要清：目标世界上一个本地角色的骨骼映射/武器/音效还躺在 localStorage 里，
   * 一旦这次拉取失败降级成「只有模型」，那套残留配置会被套到降级模型上 ——
   * 表现为骨骼错位、凭空多一把武器、播别人的音效。宁可什么都没有（走平台自动推导）。
   * main.js 到达时只清了 17 段动画 / selectedTemplateId / skillAnims，这里补全剩下的。
   */
  function clearStaleConfig() {
    lsDel('selectedTemplateGlbUrl');
    lsDel('selectedTemplateName');
    lsDel('selectedTemplateWeaponConfig');
    lsDel('selectedTemplateBoneMap');
    lsDel('selectedTemplateWeaponSocket');
    lsDel('selectedTemplateCalibration');
    lsDel('selectedTemplateFitConfig');
    // 兼容旧存储：main.js:578-579 会在 selectedTemplateAnim_walk/run 为空时回退到这两个 key，
    // 不清掉就会把上一个角色的走路/跑步动画套到新角色上
    lsDel('selectedTemplateWalkUrl');
    lsDel('selectedTemplateRunUrl');
    ANIM_KEYS.forEach(function (k) { lsDel('selectedTemplateAnim_' + k); });
    if (window.SoundFederation) window.SoundFederation.clearCached();
  }

  /**
   * 把模板整行配置写进 localStorage（10 类 key）。
   * 前提：clearStaleConfig() 已清过场（apply 里先清后拉再写）。
   */
  function writeTemplate(t, cc) {
    // ① 模型
    if (t.glbUrl) lsSet('selectedTemplateGlbUrl', t.glbUrl);
    // ② 名称
    var name = t.name || (cc && cc.templateName) || '';
    if (name) lsSet('selectedTemplateName', name);
    // ③ 身高：模板表没有 height 列，服务端恒回 null → 用 token 里带来的值
    lsSet('selectedTemplateHeight', String(t.modelHeight || (cc && cc.modelHeight) || '1.8'));
    // ④ 武器（已由服务端把武器库定义合并进来，含 weapon_id/name/type/glb_url 与颜色参数）
    // ⑤⑥⑦⑧ 统一口径：模板给了对象就写（**哪怕是空对象 {}**，与 main.js 本地选模板的
    //        `if (tmpl.bone_mapping_config) setItem(... '{}')` 行为一致，避免「没有这个 key」
    //        与「key 是 {}」在 world.js / SelfContainedChar 里被当成两种状态）
    if (t.weaponConfig && typeof t.weaponConfig === 'object') lsSet('selectedTemplateWeaponConfig', JSON.stringify(t.weaponConfig));
    if (t.boneMapConfig && typeof t.boneMapConfig === 'object') lsSet('selectedTemplateBoneMap', JSON.stringify(t.boneMapConfig));
    if (t.weaponSocketConfig && typeof t.weaponSocketConfig === 'object') lsSet('selectedTemplateWeaponSocket', JSON.stringify(t.weaponSocketConfig));
    if (t.calibrationConfig && typeof t.calibrationConfig === 'object') lsSet('selectedTemplateCalibration', JSON.stringify(t.calibrationConfig));
    if (t.fitConfig && typeof t.fitConfig === 'object') lsSet('selectedTemplateFitConfig', JSON.stringify(t.fitConfig));
    // ⑨ 17 段动画
    var n = 0;
    Object.keys(t.animUrls || {}).forEach(function (k) {
      if (t.animUrls[k]) { lsSet('selectedTemplateAnim_' + k, t.animUrls[k]); n++; }
    });
    // 兼容旧存储（与 main.js 本地选模板的写法保持一致）
    if (t.animUrls && t.animUrls.walk) lsSet('selectedTemplateWalkUrl', t.animUrls.walk);
    if (t.animUrls && t.animUrls.run)  lsSet('selectedTemplateRunUrl',  t.animUrls.run);
    // ⑩ 音效：字段名是全下划线 anim_sounds/weapon_sounds（服务端已把相对路径绝对化），
    //    直接喂 soundFederation.js，零改造复用它的缓存结构与加载优先级
    var snd = { anim: 0, weapon: 0 };
    if (window.SoundFederation) {
      snd = window.SoundFederation.applyReceived({
        animSounds: t.anim_sounds || {},
        weaponSounds: t.weapon_sounds || {}
      });
    }
    return { animCount: n, soundAnim: snd.anim, soundWeapon: snd.weapon };
  }

  /**
   * 到达时的主入口。**任何情况下都 resolve**，调用方可以直接 await 后接着进世界。
   *
   * @param {object} cc    token 里的 context.characterConfig
   * @param {string} token 玩家在本世界的 JWT（刚由 teleport/receive 签发）
   * @returns {Promise<{mode: 'template'|'glb'|'none', error?: string}>}
   */
  async function apply(cc, token) {
    var ref = cc && cc.templateRef;
    if (!ref || !ref.templateId || !ref.sourceWorldUrl) {
      return { mode: 'none', error: 'no-template-ref' };
    }

    // 先记下来源：即使这次拉取失败也要记，保证下一跳仍然指向真正的原始世界（多跳不漂移）
    lsSet(SRC_URL_KEY, ref.sourceWorldUrl);
    lsSet(SRC_TEMPLATE_KEY, ref.templateId);

    // 再清掉上一个角色留下的配置（清场必须在拉取之前，见 clearStaleConfig 注释）
    clearStaleConfig();

    console.log('[FedTemplate] 收到模板引用:', ref.sourceWorldUrl, '/', ref.templateId);

    try {
      var body = await pull(ref, token);
      var stat = writeTemplate(body.template, cc);
      console.log('[FedTemplate] 已按引用载入角色:', body.template.name,
        '| 动画', stat.animCount, '| 骨骼', Object.keys(body.template.boneMapConfig || {}).length,
        '| 音效', stat.soundAnim + '/' + stat.soundWeapon, '| 源世界', body.sourceWorldUrl);
      return { mode: 'template', template: body.template };
    } catch (e) {
      var code = e && (e.code || e.message) || 'unknown';
      console.warn('[FedTemplate] 拉取失败(' + code + ')，降级:', e && e.message);
      // ── 二级降级：只有模型，没有动画/映射（能看见人，动作会 T-Pose/默认）──
      if (cc.glbUrl) {
        lsSet('selectedTemplateGlbUrl', cc.glbUrl);
        if (cc.templateName) lsSet('selectedTemplateName', cc.templateName);
      }
      // ── 提示一次（非阻塞；red line：这里绝不能用 alert）──
      try {
        if (window.UI && typeof window.UI.showNotification === 'function') {
          window.UI.showNotification(PlayerText.t("角色资源加载失败"),
            cc.glbUrl ? PlayerText.t("已用简化外观进入世界（动画可能缺失）") : PlayerText.t("已用默认角色进入世界"), 4000);
        }
      } catch (_) { /* ignore */ }
      return { mode: cc.glbUrl ? 'glb' : 'none', error: String(code) };
    }
  }

  window.FedTemplateArrival = {
    apply: apply,
    isActive: isActive,
    // 供调试/测试
    ANIM_KEYS: ANIM_KEYS
  };

  console.log('[fedTemplateArrival.js] 引用式角色载入已就绪');
})();
