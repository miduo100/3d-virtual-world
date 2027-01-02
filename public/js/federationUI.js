/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * 联邦传送系统 - 前端UI
 * 实现用户在不同虚拟世界之间传送
 */

/**
 * 构建跨世界传送上下文 —— 唯一权威实现（2026-11-30 · 引用式改造 阶段2）
 *
 * 任何跨世界入口都必须调用这里，不允许各自复制一份收集逻辑：
 *   · 联邦世界列表 → FederationUI.performTeleport
 *   · 世界内跨服传送门 → player.js（portalType === 'remote'）
 *   · 将来的副本 / 组队 / 邀请传送
 *
 * 【为什么改】此前 characterConfig 里塞的是「地址清单」：GLB + 17 段动画 + 骨骼映射
 *   + 19 条音效；而 token 走 URL 参数 → 长度随骨骼数线性膨胀（约 54 字符/骨）：
 *     0 骨 6,063 → 67 骨 9,683（超 Nginx 8K 上限 → 回程 414，玩家被困在目标世界出不来）
 *   现在塞的是「坐标」：
 *     templateRef = { sourceWorldUrl, templateId }
 *   目标世界拿这一对回源拉整行记录（POST /api/federation/fetch-character-template），
 *   token 恒定约 2KB，与骨骼数量无关。
 *
 * 【降级链】拉取成功 → 完整角色；失败但有 glbUrl → 只显示模型；都没有 → 默认角色。
 *   所以 token 里**只保留 glbUrl**，动画 / 骨骼 / 音效一律不进。
 *
 * ⚠️ 例外（刻意保留，不是漏改）：拿不到 templateRef 时（角色配置没有模板 ID，
 *    只存在于本机 localStorage，例如角色编辑器「应用到世界」但没绑模板），
 *    仍回退到老的「内联清单」—— 否则这类角色传过去必然 T-Pose。
 *    他们本来也无法按引用解析，体积只能维持原样。
 *
 * @param {object|null} position 落地坐标；null = 由目标世界按传送门配置决定
 * @returns {{position: object|null, characterConfig: object}}
 */

// ── 联邦到达后记住「模板真正属于哪个世界 / 哪个模板」（多跳透传，不随中间世界改写）──
// 只在「带 templateRef 传送到本世界」时写入（main.js handleTeleportArrival），
// 切换模板 / 登出时清空。名字写错不会报错，只会让多跳静默降级 —— 改一边必须两边一起改。
const FED_SRC_URL_KEY = 'fedSourceWorldUrl';
const FED_SRC_TEMPLATE_KEY = 'fedSourceTemplateId';

/** 读上一跳留下的模板来源；两个 key 缺一即视为没有 */
function readFedSourceRef() {
  try {
    const url = (localStorage.getItem(FED_SRC_URL_KEY) || '').trim();
    const tid = (localStorage.getItem(FED_SRC_TEMPLATE_KEY) || '').trim();
    if (!url || !tid) return null;
    return { sourceWorldUrl: url, templateId: tid };
  } catch (e) {
    return null;
  }
}

/** 清空模板来源（切换模板 / 登出 / 无 ref 的普通进入时调用） */
function clearFedSourceRef() {
  try {
    localStorage.removeItem(FED_SRC_URL_KEY);
    localStorage.removeItem(FED_SRC_TEMPLATE_KEY);
  } catch (e) { /* 隐私模式 / 存储异常，忽略 */ }
}

/**
 * 生成 templateRef。优先级：本地已选模板 > 上一跳透传 > null
 *   · 本地已选模板 → 模板就属于本世界，sourceWorldUrl 填本世界 origin。
 *     玩家在本世界切换过模板后，旧的多跳标识必须让位 —— 否则下一跳会去
 *     原始世界拉一个玩家已经不再使用的角色。
 *   · 本地没选（联邦到达状态）→ 透传上一跳的 {原始世界, 模板ID}，多跳不漂移。
 */
function buildTemplateRef() {
  const localTemplateId = (localStorage.getItem('selectedTemplateId') || '').trim();
  if (localTemplateId) {
    return { sourceWorldUrl: window.location.origin, templateId: localTemplateId };
  }
  return readFedSourceRef();
}

/**
 * 老的内联清单（仅在拿不到 templateRef 时使用，见函数头「例外」）。
 * 这段逻辑与改造前的收集逻辑逐项等价，不要删 —— 它是无模板 ID 角色的唯一出路。
 */
function buildInlineCharacterConfig() {
  // ── 动画（相对路径转绝对，供目标世界跨域加载）──
  const MVP_ANIM_KEYS = ['idle','walk','run','jump','attack1','attack2','attack3','hit','death',
    'turn_left','turn_right','attack_stab','attack_slash','attack_swing','attack_uppercut','draw_sword','sheath'];
  const animUrls = {};
  MVP_ANIM_KEYS.forEach(k => {
    const v = localStorage.getItem('selectedTemplateAnim_' + k);
    if (v && v.trim() && v !== 'null') {
      animUrls[k] = v.startsWith('http') ? v : (window.location.origin + v);
    }
  });

  // ── 骨骼 / 武器 / 校准 ──
  let weaponConfig = null;
  try { weaponConfig = JSON.parse(localStorage.getItem('selectedTemplateWeaponConfig') || 'null'); } catch(e) {}
  let boneMapConfig = null;
  try { boneMapConfig = JSON.parse(localStorage.getItem('selectedTemplateBoneMap') || 'null'); } catch(e) {}
  let weaponSocketConfig = null;
  try { weaponSocketConfig = JSON.parse(localStorage.getItem('selectedTemplateWeaponSocket') || 'null'); } catch(e) {}
  let calibrationConfig = null;
  try { calibrationConfig = JSON.parse(localStorage.getItem('selectedTemplateCalibration') || 'null'); } catch(e) {}

  // 音效（绝对URL）：跨世界传递，实现见 soundFederation.js
  const _sndCfg = window.SoundFederation
    ? window.SoundFederation.buildSendConfig()
    : { animSounds: {}, weaponSounds: {} };

  return {
    animUrls,
    weaponConfig,
    boneMapConfig,
    weaponSocketConfig,
    calibrationConfig,
    animSounds:   _sndCfg.animSounds,
    weaponSounds: _sndCfg.weaponSounds
  };
}

function buildTeleportContext(position) {
  // ── 模板引用（目标世界据此回源拉整行配置）──
  const templateRef = buildTemplateRef();

  // ── 角色模型：降级链第二级（拉取失败时至少能显示模型，只是没有动画/映射）──
  const rawGlb = localStorage.getItem('selectedTemplateGlbUrl') || '';
  const glbUrl = (rawGlb && rawGlb !== 'null')
    ? (rawGlb.startsWith('http') ? rawGlb : window.location.origin + rawGlb)
    : null;

  const characterConfig = {
    templateRef,
    templateName:   localStorage.getItem('selectedTemplateName') || '',
    modelHeight:    localStorage.getItem('selectedTemplateHeight') || '1.8',
    glbUrl,
    // 本次签发 token 的世界。⚠️ 与 templateRef.sourceWorldUrl 语义不同：
    //   这里是「谁签的 token」，那里是「模板归谁所有」，多跳时两者会分开，都必须保留。
    sourceWorldUrl: window.location.origin
  };

  // ── 自包含角色包：源骨骼平台 + 是否按原样播放（模块缺失时给保守值）──
  if (window.SelfContainedChar) {
    Object.assign(characterConfig, window.SelfContainedChar.buildSendExtra());
  } else {
    characterConfig.sourceBonePlatform = 'unknown';
    characterConfig.isSelfContainedBundle = false;
  }

  // ── 拿不到 templateRef → 回退老的内联清单（见函数头「例外」）──
  if (!templateRef) Object.assign(characterConfig, buildInlineCharacterConfig());

  // 家园关系由当前世界服务端维护，传送上下文不含任何登录凭据。
  return { position, characterConfig };
}

// 暴露给 player.js 等模块（跨脚本文件唯一的通信方式）
// 注：player.js 在本文件之前加载，但只在玩家点门时才调用，此时本文件必已就绪；
//     player.js 侧仍用可选链兜底，缺失时退化为旧行为（只传 portalId）。
window.FederationPayload = {
  buildContext: buildTeleportContext,
  readFedSource: readFedSourceRef,
  clearFedSource: clearFedSourceRef
};

class FederationUI {
  constructor() {
    this.connectedWorlds = [];
    this.currentWorldInfo = null;
    this.init();
  }

  /**
   * 国际化翻译辅助方法
   * @param {string} key - i18n key (无 'world.' 前缀)
   * @param {string} fallback - 降级文本（中文）
   * @returns {string}
   */
  _t(key, fallback) {
    try {
      if (window.i18n && window.i18n.initialized) {
        return window.i18n.t('world.' + key);
      }
    } catch(e) { /* ignore */ }
    return fallback || key;
  }

  /**
   * 统一错误处理
   *
   * ⚠️ **禁止用 alert()**：modal 会阻塞整个页面 JS 线程，玩家看到的就是「卡住不动」，
   *    连 F12 都被挡住（2026-11-30 已因此排查过 checkTeleportToken 的 alert）。
   *    这里统一走 UI.showNotification 非阻塞提示，没有 UI 就只留 console。
   *
   * @param {Error} error - 错误对象
   * @param {string} contextKey - i18n上下文键
   * @param {{silent?: boolean}} [opts] silent=true 时只打日志（页面初始化阶段的后台请求用）
   */
  handleError(error, contextKey, opts) {
    const contextName = this._t(contextKey, contextKey);
    console.error(`${contextName}失败:`, error);

    // 友好的错误信息
    let errorMessage = this._t('operationFailed', '操作失败');

    if (contextKey === 'executingTeleport' || contextKey === 'teleporting') {
      errorMessage = FederationTravel.errorMessage(error);
    } else if (error.message) {
      errorMessage = PlayerText.message(error.message, error.code);
    } else if (error.error) {
      errorMessage = PlayerText.message(error.error, error.code);
    } else if (typeof error === 'string') {
      errorMessage = error;
    }

    if (opts && opts.silent) return;

    // 非阻塞提示：面板还没建出来 / UI 未加载时退化为 console
    if (window.UI && typeof window.UI.showNotification === 'function') {
      try {
        window.UI.showNotification(`❌ ${contextName}`, PortalLocale.escape(errorMessage), 5000);
        return;
      } catch (e) { /* 落回 console */ }
    }
    console.warn(`❌ ${contextName}失败: ${errorMessage}`);
  }

  /**
   * 显示加载状态
   * @param {string} elementId - 元素ID
   */
  showLoading(elementId) {
    const element = document.getElementById(elementId);
    if (element) {
      element.innerHTML = '<div style="text-align: center; padding: 20px; color: #999;"><div style="font-size: 24px; margin-bottom: 10px;">🔄</div><div>' + this._t('loading', '加载中...') + '</div></div>';
    }
  }

  /**
   * 显示错误状态
   * @param {string} elementId - 元素ID
   * @param {string} errorMessage - 错误信息
   */
  showError(elementId, errorMessage) {
    const element = document.getElementById(elementId);
    if (element) {
      element.innerHTML = `<div style="text-align: center; padding: 20px; color: #ff4444;"><div style="font-size: 24px; margin-bottom: 10px;">❌</div><div>${errorMessage}</div></div>`;
    }
  }

  async init() {
    // 页面加载阶段的后台请求：失败只打日志，不弹提示。
    // 理由：这时面板还没建出来，玩家根本没在看它；一个后台接口 503 就弹窗 = 无端打断进世界。
    this.createUI();
    await this.loadCurrentWorldInfo(true);
  }

  /**
   * 加载当前世界信息
   */
  async loadCurrentWorldInfo(silent) {
    try {
      const response = await fetch('/api/federation/info', { credentials: 'omit', mode: 'same-origin', redirect: 'error' });
      const data = await response.json();
      
      if (data.success) {
        this.currentWorldInfo = data.world;
        document.getElementById('current-world-name').textContent = this.currentWorldInfo.worldName;
        console.log('当前世界:', this.currentWorldInfo.worldName);
      } else {
        throw new Error(data.error || this._t('loadWorldInfoFailed', '加载世界信息失败'));
      }
    } catch (error) {
      this.handleError(error, 'loadingWorldInfo', { silent: silent === true });
    }
  }

  /**
   * 加载已连接的世界列表
   */
  async loadConnectedWorlds(silent) {
    const request = new AbortController();
    this.worldsRequest?.abort();
    this.worldsRequest = request;
    const timer = setTimeout(() => request.abort(), 8000);
    try {
      const response = await fetch('/api/federation/worlds', {
        signal: request.signal, cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error'
      });
      const data = await response.json();
      if (!response.ok || !data.success || !Array.isArray(data.worlds)) {
        throw new Error(data.error || this._t('loadWorldListFailed', '加载世界列表失败'));
      }
      if (this.worldsRequest !== request) return;
      this.connectedWorlds = data.worlds.filter(world => world?.worldId);
      return true;
    } catch (error) {
      if (this.worldsRequest !== request) return;
      this.connectedWorlds = [];
      this.handleError(error, 'loadingWorldList', { silent: silent === true });
      return false;
    } finally {
      clearTimeout(timer);
      if (this.worldsRequest === request) this.worldsRequest = null;
    }
  }

  /**
   * 创建UI界面
   */
  createUI() {
    // 创建传送门按钮
    const teleportButton = document.createElement('button');
    teleportButton.id = 'federation-teleport-btn';
    // 语言刷新只更新文字，保留图标和按钮上的状态。
    teleportButton.innerHTML = '<span class="wpb-icon" aria-hidden="true">🌍 </span><span></span>';
    PlayerText.bind(teleportButton.lastElementChild, '联邦传送');
    teleportButton.style.cssText = `
      position: fixed;
      top: 200px;
      right: 0;
      padding: 8px 12px;
      background: var(--green);
      color: #000;
      border: none;
      border-radius: 8px 0 0 8px;
      cursor: pointer;
      font-weight: bold;
      box-shadow: 0 4px 15px rgba(0, 255, 0, 0.4);
      z-index: 999;
      transition: all 0.3s ease;
      line-height: 1.3;
    `;
    
    teleportButton.addEventListener('click', () => this.showTeleportMenu());
    
    document.body.appendChild(teleportButton);

    // 接入后台 UI 控件配置（ui_controls.federation_portal_btn）
    // 本按钮由本文件动态创建，晚于 uiControlManager.init() 的首次应用，
    // 因此必须在这里主动补应用一次，否则后台配的位置/可见性不会生效。
    if (window.uiControlManager && typeof window.uiControlManager.applyControl === 'function') {
      window.uiControlManager.applyControl('federation_portal_btn', teleportButton);
    }

    // 响应式调整：移动端缩小
    const adjustTeleportBtnSize = () => {
      if (teleportButton.classList.contains('g-btn')) return;
      const isMobile = window.innerWidth <= 768;
      if (isMobile) {
        teleportButton.style.padding = '6px 8px';
        teleportButton.style.fontSize = '11px';
      } else {
        teleportButton.style.padding = '8px 12px';
        teleportButton.style.fontSize = '13px';
      }
    };
    adjustTeleportBtnSize();
    window.addEventListener('resize', adjustTeleportBtnSize);

    // 创建传送菜单（隐藏）
    this.createTeleportMenu();
  }

  /**
   * 创建传送菜单
   */
  createTeleportMenu() {
    const menu = document.createElement('div');
    menu.id = 'federation-teleport-menu';
    menu.style.cssText = `
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      background: #161b22;
      border: 1px solid rgba(0,255,0,0.2);
      border-radius: 16px;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
      padding: 30px;
      min-width: 500px;
      max-width: 800px;
      max-height: 80vh;
      overflow-y: auto;
      z-index: 10001;
      display: none;
    `;

    menu.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px;">
        <h2 style="margin: 0; color: var(--green);"><span data-i18n="world.federationTitle">${this._t('federationTitle', '🌍 世界传送门')}</span></h2>
        <div style="display: flex; align-items: center; gap: 16px;">
          <div style="text-align: right;">
            <div style="font-size: 11px; color: var(--muted); line-height: 1;"><span data-i18n="world.currentWorld">${this._t('currentWorld', '当前所在世界')}</span></div>
            <div style="font-size: 16px; font-weight: bold; color: var(--green); line-height: 1.3;" id="current-world-name">${this._t('loading', '加载中...')}</div>
          </div>
          <button id="close-teleport-menu" style="
            width: 32px;
            height: 32px;
            background: rgba(255,255,255,0.08);
            border: 1.5px solid rgba(255,255,255,0.35);
            border-radius: 50%;
            font-size: 18px;
            cursor: pointer;
            color: var(--muted);
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.2s;
          " 
          onmouseover="this.style.background='rgba(255,255,255,0.2)';this.style.color='#fff';this.style.borderColor='rgba(255,255,255,0.6)'"
          onmouseout="this.style.background='rgba(255,255,255,0.08)';this.style.color='var(--muted)';this.style.borderColor='rgba(255,255,255,0.35)'"
          >×</button>
        </div>
      </div>

      <h3 style="color: var(--green); margin-bottom: 15px;"><span data-i18n="world.availableWorlds">${this._t('availableWorlds', '可传送的世界')}</span></h3>
      
      <div id="worlds-list" style="margin-bottom: 20px;">
        <!-- 世界列表将动态插入这里 -->
      </div>


    `;

    document.body.appendChild(menu);

    // 创建遮罩层
    const overlay = document.createElement('div');
    overlay.id = 'federation-overlay';
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: rgba(0, 0, 0, 0.5);
      z-index: 10000;
      display: none;
    `;
    document.body.appendChild(overlay);

    // 绑定事件
    document.getElementById('close-teleport-menu').addEventListener('click', () => this.hideTeleportMenu());
    overlay.addEventListener('click', () => this.hideTeleportMenu());
  }

  /**
   * 显示传送菜单
   */
  async showTeleportMenu() {
    document.getElementById('federation-teleport-menu').style.display = 'block';
    document.getElementById('federation-overlay').style.display = 'block';
    
    // 更新当前世界名称
    if (this.currentWorldInfo) {
      document.getElementById('current-world-name').textContent = this.currentWorldInfo.worldName;
    }
    
    // 重新绑定会更换世界 ID，不能直接使用进站时的旧列表。
    this.showLoading('worlds-list');
    const loaded = await this.loadConnectedWorlds(true);
    if (loaded) this.updateWorldsList();
    else if (loaded === false) this.showError('worlds-list', this._t('loadWorldListFailed', '加载世界列表失败'));
  }

  /**
   * 隐藏传送菜单
   */
  hideTeleportMenu() {
    document.getElementById('federation-teleport-menu').style.display = 'none';
    document.getElementById('federation-overlay').style.display = 'none';
  }

  /**
   * 更新世界列表
   */
  updateWorldsList() {
    const worldsList = document.getElementById('worlds-list');
    
    if (this.connectedWorlds.length === 0) {
      worldsList.innerHTML = `
        <div style="text-align: center; padding: 40px; color: var(--muted);">
          <div style="font-size: 48px; margin-bottom: 10px;">🌐</div>
          <div><span data-i18n="world.noConnectedWorlds">${this._t('noConnectedWorlds', '还没有连接其他世界')}</span></div>
          <div style="font-size: 14px; margin-top: 5px;"><span data-i18n="world.connectHint">${this._t('connectHint', '在下方输入其他世界的URL来建立连接')}</span></div>
        </div>
      `;
      return;
    }

    // 获取收藏的世界列表
    const favoriteWorlds = this.getFavoriteWorlds();

    worldsList.innerHTML = this.connectedWorlds.map((world, index) => {
      const isFavorite = favoriteWorlds.includes(world.worldId);
      return `
        <div style="
          border: 1px solid var(--border);
          border-radius: 8px;
          padding: 15px;
          margin-bottom: 10px;
          transition: all 0.3s ease;
        " 
        onmouseover="this.style.borderColor='var(--green)'; this.style.transform='translateY(-2px)'"
        onmouseout="this.style.borderColor='var(--border)'; this.style.transform='translateY(0)'">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <div style="display: flex; align-items: center; gap: 10px;">
              <div style="font-size: 20px; cursor: pointer;" data-favorite="${index}">
                ${isFavorite ? '❤️' : '🤍'}
              </div>
              <div>
                <div style="font-size: 18px; font-weight: bold; color: var(--text); margin-bottom: 5px;">
                  ${PortalLocale.escape(world.worldName)}
                </div>
                <div style="font-size: 12px; color: var(--muted);">
                  ${PortalLocale.escape(world.worldUrl)}
                </div>
              </div>
            </div>
            <div style="display: flex; gap: 10px;">
              <button style="
                background: var(--green);
                color: #000;
                border: none;
                padding: 8px 16px;
                border-radius: 6px;
                font-weight: bold;
                cursor: pointer;
              " data-preview="${index}">
                <span data-i18n="world.preview">${this._t('preview', '预览')}</span>
              </button>
              <button style="
                background: var(--green);
                color: #000;
                border: none;
                padding: 8px 16px;
                border-radius: 6px;
                font-weight: bold;
                cursor: pointer;
              " data-travel="${index}">
                <span data-i18n="world.teleportToWorld">${this._t('teleportToWorld', '传送 →')}</span>
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');
    // 世界名称可能含引号，始终按对应的世界对象发起操作。
    this.connectedWorlds.forEach(({ worldId, worldName }, index) => {
      worldsList.querySelector(`[data-favorite="${index}"]`).onclick = () => this.toggleFavorite(worldId);
      worldsList.querySelector(`[data-preview="${index}"]`).onclick = () => this.previewWorld(worldId);
      worldsList.querySelector(`[data-travel="${index}"]`).onclick = () => this.teleportToWorld(worldId, worldName);
    });
  }

  /**
   * 获取收藏的世界列表
   */
  getFavoriteWorlds() {
    try {
      const favorites = localStorage.getItem('favoriteWorlds');
      return favorites ? JSON.parse(favorites) : [];
    } catch (error) {
      console.error('获取收藏世界失败:', error);
      return [];
    }
  }

  /**
   * 切换世界收藏状态
   */
  toggleFavorite(worldId) {
    const favorites = this.getFavoriteWorlds();
    const index = favorites.indexOf(worldId);
    
    if (index > -1) {
      // 取消收藏
      favorites.splice(index, 1);
    } else {
      // 添加收藏
      favorites.push(worldId);
    }
    
    // 保存到localStorage
    localStorage.setItem('favoriteWorlds', JSON.stringify(favorites));
    
    // 更新世界列表
    this.updateWorldsList();
  }

  /**
   * 预览世界信息
   */
  previewWorld(worldId) {
    const world = this.connectedWorlds.find(item => item.worldId === worldId);
    if (!world) {
      this.handleError(new Error(this._t('loadWorldInfoFailed', '加载世界信息失败')), 'previewingWorld');
      return;
    }
    // 旧站详情接口使用模拟在线数据。预览只展示列表里已核实的协议状态。
    const online = ['http', 'https'].filter(scheme => world.protocols?.[scheme]?.status === 'online');
    const status = world.identityChanged
      ? PortalLocale.t('世界身份已变化，请站长核实后重新绑定。', 'The world identity changed. Ask the operator to verify the connection.')
      : online.length ? online.join(' / ').toUpperCase() + ' · ' + this._t('online', '在线')
      : world.status === 'offline' || world.protocols?.http?.status === 'offline' || world.protocols?.https?.status === 'offline'
        ? this._t('offline', '离线')
      : PortalLocale.t('传送时检查入口', 'Checked when you teleport');

    this.closePreviewModal();
    const overlay = document.createElement('div');
    overlay.id = 'preview-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10001';
    overlay.addEventListener('click', () => this.closePreviewModal());
    document.body.appendChild(overlay);

    const modal = document.createElement('div');
    modal.id = 'world-preview-modal';
    modal.style.cssText = `
      position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:10002;
      background:#161b22;border:1px solid rgba(0,255,0,.2);border-radius:16px;
      box-shadow:0 20px 60px rgba(0,0,0,.3);padding:30px;width:min(440px,90vw);
      box-sizing:border-box;max-height:80vh;overflow-y:auto;overflow-wrap:anywhere;
    `;
    modal.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;">
        <h2 style="margin:0;color:var(--green);" data-i18n="world.worldPreview">${this._t('worldPreview', '🌍 世界预览')}</h2>
        <button id="close-preview-modal" style="background:none;border:none;font-size:24px;cursor:pointer;color:var(--muted);">×</button>
      </div>
      <div style="background:var(--green);padding:20px;border-radius:12px;color:#000;font-size:22px;font-weight:bold;">
        ${PortalLocale.escape(world.worldName)}
      </div>
      <h3 data-i18n="world.connectionStatus">${this._t('connectionStatus', '连接状态')}</h3>
      <div>${status}</div>
      <h3 data-i18n="world.worldLink">${this._t('worldLink', '🌐 世界链接')}</h3>
      <div style="margin-bottom:20px;">${PortalLocale.escape(world.worldUrl)}</div>
      <button data-travel style="padding:10px 20px;background:var(--green);color:#000;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">
        <span data-i18n="world.teleportToThisWorld">${this._t('teleportToThisWorld', '传送到此世界')}</span>
      </button>
    `;
    modal.querySelector('#close-preview-modal').onclick = () => this.closePreviewModal();
    modal.querySelector('[data-travel]').onclick = () => this.teleportToWorld(worldId, world.worldName);
    document.body.appendChild(modal);
  }

  /**
   * 关闭预览模态框
   */
  closePreviewModal() {
    const modal = document.getElementById('world-preview-modal');
    const overlay = document.getElementById('preview-overlay');
    
    if (modal) {
      document.body.removeChild(modal);
    }
    
    if (overlay) {
      document.body.removeChild(overlay);
    }
  }


  /**
   * 传送到其他世界
   */
  async teleportToWorld(targetWorldId, targetWorldName) {
    if (this.teleporting) return;
    this.teleporting = true;
    try {
      if (window.GAME_STATE?.isGuest) {
        if (!GAME_STATE.allowGuestTeleport) {
          this.handleError(new Error(PortalLocale.t('请先登录后再传送。', 'Sign in to use portals.')), 'teleporting');
          return;
        }
        if (confirm(PortalLocale.t('以游客身份前往 ', 'Visit as a guest? ') + targetWorldName)) {
          await FederationTravel.visit(null, targetWorldId);
        }
        return;
      }
      if (!localStorage.getItem('token')) {
        this.handleError(new Error(this._t('pleaseLogin', '请先登录')), 'teleporting');
        return;
      }

      // 特效不阻塞请求。联邦面板只传 null，落到目标世界自己的出生点。
      const world = window.gameWorld?.world || window.gameWorld;
      if (window.player?.position) world?.startTeleportAnimation?.(window.player.position);
      await this.performTeleport(targetWorldId, targetWorldName, null);
    } catch (error) {
      this.handleError(error, 'teleporting');
    } finally {
      this.teleporting = false;
    }
  }

  async performTeleport(targetWorldId, targetWorldName, playerPosition) {
    try {
      const label = PortalLocale.t(`确定前往“${targetWorldName}”吗？`, `Travel to “${targetWorldName}”?`);
      return await FederationTravel.travel({ targetWorldId }, playerPosition, null, label);
    } catch (error) {
      this.handleError(error, 'executingTeleport');
      return false;
    }
  }
}

// 全局实例
let federationUI;

// 在页面加载完成后初始化
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    federationUI = new FederationUI();
  });
} else {
  federationUI = new FederationUI();
}
