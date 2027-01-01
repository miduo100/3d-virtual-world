/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// Main application
let gameWorld = null;
let player = null;
let voiceManager = null;
let skillsManager = null;
let lastTime = Date.now();
let debugUpdateCounter = 0;
let _currentTmplData = null; // 存储当前角色的模板数据（含音效配置）

// Make gameWorld accessible globally for name updates
window.gameWorld = null;
window.player = null;  // Make player accessible globally

// i18n translation helper for dynamically created UI
function _t(key, params) {
  try {
    if (window.i18n && typeof window.i18n.t === 'function') {
      return window.i18n.t(key, params);
    }
  } catch (e) {}
  return key;
}

// Mouse and keyboard state
const MOUSE = {
  isDragging: false,
  lastX: 0,
  lastY: 0,
  rotationX: 0,
  rotationY: 0,
  targetRotationX: 0,
  targetRotationY: 0,
  sensitivity: 0.005,
  smoothness: 0.1
};

const KEYS = {
  w: false,
  a: false,
  s: false,
  d: false,
  space: false,
  shift: false
};

// Game state
const GAME_STATE = {
  userId: null,
  characterId: null,
  characterData: null,
  isLoggedIn: false,
  cameraMode: 'third-person',
  isInVR: false,
  allowGuestTeleport: false  // 后台「系统配置→系统参数→允许游客传送」总开关，启动时拉取
};

// 暴露到全局作用域
if (typeof window !== 'undefined') {
  window.MOUSE = MOUSE;
  window.KEYS = KEYS;
  window.GAME_STATE = GAME_STATE;
}

// Update debug panel every 100ms（接入 BgThrottle：页面后台时冻结）
(function () {
  const debugFn = () => {
    updateDebugPanel();
    debugUpdateCounter++;
  };
  if (window.BgThrottle) window.BgThrottle.every('main.debug', 100, debugFn);
  else setInterval(debugFn, 100);
})();

/* 【2026-10-24 修复】不再等 window.load。
   实测：360 等 Chromium 套壳浏览器的扩展会在页面里创建隐形子资源（qhres2.com 的 svg），
   一旦其中某个请求 pending，浏览器就永远不 fire load → 整个世界初始化一步不执行
   （表现为"空世界卡十几秒"，且 gameWorld 恒为 null）。
   DOMContentLoaded 只等 HTML 解析 + 同步脚本（本机实测 211ms），不受任何子资源影响。 */
const bootGame = async () => {
  try {
    // 读取后台「允许游客传送」总开关（公开 GET，失败默认 false = 仅登录可用）
    try {
      const cfgRes = await fetch('/api/config/world-settings');
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        GAME_STATE.allowGuestTeleport = cfg.allow_guest_teleport === true || String(cfg.allow_guest_teleport) === 'true';
      }
    } catch (e) { /* 读开关失败保持默认关闭 */ }

    // 优先检测跨世界传送参数
    const urlParams = new URLSearchParams(window.location.search);
    const isTeleport = urlParams.get('teleport') === 'true';
    const teleportToken = urlParams.get('token');

    if (isTeleport && teleportToken) {
      // 有传送Token，直接验证并登录，不显示登录页
      await handleTeleportArrival(teleportToken);
      return;
    }

    // Check if user is logged in
    const token = localStorage.getItem('token');
    if (!token) {
      // 游客模式：直接进入世界浏览，持续提示注册
      initializeGameAsGuest();
      return;
    }

    // Initialize game
    await initializeGame();
  } catch (error) {
    console.error('Initialization error:', error);
    UI.showNotification(PlayerText.t("错误"), PlayerText.t("初始化失败：") + PlayerText.message(error.message, error.code));
  }
};

// 启动入口：DOM 就绪即跑（不再等 load）。脚本被延后执行（readyState 已过 loading）时直接跑。
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootGame, { once: true });
} else {
  bootGame();
}

// 本页传送专用，刷新与 WS 重连可以沿用，普通登录不会唤醒历史副本。
function rememberPetVisit(pets) {
  try {
    if (pets && pets.visit) sessionStorage.setItem('petVisit', pets.visit);
    else sessionStorage.removeItem('petVisit');
  } catch (_) {}
}

// 处理从其他世界传送过来的到达流程
async function handleTeleportArrival(teleportToken) {
  // 显示加载画面
  const loadingScreen = document.getElementById('loadingScreen');
  if (loadingScreen) {
    loadingScreen.style.display = 'flex';
    const loadingText = loadingScreen.querySelector('.loading-text') || loadingScreen.querySelector('p');
    if (loadingText) loadingText.textContent = PlayerText.t("正在验证传送...");
  }

  try {
    const response = await fetch('/api/federation/teleport/receive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ teleportToken })
    });
    const data = await response.json();

    if (data.success) {
      // 保存登录信息
      localStorage.setItem('token', data.token);
      rememberPetVisit(data.pets);
      localStorage.setItem('userId', data.user?.id || '');
      localStorage.setItem('characterId', data.user?.characterId || '');
      localStorage.setItem('userInfo', JSON.stringify(data.user));

      // ── 写入源世界角色配置 ──
      // 两条路径：
      //   ① 新 token（引用式）：characterConfig.templateRef → 回源拉整行配置
      //   ② 老 token（内联）：characterConfig 里直接带 glbUrl/animUrls/骨骼/音效
      // 两条都要先清掉目标世界本地旧模板缓存，否则会串角色。
      const cc = data.characterConfig;
      if (cc) {
        const ANIM_KEYS = ['idle','walk','run','jump','attack1','attack2','attack3','hit','death',
          'turn_left','turn_right','attack_stab','attack_slash','attack_swing','attack_uppercut','draw_sword','sheath'];
        // 清除目标世界本地旧模板缓存，避免污染
        ANIM_KEYS.forEach(k => localStorage.removeItem('selectedTemplateAnim_' + k));
        localStorage.removeItem('selectedTemplateId');
        localStorage.removeItem('selectedTemplateSkillAnims');

        const _ref = cc.templateRef;
        if (_ref && _ref.templateId && _ref.sourceWorldUrl && window.FedTemplateArrival) {
          // ── ① 引用式：交给 fedTemplateArrival.js 回源拉取（内部三级降级，绝不抛异常）──
          // ⚠️ 这里不能 abort 整个到达流程：拉取失败它会自己降级成「只有模型」或「默认角色」。
          await window.FedTemplateArrival.apply(cc, data.token);
          if (window.SelfContainedChar) window.SelfContainedChar.applyReceived(cc);
          console.log('✅ [Teleport] 角色按引用载入完成:', JSON.stringify(_ref));
        } else {
          // ── ② 老 token：内联配置（绝对URL，GLB/动画/武器直接跨域加载）—— 原逻辑不动 ──
          // 【2026-11-30】老 token 说明角色配置是内联带来的、没有模板引用。
          // 必须清掉上一次联邦到达留下的 fedSource*，否则下一次传送会把**过期的引用**
          // 一路透传下去（指向旧世界的旧模板），到那边拉到的是另一个角色。
          if (window.FederationPayload && window.FederationPayload.clearFedSource) {
            window.FederationPayload.clearFedSource();
          }
          // 写入源世界角色配置
          if (cc.glbUrl)             localStorage.setItem('selectedTemplateGlbUrl',       cc.glbUrl);
          if (cc.templateName)       localStorage.setItem('selectedTemplateName',         cc.templateName);
          if (cc.modelHeight)        localStorage.setItem('selectedTemplateHeight',       cc.modelHeight);
          if (cc.boneMapConfig)      localStorage.setItem('selectedTemplateBoneMap',      JSON.stringify(cc.boneMapConfig));
          if (cc.weaponSocketConfig) localStorage.setItem('selectedTemplateWeaponSocket', JSON.stringify(cc.weaponSocketConfig));
          if (cc.calibrationConfig)  localStorage.setItem('selectedTemplateCalibration',  JSON.stringify(cc.calibrationConfig));
          if (cc.weaponConfig)       localStorage.setItem('selectedTemplateWeaponConfig', JSON.stringify(cc.weaponConfig));
          if (cc.animUrls) {
            ANIM_KEYS.forEach(k => {
              if (cc.animUrls[k]) localStorage.setItem('selectedTemplateAnim_' + k, cc.animUrls[k]);
            });
          }
          // 音效（绝对URL）：跨世界传递，实现在 soundFederation.js
          const _sndCount = window.SoundFederation
            ? window.SoundFederation.applyReceived(cc)
            : { anim: 0, weapon: 0 };
          if (window.SelfContainedChar) window.SelfContainedChar.applyReceived(cc);
          console.log('✅ [Teleport] 角色配置已从源世界同步（内联）:', cc.sourceWorldUrl, '| GLB:', cc.glbUrl, '| 音效:', _sndCount.anim + '动作/' + _sndCount.weapon + '武器');
        }
      }

      // ── 写入源世界背包API信息（目标世界背包将直接读取源世界数据）──
      // 语义澄清：federatedInventoryApiUrl 存的是「上一跳签发 token 的世界」
      // （inv.apiBaseUrl = 签 token 时的 window.location.origin），每次传送都会覆盖更新；
      // 真正的「家园世界」是下面的 homeWorldApiUrl（首次锁定后不覆盖）。两者别混。
      const inv = data.inventoryInfo;
      if (inv && inv.apiBaseUrl && inv.userId) {
        localStorage.setItem('federatedInventoryApiUrl', inv.apiBaseUrl);
        localStorage.setItem('federatedUserId',          inv.userId);
        localStorage.setItem('federatedToken',           inv.token || '');
        console.log('✅ [Teleport] 背包API已指向源世界:', inv.apiBaseUrl);

        // ── 家园世界模式：homeWorld* 只在第一次（没有时）写入，多跳时永远不覆盖 ──
        // homeWorldApiUrl 存的是玩家注册的那个"家园世界"，不随多跳而改变
        if (!localStorage.getItem('homeWorldApiUrl') && inv.homeWorldApiUrl) {
          localStorage.setItem('homeWorldApiUrl',  inv.homeWorldApiUrl);
          localStorage.setItem('homeWorldUserId',  inv.homeWorldUserId || inv.userId);
          localStorage.setItem('homeWorldToken',   inv.homeWorldToken  || inv.token || '');
          console.log('✅ [Teleport] 家园世界已锁定:', inv.homeWorldApiUrl);
        } else if (localStorage.getItem('homeWorldApiUrl')) {
          console.log('✅ [Teleport] 家园世界保持不变:', localStorage.getItem('homeWorldApiUrl'));
        }
      } else {
        localStorage.removeItem('federatedInventoryApiUrl');
        localStorage.removeItem('federatedUserId');
        localStorage.removeItem('federatedToken');
        // 离开联邦模式（回到家园世界）时清除 homeWorld* 记录
        localStorage.removeItem('homeWorldApiUrl');
        localStorage.removeItem('homeWorldUserId');
        localStorage.removeItem('homeWorldToken');
      }

      // ── 落地坐标：源世界在 token 的 context.position 里给的 ──
      // null/缺失 = 「出生点模式」，落到本世界自己的 world_spawn_point（initializeGame 默认行为）
      try {
        const ap = data.context && data.context.position;
        if (ap && [ap.x, ap.y, ap.z].every((v) => Number.isFinite(Number(v)))) {
          sessionStorage.setItem('teleportArrival', JSON.stringify({
            x: Number(ap.x), y: Number(ap.y), z: Number(ap.z)
          }));
          console.log('✅ [Teleport] 收到落地坐标:', ap);
        } else {
          sessionStorage.removeItem('teleportArrival');
          console.log('✅ [Teleport] 未指定落地坐标，将使用本世界出生点');
        }
      } catch (e) {
        console.warn('[Teleport] 解析落地坐标失败:', e);
      }

      // 清除URL参数后初始化世界
      const cleanUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
      window.i18n?.syncAccount?.();

      // 兜底看门狗：initializeGame 内部若有某个 await 长期挂起（既不 resolve 也不 reject），
      // 遮罩会一直挂着 —— 表现为「传送成功、世界已经能跑，但一直卡在加载画面」。
      // 12 秒后强制收起遮罩，保证玩家能操作（正常情况下 finally 会先清掉它）。
      const maskWatchdog = setTimeout(() => {
        console.warn('[Teleport] 初始化超过 12s 未完成，强制收起加载遮罩');
        try { UI.hideLoadingScreen(); } catch (_) {}
      }, 12000);
      try {
        await initializeGame();
      } finally {
        clearTimeout(maskWatchdog);
      }

      // 世界初始化后显示欢迎消息
      setTimeout(() => {
        UI.showNotification('🌀 ' + PlayerText.t("传送成功"), (PlayerText.locale() === 'zh-CN' && data.message) || PlayerText.t("欢迎来到新世界！"), 4000);
        // 🐾 宠物随行：带过来 N 只宠物
        if (data.pets && data.pets.brought > 0) {
          setTimeout(() => {
            UI.showNotification('🐾 ' + PlayerText.t('宠物随行'), PlayerText.locale() === 'en-US' ? 'Pets brought along: ' + data.pets.brought : '带过来 ' + data.pets.brought + ' 只宠物', 4000);
          }, 900);
        }
      }, 2000);
    } else {
      // 传送验证失败，显示登录页
      console.warn('传送验证失败:', data.error);
      // 清掉残留的落地坐标，避免玩家之后以游客/手动登录进来被拉到别处
      try { sessionStorage.removeItem('teleportArrival'); } catch (_) {}
      // 清除URL参数
      window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
      showLoginScreen();
      setTimeout(() => {
        UI.showNotification('⚠️ ' + PlayerText.t("传送失败"), PlayerText.message(data.error, data.code) || PlayerText.t("传送验证失败，请手动登录"), 4000);
      }, 500);
    }
  } catch (error) {
    console.error('传送到达处理失败:', error);
    window.history.replaceState({}, document.title, window.location.origin + window.location.pathname);
    showLoginScreen();
  }
}

// ── 游客模式：无需登录即可浏览世界 ──
async function initializeGameAsGuest() {
  try {
    // 使用 sessionStorage 保持同一标签页内游客ID一致（刷新不变化）
    let guestId = sessionStorage.getItem('guestId');
    if (!guestId) {
      guestId = 'guest_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      sessionStorage.setItem('guestId', guestId);
    }

    GAME_STATE.userId = null;
    GAME_STATE.characterId = guestId;
    GAME_STATE.characterData = null;
    GAME_STATE.isLoggedIn = false;
    GAME_STATE.isGuest = true;

    MOUSE.targetRotationX = MOUSE.rotationX;
    MOUSE.targetRotationY = MOUSE.rotationY;

    // 创建3D世界
    const canvas = document.getElementById('canvas');
    gameWorld = new World(canvas);
    window.gameWorld = gameWorld;

    // 获取出生点
    const spawnPosition = gameWorld.getSpawnPosition();
    console.log('🎮 游客初始化位置:', spawnPosition);

    // 创建游客玩家（无角色数据，无GLB模板）
    player = new Player(gameWorld, guestId, null, null);
    player.position.set(spawnPosition.x, spawnPosition.y, spawnPosition.z);
    window.player = player;
    window.soundManager?.loadTemplateAudio({});

    // 初始化画廊系统（虚拟世界中显示照片/视频）
    if (typeof window.initGallerySystem === 'function') {
      window.initGallerySystem(gameWorld.scene, gameWorld.camera, player.characterGroup);
    }

    // 连接WebSocket
    await WSClient.connect(CONFIG.WS_URL);

    // 发送游客加入消息（标记isGuest=true）
    WSClient.send({
      type: 'PLAYER_JOIN',
      payload: {
        characterId: guestId,
        characterName: '游客',
        position: spawnPosition,
        glbUrl: null,
        animUrls: null,
        weaponConfig: null,
        boneMapConfig: null,
        weaponSocketConfig: null,
        calibrationConfig: null,
        isGuest: true,
      },
    });

    // 加载世界实体
    await loadWorldEntities();

    // Building Manager
    if (typeof BuildingManager !== 'undefined') {
      const buildingManager = new BuildingManager(gameWorld, gameWorld.camera, gameWorld.renderer);
      gameWorld.buildingManager = buildingManager;
      console.log('✅ Building Manager initialized');
    }

    // 启动UI更新
    startUIUpdates();

    // 隐藏加载画面
    UI.hideLoadingScreen();

    // 游客欢迎消息
    UI.addChatMessage(PlayerText.t("系统"), '🌟 ' + PlayerText.t("游览模式 - 您可以自由浏览世界"));
    UI.showNotification(PlayerText.t("游览模式"), PlayerText.t("点击画面启用控制") + ' | ' + PlayerText.t("注册登录获得完整身份"), 3500);

    // 设置快捷键
    setupKeyboardShortcuts();

    // VR支持
    if (CONFIG.ENABLE_VR) {
      setupVRSupport();
    }

    // 启动世界循环
    console.log('Starting game loop (guest mode)...');
    gameLoop();

    // 初始化坐标复制按钮
    setTimeout(() => {
      initializeCopyCoordinates();
    }, 500);

    // 显示游客提示条（常驻顶部）
    showGuestBanner();
  } catch (error) {
    console.error('游客初始化失败:', error);
    UI.showNotification(PlayerText.t("错误"), PlayerText.t("初始化失败：") + PlayerText.message(error.message, error.code));
  }
}

// ── 游客提示条（常驻页面顶部）──
function showGuestBanner() {
  const existing = document.getElementById('guestBanner');
  if (existing) existing.remove();

  const banner = document.createElement('div');
  banner.id = 'guestBanner';
  const guestBannerText = _t('guestBanner.text');
  const loginBtnText = _t('guestBanner.loginBtn');
  const registerBtnText = _t('guestBanner.registerBtn');
  banner.innerHTML =
    '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 16px;">' +
      '<span style="display:flex;align-items:center;gap:6px;">' +
        '<span style="font-size:18px;">🌟</span>' +
        '<span data-i18n="guestBanner.text">' + guestBannerText + '</span>' +
      '</span>' +
      '<div style="display:flex;gap:8px;">' +
        '<button id="guest-login-btn" data-i18n="guestBanner.loginBtn" style="padding:5px 14px;background:#00ff00;color:#000;border:none;border-radius:4px;cursor:pointer;font-weight:bold;font-size:12px;font-family:\'Courier New\',monospace;">' + loginBtnText + '</button>' +
        '<button id="guest-register-btn" data-i18n="guestBanner.registerBtn" style="padding:5px 14px;background:rgba(0,255,0,0.2);color:#00ff00;border:1px solid #00ff00;border-radius:4px;cursor:pointer;font-size:12px;font-family:\'Courier New\',monospace;">' + registerBtnText + '</button>' +
      '</div>' +
    '</div>';
  banner.style.cssText =
    'position:fixed;top:0;left:0;right:0;z-index:3000;' +
    'background:rgba(20,20,30,0.95);color:#00ff00;' +
    'border-bottom:1px solid #00ff00;' +
    'font-family:\'Courier New\',monospace;font-size:13px;';

  document.body.appendChild(banner);

  banner.querySelector('#guest-login-btn').addEventListener('click', () => showLoginScreen());
  banner.querySelector('#guest-register-btn').addEventListener('click', () => {
    const dummyLogin = document.createElement('div');
    dummyLogin.style.display = 'none';
    document.body.appendChild(dummyLogin);
    showRegisterDialog(dummyLogin);
  });
}

// Copy coordinates functionality
function initializeCopyCoordinates() {
  console.log('Initializing copy coordinates button...');
  const copyBtn = document.getElementById('copy-coords-btn');
  console.log('Copy button element:', copyBtn);
  console.log('Button computed style:', copyBtn ? window.getComputedStyle(copyBtn).pointerEvents : 'N/A');
  
  if (copyBtn) {
    console.log('Copy button found, adding click listener...');
    
    // Remove any existing listeners by cloning
    const newBtn = copyBtn.cloneNode(true);
    copyBtn.parentNode.replaceChild(newBtn, copyBtn);
    
    // Add mouseover/mouseout effects via JavaScript
    newBtn.addEventListener('mouseenter', () => {
      newBtn.style.background = 'linear-gradient(135deg, rgba(0, 255, 0, 0.4), rgba(0, 200, 0, 0.5))';
      newBtn.style.transform = 'scale(1.05)';
    });
    
    newBtn.addEventListener('mouseleave', () => {
      newBtn.style.background = 'linear-gradient(135deg, rgba(0, 255, 0, 0.2), rgba(0, 200, 0, 0.3))';
      newBtn.style.transform = 'scale(1)';
    });
    
    newBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      console.log('Copy button clicked!');
      console.log('Player object:', player);
      console.log('Player position:', player ? player.position : 'null');
      
      if (player && player.position) {
        const x = player.position.x.toFixed(1);
        const y = player.position.y.toFixed(1);
        const z = player.position.z.toFixed(1);
        const coords = `X:${x} Y:${y} Z:${z}`;
        
        console.log('Copying coordinates:', coords);
        
        // Try to copy to clipboard
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(coords)
            .then(() => {
              console.log('Copy successful!');
              // Success feedback
              const originalText = newBtn.innerHTML;
              newBtn.innerHTML = '✅ ' + PlayerText.t("已复制！");
              newBtn.style.background = 'linear-gradient(135deg, rgba(0, 255, 0, 0.6), rgba(0, 255, 0, 0.8))';
              newBtn.style.transform = 'scale(1.05)';
              
              // Show detailed notification
              UI.showNotification('📋 ' + PlayerText.t("坐标已复制到剪贴板"), `${coords}\n\n${PlayerText.t("可分享此坐标给其他玩家")}`, 3000);
              
              // Reset button after 3 seconds
              setTimeout(() => {
                newBtn.innerHTML = originalText;
                newBtn.style.background = 'linear-gradient(135deg, rgba(0, 255, 0, 0.2), rgba(0, 200, 0, 0.3))';
                newBtn.style.transform = 'scale(1)';
              }, 3000);
            })
            .catch(err => {
              console.error('复制失败:', err);
              // Fallback: show prompt with coordinates
              prompt('📋 ' + PlayerText.t("请手动复制坐标:"), coords);
            });
        } else {
          // Fallback for older browsers
          console.log('Using fallback copy method...');
          const textarea = document.createElement('textarea');
          textarea.value = coords;
          textarea.style.position = 'fixed';
          textarea.style.opacity = '0';
          document.body.appendChild(textarea);
          textarea.select();
          
          try {
            document.execCommand('copy');
            console.log('Fallback copy successful!');
            const originalText = newBtn.innerHTML;
            newBtn.innerHTML = '✅ ' + PlayerText.t("已复制！");
            newBtn.style.background = 'linear-gradient(135deg, rgba(0, 255, 0, 0.6), rgba(0, 255, 0, 0.8))';
            UI.showNotification('📋 ' + PlayerText.t("坐标已复制"), coords, 2000);
            
            setTimeout(() => {
              newBtn.innerHTML = originalText;
              newBtn.style.background = 'linear-gradient(135deg, rgba(0, 255, 0, 0.2), rgba(0, 200, 0, 0.3))';
            }, 3000);
          } catch (err) {
            console.error('Fallback copy failed:', err);
            prompt('📋 ' + PlayerText.t("请手动复制坐标:"), coords);
          }
          
          document.body.removeChild(textarea);
        }
      } else {
        console.warn('Player or position not available');
        UI.showNotification('⚠️ ' + PlayerText.t("提示"), PlayerText.t("玩家位置未加载，请稍候重试"), 2000);
      }
    });
    console.log('Copy button listener added successfully');
  } else {
    console.error('Copy button not found in DOM!');
  }
}

async function initializeGame() {
  try {
    // 初始化鼠标目标旋转角度
    MOUSE.targetRotationX = MOUSE.rotationX;
    MOUSE.targetRotationY = MOUSE.rotationY;
    
    // Restore session data
    GAME_STATE.userId = localStorage.getItem('userId');
    GAME_STATE.characterId = localStorage.getItem('characterId');
    if (!GAME_STATE.characterId || GAME_STATE.characterId === 'undefined') {
      rememberPetVisit(null);
      localStorage.removeItem('token');
      localStorage.removeItem('userId');
      localStorage.removeItem('characterId');
      window.location.reload();
      return;
    }

    // Create 3D world
    const canvas = document.getElementById('canvas');
    gameWorld = new World(canvas);
    window.gameWorld = gameWorld; // Make accessible globally

    // Load character data
    const characterData = await API.getCharacter(GAME_STATE.characterId);
    GAME_STATE.characterData = characterData;

    // 设置技能管理器的角色ID
    if (window.skillManager) {
      window.skillManager.setCharacterId(GAME_STATE.characterId);
    }

    // Create player controller at spawn position
    // Note: World will load spawn point asynchronously, but provides default position immediately
    let spawnPosition = gameWorld.getSpawnPosition();
    // 跨世界传送落地：源世界在联邦 token 里带了坐标就用它，没带（出生点模式）用本世界出生点。
    // handleTeleportArrival 把坐标写进 sessionStorage，这里消费一次就删，
    // 避免玩家之后手动刷新页面还被拉回那个坐标。
    try {
      const rawArrival = sessionStorage.getItem('teleportArrival');
      if (rawArrival) {
        sessionStorage.removeItem('teleportArrival');
        const ap = JSON.parse(rawArrival);
        if (ap && [ap.x, ap.y, ap.z].every((v) => Number.isFinite(Number(v)))) {
          spawnPosition = { x: Number(ap.x), y: Number(ap.y), z: Number(ap.z) };
          console.log('🎯 [Teleport] 使用跨世界落地坐标:', spawnPosition);
        }
      }
    } catch (e) {
      console.warn('[Teleport] 读取落地坐标失败，按出生点处理:', e);
    }
    console.log('🎮 初始化玩家位置:', spawnPosition);

    // 读取已选角色模板 GLB 及所有MVP动画
    // 防御字符串 "null"（localStorage.setItem('key', null) 会存入字符串 "null"）
    const selectedGlbUrl = (() => {
      const v = localStorage.getItem('selectedTemplateGlbUrl');
      return (!v || v === 'null' || v.trim() === '') ? null : v;
    })();
    const selectedWalkUrl = localStorage.getItem('selectedTemplateWalkUrl') || null;
    const selectedRunUrl = localStorage.getItem('selectedTemplateRunUrl') || null;
    const selectedTemplateId = localStorage.getItem('selectedTemplateId') || null;
    // 读取武器配置
    let selectedWeaponConfig = null;
    try {
      const wcRaw = localStorage.getItem('selectedTemplateWeaponConfig');
      if (wcRaw) selectedWeaponConfig = JSON.parse(wcRaw);
    } catch(e) {}
    // 读取全部基础动画URL（不限制文件名白名单，支持所有新建角色模板）
    const MVP_ANIM_KEYS = ['idle','walk','run','jump','attack1','attack2','attack3','hit','death',
      'turn_left','turn_right','attack_stab','attack_slash','attack_swing','attack_uppercut','draw_sword','sheath'];
    const selectedAnimUrls = {};
    MVP_ANIM_KEYS.forEach(k => {
      const v = localStorage.getItem('selectedTemplateAnim_'+k);
      if (v && v.trim() !== '') selectedAnimUrls[k] = v;
    });
    // 兼容旧存储（walk/run）
    if (!selectedAnimUrls.walk && selectedWalkUrl) selectedAnimUrls.walk = selectedWalkUrl;
    if (!selectedAnimUrls.run  && selectedRunUrl)  selectedAnimUrls.run  = selectedRunUrl;
    // 读取扩展技能动画URL
    try {
      const skillAnimsRaw = localStorage.getItem('selectedTemplateSkillAnims');
      if (skillAnimsRaw) {
        const skillAnims = JSON.parse(skillAnimsRaw);
        skillAnims.forEach(s => {
          if (s.id && s.anim_glb_url) {
            selectedAnimUrls['skill_' + s.id] = s.anim_glb_url;
          }
        });
      }
    } catch(e) { console.warn('[main] 读取技能动画缓存失败', e); }

    if (selectedGlbUrl) {
      console.log('🎭 使用角色模板 GLB:', selectedGlbUrl,
        '| 已配置动画:', Object.keys(selectedAnimUrls).join('/'));
    }

    // 加载动画的函数（统一入口，接收实际生效的 glbUrl 参数，避免闭包旧值问题）
    const scheduleLoadAnims = (animUrls, effectiveGlbUrl) => {
      const glb = effectiveGlbUrl || selectedGlbUrl;
      if (!glb || Object.keys(animUrls).length === 0) return;
      console.log('🎬 开始加载动画，模型URL:', glb, '动画列表:', Object.keys(animUrls).join('/'));
      Object.entries(animUrls).forEach(([type, url]) => {
        if (url) gameWorld._loadPlayerAnimGlb(GAME_STATE.characterId, type, url);
      });
    };

    // 从API加载模板完整配置的函数（统一入口）
    const loadTemplateFromApi = (resolvedGlbUrlArg) => {
      return fetch('/api/public/character-templates')
        .then(r => r.json())
        .then(data => {
          const templates = data.templates || [];
          // 优先按 templateId 匹配，fallback 用 glbUrl 反查
          let tmpl = selectedTemplateId
            ? templates.find(t => String(t.id) === String(selectedTemplateId))
            : null;
          if (!tmpl) {
            const glbToMatch = resolvedGlbUrlArg || selectedGlbUrl;
            if (glbToMatch) {
              tmpl = templates.find(t => t.glb_url && (
                t.glb_url === glbToMatch ||
                glbToMatch.endsWith(t.glb_url) ||
                t.glb_url.endsWith(glbToMatch.replace(/^.*\/uploads\//, '/uploads/'))
              ));
              if (tmpl) {
                console.log('🔍 [main] 通过GLB URL反查到模板:', tmpl.name);
                localStorage.setItem('selectedTemplateId', tmpl.id);
              }
            }
          }
          if (!tmpl) {
            console.warn('🚫 API中未找到模板ID:', selectedTemplateId, '且GLB URL无法反查, glbToMatch:', resolvedGlbUrlArg || selectedGlbUrl);
            console.warn('🚫 服务器返回模板列表:', templates.map(t => t.id + '|' + t.name + '|' + t.glb_url).join(', '));
            return resolvedGlbUrlArg;
          }
          console.log('✅ API返回模板:', tmpl.name, 'GLB:', tmpl.glb_url);

          // 确定最终 GLB URL
          let finalGlbUrl = resolvedGlbUrlArg || selectedGlbUrl;
          if (!finalGlbUrl && tmpl.glb_url && tmpl.glb_url !== 'null') {
            finalGlbUrl = tmpl.glb_url;
            localStorage.setItem('selectedTemplateGlbUrl', finalGlbUrl);
            console.log('🔄 从API补全GLB URL:', finalGlbUrl);
          }

          // 补全动画URL
          MVP_ANIM_KEYS.forEach(k => {
            const url = tmpl[`anim_${k}_url`];
            if (url && url !== 'null' && !selectedAnimUrls[k]) {
              selectedAnimUrls[k] = url;
              localStorage.setItem('selectedTemplateAnim_' + k, url);
            }
          });

          // 无论如何都覆盖写入骨骼映射、校准参数、武器插槽（以服务器数据为准）
          if (tmpl.bone_mapping_config)  localStorage.setItem('selectedTemplateBoneMap',      JSON.stringify(tmpl.bone_mapping_config));
          if (tmpl.weapon_socket_config) localStorage.setItem('selectedTemplateWeaponSocket', JSON.stringify(tmpl.weapon_socket_config));
          if (tmpl.calibration_config)   localStorage.setItem('selectedTemplateCalibration',  JSON.stringify(tmpl.calibration_config));
          if (tmpl.fit_config)           localStorage.setItem('selectedTemplateFitConfig',     JSON.stringify(tmpl.fit_config));
          // 武器配置：始终以服务器数据为准（覆盖旧缓存）
          // weapon_lib_config 是武器库实际配置（服务器新旧版本均会返回），优先使用
          const _effectiveWeaponConfig = (() => {
            const base = (tmpl.weapon_config && typeof tmpl.weapon_config === 'object') ? tmpl.weapon_config : {};
            const lib  = (tmpl.weapon_lib_config && typeof tmpl.weapon_lib_config === 'object') ? tmpl.weapon_lib_config : {};
            const merged = Object.assign({}, base, lib);
            if (tmpl.weapon_id) {
              merged.weapon_id = tmpl.weapon_id;
              if (tmpl.weapon_name) merged.weapon_name = tmpl.weapon_name;
              if (tmpl.weapon_type_from_lib) merged.weapon_type = tmpl.weapon_type_from_lib;
            }
            return merged;
          })();
          console.log('[main] 模板 weapon_id:', tmpl.weapon_id, '| weapon_config:', JSON.stringify(tmpl.weapon_config), '| weapon_lib_config:', JSON.stringify(tmpl.weapon_lib_config), '| merged:', JSON.stringify(_effectiveWeaponConfig));
          if (tmpl.weapon_id && Object.keys(_effectiveWeaponConfig).length > 0) {
            localStorage.setItem('selectedTemplateWeaponConfig', JSON.stringify(_effectiveWeaponConfig));
            selectedWeaponConfig = _effectiveWeaponConfig;
            console.log('✅ [main] 武器配置已从服务器同步:', JSON.stringify(_effectiveWeaponConfig));
          } else if (!tmpl.weapon_id) {
            // 模板无武器，清空缓存
            localStorage.removeItem('selectedTemplateWeaponConfig');
            selectedWeaponConfig = null;
          }

          if (tmpl.model_height) localStorage.setItem('selectedTemplateHeight', String(tmpl.model_height));

          // 保存模板数据（含音效配置），供声音系统使用
          _currentTmplData = tmpl;

          console.log('✅ 模板配置已从API补全，GLB:', finalGlbUrl, '动画:', Object.keys(selectedAnimUrls).join('/') || '(无)');
          return finalGlbUrl;
        });
    };

    // 在创建 Player 之前，先从 API 补全模板配置（确保 weaponConfig 写入 localStorage 再创建角色）
    console.log('[main] 预加载检查 selectedTemplateId:', selectedTemplateId, '| selectedGlbUrl:', selectedGlbUrl);
    let _finalGlbUrl = selectedGlbUrl;
    const skipTemplateApi = window.SelfContainedChar &&
      window.SelfContainedChar.isActive() &&
      window.SelfContainedChar.isSelfContainedModeEnabled();
    if (skipTemplateApi) {
      console.log('[main] 自包含角色包模式：跳过本地模板 API 补全，使用源世界动画');
    }

    // 【2026-11-30 引用式改造】联邦到达：角色配置来自源世界，已写进 localStorage。
    // ⚠️ 这里必须跳过 loadTemplateFromApi —— 它内部有一段兜底反查（按 glbUrl 尾段匹配
    //    **本世界**模板），两站 uploads 是同步的，同相对路径几乎必然命中，
    //    然后用本世界的 bone_mapping_config / calibration_config / weapon_socket_config /
    //    fit_config 硬覆盖刚拉来的源世界配置。这就是「同源保证」会被破坏的位置。
    //    判据用 isActive()（有 fedSourceTemplateId 且未重选本地模板），刷新页面也成立。
    const skipFederatedOverride = !!(window.FedTemplateArrival && window.FedTemplateArrival.isActive());
    if (skipFederatedOverride) {
      console.log('[main] 联邦到达：跳过本地模板 API 补全（防止本世界配置覆盖源世界配置）');
    }

    if (!skipTemplateApi && !skipFederatedOverride && (selectedTemplateId || selectedGlbUrl)) {
      try {
        _finalGlbUrl = await loadTemplateFromApi(selectedGlbUrl);
        console.log('✅ [main] 模板配置预加载完成，动画:', Object.keys(selectedAnimUrls).join('/') || '(无)');
      } catch (err) {
        console.warn('🚫 [main] 模板配置预加载失败，使用缓存:', err);
      }
    } else if (!skipTemplateApi && !skipFederatedOverride) {
      console.log('[main] 未选择角色模板，跳过预加载，将使用默认外观');
    }

    // 此时 localStorage 里的 selectedTemplateWeaponConfig 已是最新，再创建 Player
    player = new Player(gameWorld, GAME_STATE.characterId, characterData, _finalGlbUrl || selectedGlbUrl);

    // Set player initial position to spawn point
    player.position.set(spawnPosition.x, spawnPosition.y, spawnPosition.z);

    window.player = player;  // Make accessible globally

    // 初始化画廊系统（虚拟世界中显示照片/视频）
    if (typeof window.initGallerySystem === 'function') {
      window.initGallerySystem(gameWorld.scene, gameWorld.camera, player.characterGroup);
    }

    // Initialize voice manager
    // 注意：不再进世界自动开麦（隐私问题），语音技能识别由 V 键手动开关；
    // 🎤 按钮由 voiceChat.js（附近语音对讲 PTT）接管
    try {
      voiceManager = new VoiceManager(player);
      window.voiceManagerInstance = voiceManager; // 供 V 键语音识别开关使用
    } catch (voiceErr) {
      console.warn('[main] 语音管理器初始化失败:', voiceErr.message);
      // 语音失败不影响世界继续运行
    }

    // Initialize skills manager (SkillsManager not available, skip)
    // skillsManager = new SkillsManager(player);

    // Connect to WebSocket
    await WSClient.connect(CONFIG.WS_URL);

    // 加载自己的 GLB 和动画
    if (window.SelfContainedChar && player && player.characterGroup) {
      window.SelfContainedChar.markGroup(player.characterGroup, window.SelfContainedChar.isActive());
    }

    if (_finalGlbUrl) {
      const playerData = gameWorld.players.get(GAME_STATE.characterId);
      if (playerData) {
        if (!selectedGlbUrl || _finalGlbUrl !== selectedGlbUrl) {
          gameWorld._loadPlayerGlb(GAME_STATE.characterId, playerData.group, playerData.nameSprite, _finalGlbUrl);
          if (player) player.glbUrl = _finalGlbUrl;
        }
      }
      scheduleLoadAnims(selectedAnimUrls, _finalGlbUrl);
    }

    // ── 加载角色模板音效到内存 ──
    // 模板音效优先；跨世界到达（_currentTmplData 为空）时用源世界带来的音效。
    // 判定与缓存实现在 soundFederation.js（本文件已超 500 行，只保留调用）。
    // 注意：模板音效为空也要加载，走内置音效并清除上一模板的循环。
    if (typeof soundManager !== 'undefined' && soundManager.loadTemplateAudio) {
      const _sndPick = window.SoundFederation
        ? window.SoundFederation.resolveForLoad(_currentTmplData)
        : { cfg: { anim_sounds: {}, weapon_sounds: {} }, from: 'none' };
      soundManager.loadTemplateAudio(_sndPick.cfg);
      const _srcName = _sndPick.from === 'federated' ? '跨世界' : (_sndPick.from === 'template' ? '本地模板' : '无配置');
      console.log('✅ [main] 音效加载（' + _srcName + '）:',
        Object.keys(_sndPick.cfg.anim_sounds || {}).join('/') || '(无动作音效)',
        Object.keys(_sndPick.cfg.weapon_sounds || {}).join('/') || '(无武器音效)');
    } else {
      console.log('[main] soundManager 未就绪，跳过音效加载');
    }

    // Send player join message with spawn position（此时 selectedAnimUrls 已被 loadTemplateFromApi 填充）
    // 读取骨骼映射、武器插槽、校准配置，用于其他玩家正确显示角色
    let _boneMapConfig = null, _weaponSocketConfig = null, _calibrationConfig = null;
    try {
      const bmRaw = localStorage.getItem('selectedTemplateBoneMap');
      if (bmRaw) _boneMapConfig = JSON.parse(bmRaw);
    } catch(e) {}
    try {
      const wsRaw = localStorage.getItem('selectedTemplateWeaponSocket');
      if (wsRaw) _weaponSocketConfig = JSON.parse(wsRaw);
    } catch(e) {}
    try {
      const calRaw = localStorage.getItem('selectedTemplateCalibration');
      if (calRaw) _calibrationConfig = JSON.parse(calRaw);
    } catch(e) {}
    let petVisit;
    try { petVisit = sessionStorage.getItem('petVisit') || undefined; } catch (_) {}
    WSClient.send({
      type: 'PLAYER_JOIN',
      payload: {
        petVisit,
        characterId: GAME_STATE.characterId,
        characterName: characterData.character.name,
        position: spawnPosition,
        glbUrl: _finalGlbUrl || null,
        animUrls: Object.keys(selectedAnimUrls).length > 0 ? selectedAnimUrls : null,
        weaponConfig: selectedWeaponConfig || null,
        boneMapConfig: _boneMapConfig || null,
        weaponSocketConfig: _weaponSocketConfig || null,
        calibrationConfig: (_calibrationConfig && Object.keys(_calibrationConfig).length > 0) ? _calibrationConfig : null,
        isSelfContainedBundle: window.SelfContainedChar ? window.SelfContainedChar.isActive() : false,
      },
    });

    // Load world entities
    await loadWorldEntities();
    
    // Initialize Building Manager (for admin)
    if (typeof BuildingManager !== 'undefined') {
      const buildingManager = new BuildingManager(
        gameWorld,
        gameWorld.camera,
        gameWorld.renderer
      );
      gameWorld.buildingManager = buildingManager;
      console.log('✅ Building Manager initialized');
    }

    // Start UI updates
    startUIUpdates();

    // Hide loading screen
    UI.hideLoadingScreen();

    // Welcome message
    UI.addChatMessage(PlayerText.t("系统"), `${PlayerText.t("欢迎")} ${characterData.character.name} ${PlayerText.t("加入虚拟世界！")}`);
    UI.showNotification(PlayerText.t("连接成功"), PlayerText.t("虚拟世界已初始化 - 点击画面启用控制"), 2000);

    // Setup keyboard shortcuts
    setupKeyboardShortcuts();

    // Setup VR support (if available)
    if (CONFIG.ENABLE_VR) {
      setupVRSupport();
    }

    // Start game loop AFTER everything is initialized
    console.log('Starting game loop...');
    gameLoop();
    
    // Initialize copy coordinates button (after game is fully loaded)
    setTimeout(() => {
      initializeCopyCoordinates();
      console.log('Copy coordinates button initialized');
    }, 500);
  } catch (error) {
    console.error('Game initialization failed:', error);
    // 兜底：初始化失败时也必须把遮罩收起，否则页面会停在加载画面（看起来像卡死/反复刷新）
    try { UI.hideLoadingScreen(); } catch (_) {}
    throw error;
  }
}

async function loadWorldEntities() {
  try {
    // 怪物快照与加载期间的实时消息由 WSClient 统一处理，重连时只更新怪物。
    const worldState = await WSClient.fetchWorldState();

    // Load shops
    worldState.shops.forEach((shop) => {
      // Shops are visual elements in the world
      console.log('Loading shop:', shop.shop_name);
    });

    // Load other players
    worldState.characters.forEach((character) => {
      if (character.id !== GAME_STATE.characterId) {
        const glbUrl = character.glbUrl && character.glbUrl !== 'null' ? character.glbUrl : null;
        const existing = gameWorld.players.get(character.id);
        if (!existing) {
          // 本地没有该玩家，直接添加
          gameWorld.addPlayer(character.id, character.name, character.position, true, glbUrl);
        } else if (glbUrl && !existing.group.userData.glbModel && !existing.group.userData._loadingGlbUrl) {
          // 玩家已存在但还没加载模型，补充加载
          console.log('[main] REST补充加载玩家模型:', character.id, glbUrl);
          gameWorld._loadPlayerGlb(character.id, existing.group, existing.nameSprite, glbUrl);
        }
        // 已有模型或正在加载中：不覆盖，避免破坏正在进行的加载
      }
    });

    // Load portals (传送门)
    await loadPortals();
  } catch (error) {
    console.error('Failed to load world entities:', error);
  }
}

async function loadPortals() {
  try {
    const portals = await API.get('/portal');
    if (!Array.isArray(portals)) {
      console.warn('⚠️ 传送门数据格式异常:', portals);
      return;
    }
    console.log(`📋 加载了 ${portals.length} 个传送门`);
    
    portals.forEach((portal) => {
      gameWorld.addPortal(
        portal.id,
        portal.name,
        portal.source_position,
        portal.target_position,
        portal.portal_type,
        portal.target_world_url || null,
        portal.target_world_name || null,
        portal.target_scene_slug || null,
        portal.translations || {}
      );

      // 【2026-09-16 修复】传送门 rotation/scale 持久化在 transform_overrides，
      // 若 override 已加载则应用（位置以 portals 表为权威来源，不做覆盖）
      const ov = gameWorld._transformOverrides && gameWorld._transformOverrides[portal.id];
      if (ov) {
        const entry = gameWorld.portals.get(portal.id);
        if (entry && entry.group) {
          entry.group.rotation.set(ov.rotation_x || 0, ov.rotation_y || 0, ov.rotation_z || 0);
          entry.group.scale.set(ov.scale_x || 1, ov.scale_y || 1, ov.scale_z || 1);
          entry.group.updateMatrixWorld(true);
        }
      }
    });
    
    UI.addChatMessage('系统', `✨ 已加载 ${portals.length} 个传送门`);
  } catch (error) {
    console.error('❌ 加载传送门失败:', error);
    UI.addChatMessage('系统', '加载传送门失败');
  }
}

function startUIUpdates() {
  // Update minimap every 500ms（接入 BgThrottle：页面后台时冻结）
  const minimapFn = () => {
    if (player && gameWorld) {
      UI.updateMinimap(player.position, Array.from(gameWorld.monsters.values()), []);
    }
  };
  if (window.BgThrottle) window.BgThrottle.every('main.minimap', 500, minimapFn);
  else setInterval(minimapFn, 500);
}

function setupKeyboardShortcuts() {
  // Close button for controls hint
  const closeBtn = document.getElementById('close-controls-hint');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      UI.hideControlsHint();
    });
  }

  const canvas = document.getElementById('canvas');

  // Mouse drag for camera control
  let isFirstMove = false; // 标记是否是拖动后的第一次移动
  
  canvas.addEventListener('mousedown', (e) => {
    // 修复：拖拽 TransformControls gizmo 时禁止相机旋转（否则相机抢鼠标、gizmo拖不动）
    const _bmTc = window.gameWorld && window.gameWorld.buildingManager && window.gameWorld.buildingManager.transformControls;
    if (_bmTc && _bmTc.dragging) return;
    // 左键、右键、中键都可以拖动（兼容手机触摸）
    MOUSE.isDragging = true;
    MOUSE.lastX = e.clientX;
    MOUSE.lastY = e.clientY;
    isFirstMove = true; // 标记为第一次移动
    UI.hideControlsHint();
    
    // 如果是右键，阻止菜单
    if (e.button === 2) {
      e.preventDefault();
    }
  });

  canvas.addEventListener('mouseup', (e) => {
    MOUSE.isDragging = false;
    isFirstMove = false;
  });

  // 左键单击：拾取怪物目标（仅在非拖拽时触发）
  let _mousedownX = 0, _mousedownY = 0;
  let tapStart = null;
  // 宠物等交互在捕获期消费 pointerdown，只有通过的触摸才能触发空挥。
  document.addEventListener('pointerdown', () => { tapStart = null; }, true);
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' && e.isPrimary && !e.defaultPrevented) {
      tapStart = { x:e.clientX, y:e.clientY, time:e.timeStamp };
    }
  });
  canvas.addEventListener('pointercancel', () => { tapStart = null; });
  canvas.addEventListener('mousedown', (e2) => {
    _mousedownX = e2.clientX; _mousedownY = e2.clientY;
  }, true);
  canvas.addEventListener('click', (e) => {
    if (window.gameWorld?.buildingManager?.isAdminMode) return;
    const touch = tapStart;
    tapStart = null;
    if (e.pointerType === 'touch' && !touch) return;
    // 安全修复 D2：游客是只读观察者（无背包/不能打怪），点怪不发 take-damage 请求，
    // 否则会收到 401 并被 api.js 判定为 token 失效、弹出全屏登录框
    if (GAME_STATE && GAME_STATE.isGuest) return;
    // 如果鼠标移动超过5px认为是拖拽，不触发选怪
    if (Math.abs(e.clientX - _mousedownX) > 5 || Math.abs(e.clientY - _mousedownY) > 5) return;
    if (!player || !window.gameWorld || !window.gameWorld.camera) return;

    const rect = canvas.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera({ x: ndcX, y: ndcY }, window.gameWorld.camera);

    const monsterId = window.gameWorld.pickMonster(raycaster);
    if (monsterId && window.gameWorld.monsters.has(monsterId)) {
      player.setTarget(monsterId, window.gameWorld.monsters.get(monsterId));
    } else {
      // 保留手机轻点空地的原有挥击，拖拽、取消追击或点中宠物不挥刀。
      if (player.combatState !== 'idle') {
        player.clearCombat();
      } else if (touch && e.timeStamp - touch.time < 420 &&
          Math.hypot(e.clientX - touch.x, e.clientY - touch.y) <= 6) {
        window.gameWorld.triggerAttackAnimation(GAME_STATE.characterId);
      }
    }
  });

  canvas.addEventListener('mouseleave', () => {
    MOUSE.isDragging = false;
    isFirstMove = false;
  });
  
  // 禁用右键菜单
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  canvas.addEventListener('mousemove', (e) => {
    if (MOUSE.isDragging) {
      // 跳过第一次移动事件，避免初始跳变
      if (isFirstMove) {
        MOUSE.lastX = e.clientX;
        MOUSE.lastY = e.clientY;
        isFirstMove = false;
        return;
      }
      
      const deltaX = e.clientX - MOUSE.lastX;
      const deltaY = e.clientY - MOUSE.lastY;
      
      // 过滤异常大的跳变（防止震动）
      const maxDelta = 100; // 最大允许的单帧移动距离
      if (Math.abs(deltaX) > maxDelta || Math.abs(deltaY) > maxDelta) {
        MOUSE.lastX = e.clientX;
        MOUSE.lastY = e.clientY;
        return; // 忽略异常大的移动
      }
      
      MOUSE.lastX = e.clientX;
      MOUSE.lastY = e.clientY;
      
      // 使用配置的灵敏度
      const sensitivity = MOUSE.sensitivity || 0.005;
      
      // 更新目标旋转角度
      MOUSE.targetRotationY -= deltaX * sensitivity; // Horizontal rotation
      
      // Vertical rotation - 第一视角和第三视角方向相反
      if (GAME_STATE.cameraMode === 'first-person') {
        MOUSE.targetRotationX -= deltaY * sensitivity; // 第一视角：鼠标上移，视角上看
      } else {
        MOUSE.targetRotationX += deltaY * sensitivity; // 第三视角：鼠标上移，视角上看
      }
      
      // Clamp vertical rotation target to prevent flipping
      MOUSE.targetRotationX = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, MOUSE.targetRotationX));
    }
  });
  
  // 添加触摸事件支持（手机端）
  // 【2026-11-24 双指冲突修复】转向手势统一交给 mobileControls.js 管理（按 identifier 归属相机手指）。
  // 这里原先也写 MOUSE.targetRotationY，造成两个后果：
  //   ① 单指滑屏时两条监听各写一次，实际灵敏度是 0.005 x 2 = 0.01；
  //   ② 门槛 e.touches.length === 1 让「摇杆按住 + 另一指滑屏」时整段转向被跳过，视角僵住。
  // 触屏点怪与鼠标走同一条 click 路径。滑动由 mobileControls 取消点击，
  // 手指刚落下时不能判定为出手，否则滑动视角、抚摸宠物也会响挥击。
  canvas.addEventListener('touchstart', () => UI.hideControlsHint(), { passive: true });

  // Keyboard state management
  document.addEventListener('keydown', (e) => {
    switch(e.key.toLowerCase()) {
      case 'w':
        KEYS.w = true;
        if (player && player.combatState !== 'idle') player.clearCombat();
        break;
      case 'a':
        KEYS.a = true;
        if (player && player.combatState !== 'idle') player.clearCombat();
        break;
      case 's':
        KEYS.s = true;
        if (player && player.combatState !== 'idle') player.clearCombat();
        break;
      case 'd':
        KEYS.d = true;
        if (player && player.combatState !== 'idle') player.clearCombat();
        break;
      case ' ': // space
        KEYS.space = true;
        break;
      case 'shift':
        KEYS.shift = true;
        break;
    }
  });

  document.addEventListener('keyup', (e) => {
    switch(e.key.toLowerCase()) {
      case 'w':
        KEYS.w = false;
        break;
      case 'a':
        KEYS.a = false;
        break;
      case 's':
        KEYS.s = false;
        break;
      case 'd':
        KEYS.d = false;
        break;
      case ' ': // space
        KEYS.space = false;
        break;
      case 'shift':
        KEYS.shift = false;
        break;
    }
  });

  document.addEventListener('keydown', (e) => {
    // V key to toggle voice
    if (e.key === 'v' || e.key === 'V') {
      if (voiceManager) {
        if (voiceManager.isListening) {
          voiceManager.stopListening();
          UI.addChatMessage(PlayerText.t("系统"), PlayerText.t("语音识别已暂停"));
        } else {
          voiceManager.startListening();
          UI.addChatMessage(PlayerText.t("系统"), PlayerText.t("语音识别已启用"));
        }
      }
    }

    // C key to toggle camera mode
    if (e.key === 'c' || e.key === 'C') {
      GAME_STATE.cameraMode = GAME_STATE.cameraMode === 'first-person' ? 'third-person' : 'first-person';
      const modeText = GAME_STATE.cameraMode === 'first-person' ? PlayerText.t("第一视角") : PlayerText.t("第三视角");
      UI.addChatMessage(PlayerText.t("系统"), `${PlayerText.t("已切换到")}${modeText}`);
    }

    // M key for minimap
    if (e.key === 'm' || e.key === 'M') {
      const minimap = document.getElementById('minimap');
      minimap.style.display = minimap.style.display === 'none' ? 'block' : 'none';
    }

    // P key to set respawn point
    if (e.key === 'p' || e.key === 'P') {
      // 安全修复 D2：游客只读，不发注定 401 的写请求（否则会被 api.js 弹出全屏登录框）
      if (GAME_STATE.isGuest) {
        UI.addChatMessage(PlayerText.t("系统"), PlayerText.t("游客模式下无法设置重生点，请先登录"));
      } else {
        API.setRespawnPoint(GAME_STATE.characterId, {
          x: player.position.x,
          y: player.position.y,
          z: player.position.z,
        });
        UI.addChatMessage(PlayerText.t("系统"), PlayerText.t("重生点已设置"));
      }
    }

    // I key to interact with nearby shops (changed from E since E is now rotation)
    if (e.key === 'i' || e.key === 'I') {
      interactWithNearby();
    }

    // F key - 开启/静音附近视频声音
    if (e.key === 'f' || e.key === 'F') {
      if (gameWorld && gameWorld._mediaMeshes && gameWorld._mediaMeshes.size > 0) {
        const playerPos = player ? player.position : null;
        if (!playerPos) return;
        let closestId = null, closestDist = Infinity;
        gameWorld._mediaMeshes.forEach(({ mesh, type }, id) => {
          if (type !== 'video') return;
          const d = playerPos.distanceTo(mesh.position);
          if (d < 40 && d < closestDist) { closestDist = d; closestId = id; }
        });
        if (closestId) {
          const ok = gameWorld.enableVideoSpatialAudio(closestId);
          if (ok) {
            const info = gameWorld._mediaMeshes.get(closestId);
            UI.addChatMessage(PlayerText.t("系统"), `🔊 ${PlayerText.t("视频声音已开启:")} ${info.obj.name || ''}`);
          }
        }
      }
    }

    // ESC key handler is in config.js (shows exit dialog)
    // ESC 同时取消怪物战斗锁定
    if ((e.key === 'Escape' || e.key === 'escape') && player && player.combatState !== 'idle') {
      player.clearCombat();
    }
  });
}

function interactWithNearby() {
  // Check for nearby shops
  API.getShops()
    .then((result) => {
      result.shops.forEach((shop) => {
        const distance = player.position.distanceTo(
          new THREE.Vector3(shop.position.x, shop.position.y, shop.position.z)
        );

        if (distance < 10) {
          // Show shop UI
          API.getShop(shop.id).then((shopData) => {
            UI.showShopUI(shopData.shop);
          });
        }
      });
    })
    .catch((error) => console.error('Failed to fetch shops:', error));
}

function setupVRSupport() {
  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((supported) => {
      if (supported) {
        console.log('VR is supported');
        // Add VR button to UI
        const vrButton = document.createElement('button');
        PlayerText.bind(vrButton, '进入 VR');
        vrButton.style.cssText = `
          position: fixed;
          bottom: 20px;
          right: 20px;
          padding: 10px 20px;
          background: #00ff00;
          color: #000;
          border: none;
          cursor: pointer;
          font-weight: bold;
        `;

        vrButton.addEventListener('click', () => {
          enterVRMode();
        });

        document.body.appendChild(vrButton);
      }
    });
  }
}

function enterVRMode() {
  GAME_STATE.isInVR = true;
  UI.addChatMessage(PlayerText.t("系统"), PlayerText.t("VR模式已启用"));
}

function showLoginScreen() {
  // Hide loading screen
  const loadingScreen = document.getElementById('loadingScreen');
  if (loadingScreen) {
    loadingScreen.style.display = 'none';
  }
  
  const loginScreen = document.createElement('div');
  loginScreen.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 2000;
  `;

  // Pre-compute translated strings for login screen
  var loginTitle = _t('login.title');
  var loginSubtitle = _t('login.subtitle');
  var loginNoHint = _t('login.noHint');
  var loginUsernamePh = _t('login.usernamePlaceholder');
  var loginPasswordPh = _t('login.passwordPlaceholder');
  var loginLoginBtn = _t('login.loginBtn');
  var loginRegisterBtn = _t('login.registerBtn');
  var loginForgotPwdBtn = _t('login.forgotPwdBtn');
  var loginGuestSkipBtn = _t('login.guestSkipBtn');
  var loginTipTitle = _t('login.tipTitle');
  var loginTipLine1 = _t('login.tipLine1');
  var loginTipLine2 = _t('login.tipLine2');

  loginScreen.innerHTML = `
    <div style="
      background: rgba(0, 0, 0, 0.8);
      border: 3px solid #00ff00;
      padding: 40px;
      border-radius: 10px;
      width: 350px;
      text-align: center;
      font-family: 'Courier New', monospace;
    ">
      <h1 style="color: #00ff00; margin-bottom: 10px; font-size: 32px;"><span data-i18n="login.title">${loginTitle}</span></h1>
      <p style="color: #88ff88; font-size: 12px; margin-bottom: 10px;"><span data-i18n="login.subtitle">${loginSubtitle}</span></p>
      <p style="color: #ff6666; font-size: 11px; margin-bottom: 20px;"><span data-i18n="login.noHint">${loginNoHint}</span></p>
      
      <input type="text" id="username" data-i18n-placeholder="login.usernamePlaceholder" placeholder="${loginUsernamePh}" autocomplete="username" style="
        width: 100%;
        padding: 12px;
        margin: 10px 0;
        background: rgba(0, 100, 0, 0.3);
        border: 2px solid #00ff00;
        border-radius: 5px;
        color: #00ff00;
        font-family: 'Courier New', monospace;
        font-size: 14px;
      ">
      
      <input type="password" id="password" data-i18n-placeholder="login.passwordPlaceholder" placeholder="${loginPasswordPh}" autocomplete="current-password" style="
        width: 100%;
        padding: 12px;
        margin: 10px 0;
        background: rgba(0, 100, 0, 0.3);
        border: 2px solid #00ff00;
        border-radius: 5px;
        color: #00ff00;
        font-family: 'Courier New', monospace;
        font-size: 14px;
      ">
      
      <button id="loginBtn" style="
        width: 100%;
        padding: 12px;
        margin: 15px 0 10px 0;
        background: #00ff00;
        color: #000;
        border: none;
        border-radius: 5px;
        cursor: pointer;
        font-weight: bold;
        font-size: 16px;
        font-family: 'Courier New', monospace;
      "><span data-i18n="login.loginBtn">${loginLoginBtn}</span></button>
      
      <button id="registerBtn" style="
        width: 100%;
        padding: 12px;
        margin: 5px 0;
        background: rgba(0, 100, 0, 0.5);
        color: #00ff00;
        border: 2px solid #00ff00;
        border-radius: 5px;
        cursor: pointer;
        font-family: 'Courier New', monospace;
        font-size: 14px;
      "><span data-i18n="login.registerBtn">${loginRegisterBtn}</span></button>
      
      <button id="forgotPwdBtn" style="
        width: 100%;
        padding: 8px;
        margin: 5px 0;
        background: transparent;
        color: #888;
        border: 1px solid #444;
        border-radius: 5px;
        cursor: pointer;
        font-family: 'Courier New', monospace;
        font-size: 12px;
      "><span data-i18n="login.forgotPwdBtn">${loginForgotPwdBtn}</span></button>
      
      <button id="guestSkipBtn" style="
        width: 100%;
        padding: 8px;
        margin: 5px 0;
        background: transparent;
        color: #888;
        border: 1px solid #444;
        border-radius: 5px;
        cursor: pointer;
        font-family: 'Courier New', monospace;
        font-size: 12px;
      "><span data-i18n="login.guestSkipBtn">${loginGuestSkipBtn}</span></button>
      
      <div style="margin-top: 20px; padding-top: 15px; border-top: 1px solid #00ff00;">
        <div style="color: #ffff00; font-size: 11px; margin-bottom: 5px;"><span data-i18n="login.tipTitle">${loginTipTitle}</span></div>
        <div style="color: #88ff88; font-size: 10px; line-height: 1.4;">
          <span data-i18n="login.tipLine1">${loginTipLine1}</span><br>
          <span data-i18n="login.tipLine2">${loginTipLine2}</span>
        </div>
      </div>

      <div id="loginStatusMsg" style="margin-top: 12px; color: #ff6644; font-size: 12px; min-height: 18px;"></div>
    </div>
  `;

  document.body.appendChild(loginScreen);

  const loginBtn = document.getElementById('loginBtn');
  const registerBtn = document.getElementById('registerBtn');
  const guestSkipBtn = document.getElementById('guestSkipBtn');
  const usernameInput = document.getElementById('username');
  const passwordInput = document.getElementById('password');
  const loginStatusMsg = document.getElementById('loginStatusMsg');
  let loginLockTimer = null;

  function resetLoginBtn() {
    if (loginLockTimer) { clearInterval(loginLockTimer); loginLockTimer = null; }
    loginBtn.disabled = false;
    loginBtn.textContent = _t('login.loginBtn');
    loginBtn.style.opacity = '1';
    if (loginStatusMsg) loginStatusMsg.textContent = '';
  }

  function startLoginLockCountdown(seconds, msg) {
    if (loginLockTimer) clearInterval(loginLockTimer);
    let remaining = Math.ceil(seconds);
    if (remaining <= 0) { resetLoginBtn(); return; }
    var minUnit = _t('time.minute');
    var secUnit = _t('time.second');
    var waitRetry = _t('login.waitRetry');

    function tick() {
      if (remaining <= 0) { resetLoginBtn(); return; }
      const mins = Math.floor(remaining / 60);
      const secs = remaining % 60;
      const timeStr = mins > 0 ? mins + minUnit + secs + secUnit : secs + secUnit;
      loginBtn.textContent = '⏳ ' + timeStr;
      loginBtn.disabled = true;
      loginBtn.style.opacity = '0.6';
      if (loginStatusMsg) loginStatusMsg.textContent = msg + '（' + timeStr + waitRetry + '）';
      remaining--;
    }
    tick();
    loginLockTimer = setInterval(tick, 1000);
  }

  // 清理定时器（弹窗关闭时）
  const observer = new MutationObserver(function() {
    if (!document.body.contains(loginScreen) && loginLockTimer) {
      clearInterval(loginLockTimer);
      loginLockTimer = null;
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true });

  // 跳过登录按钮（关闭弹窗回到游客模式）
  if (guestSkipBtn) {
    guestSkipBtn.addEventListener('click', () => {
      loginScreen.remove();
    });
  }

  // Enter key support
  [usernameInput, passwordInput].forEach(input => {
    input.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        loginBtn.click();
      }
    });
  });

  loginBtn.addEventListener('click', async () => {
    const username = usernameInput.value;
    const password = passwordInput.value;

    if (!username || !password) {
      UI.showNotification('⚠️ ' + _t('login.tipTitle'), _t('login.emptyCredentials'), 2000);
      return;
    }

    // Show loading state
    loginBtn.disabled = true;
    loginBtn.textContent = _t('login.logging');
    loginBtn.style.opacity = '0.6';

    try {
      const result = await API.login(username, password);
      rememberPetVisit(null);
      localStorage.setItem('token', result.token);
      localStorage.setItem('userId', result.userId);
      localStorage.setItem('characterId', result.characterId);
      GAME_STATE.isLoggedIn = true;

      // 游客模式登录成功后刷新页面，走完整初始化流程
      if (GAME_STATE.isGuest) {
        window.location.reload();
        return;
      }

      loginScreen.remove();
      window.i18n?.syncAccount?.();
      initializeGame();
    } catch (error) {
      console.error('Login error:', error);

      // 账号锁定 (423)
      if (error.status === 423) {
        UI.showNotification('🔒 ' + _t('login.accountLocked'), PlayerText.message(error.message, error.code), 5000);
        if (error.retryAfter) {
          startLoginLockCountdown(error.retryAfter, _t('login.accountLocked'));
        } else {
          resetLoginBtn();
        }
        return;
      }

      // 频率限制 (429)
      if (error.status === 429) {
        UI.showNotification('⏳ ' + _t('login.requestFrequent'), PlayerText.message(error.message, error.code), 5000);
        if (error.retryAfter) {
          startLoginLockCountdown(error.retryAfter, _t('login.pleaseWait'));
        } else {
          resetLoginBtn();
        }
        return;
      }

      resetLoginBtn();

      // 常规错误
      if (error.status === 401 || error.message.includes('401')) {
        UI.showNotification('❌ ' + _t('login.loginError'), _t('login.invalidCredentials'), 3000);
      } else if (error.message.includes('Network') || error.message.includes('Failed to fetch')) {
        UI.showNotification('❌ ' + _t('login.networkError'), _t('login.networkError'), 4000);
      } else {
        UI.showNotification('❌ ' + _t('login.loginError'), PlayerText.message(error.message, error.code), 3000);
      }
    }
  });

  registerBtn.addEventListener('click', () => {
    showRegisterDialog(loginScreen);
  });

  const forgotPwdBtn = document.getElementById('forgotPwdBtn');
  if (forgotPwdBtn) {
    forgotPwdBtn.addEventListener('click', () => {
      showForgotPasswordDialog(loginScreen);
    });
  }
}

/**
 * 显示注册失败/规则提示弹窗
 * @param {Object} error - 后端返回的错误对象
 */
function showRegisterRejectDialog(error) {
  // 如果已经存在则先移除
  const existing = document.getElementById('register-reject-dialog');
  if (existing) existing.remove();

  const dialog = document.createElement('div');
  dialog.id = 'register-reject-dialog';
  dialog.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.88);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 3200;
    font-family: 'Courier New', monospace;
  `;

  var rejectTitle = _t('registerReject.titleFailed');
  var message = error.detail || error.message || _t('registerReject.titleFailed');
  var tips = [];

  if (error.code === 'SUSPICIOUS_USERNAME') {
    rejectTitle = _t('registerReject.titleSuspicious');
    tips = [
      _t('registerRules.rule1'),
      _t('registerRules.rule2') + ' (' + _t('registerRules.rule6') + ')',
      _t('registerRules.rule3') + ' (test123, admin001, bot999)',
      _t('registerRules.rule4'),
      _t('registerRules.rule6') + ' (miduo2026)'
    ];
  } else if (error.status === 429) {
    rejectTitle = _t('registerReject.titleTooFrequent');
    if (error.code === 'EMAIL_RECENTLY_USED') {
      tips = [_t('registerRules.rate1')];
    } else if (error.code === 'REGISTER_RATE_LIMITED_HOUR') {
      tips = [_t('registerRules.rate3'), _t('registerRules.confirmBtn')];
    } else {
      tips = [
        _t('registerRules.rate2'),
        _t('registerRules.rate3'),
        _t('registerReject.retryLater')
      ];
    }
  } else if (error.status === 409) {
    rejectTitle = _t('registerReject.titleAccountExists');
    message = _t('registerReject.accountExistsMsg');
    tips = [_t('registerReject.accountExistsTip1'), _t('registerReject.accountExistsTip2')];
  } else {
    tips = [_t('registerReject.checkNetwork'), _t('registerReject.retryLater')];
  }

  var okBtnText = _t('registerReject.okBtn');

  dialog.innerHTML = `
    <div style="
      background: rgba(0, 20, 0, 0.95);
      border: 2px solid #00ff00;
      border-radius: 12px;
      padding: 28px 32px;
      max-width: 420px;
      width: 90%;
      color: #00ff00;
      box-shadow: 0 0 30px rgba(0, 255, 0, 0.3);
    ">
      <h3 style="margin: 0 0 14px 0; font-size: 18px; color: #00ff00;">${rejectTitle}</h3>
      <p style="margin: 0 0 16px 0; color: #ff6666; font-size: 14px; line-height: 1.5;">${message}</p>
      ${tips.length > 0 ? `
        <div style="margin-bottom: 18px;">
          <div style="font-size: 12px; color: #88ff88; margin-bottom: 8px;">${_t('login.tipTitle')}：</div>
          <ul style="margin: 0; padding-left: 18px; font-size: 13px; color: #aaffaa; line-height: 1.7;">
            ${tips.map(t => `<li>${t}</li>`).join('')}
          </ul>
        </div>
      ` : ''}
      <button id="registerRejectOkBtn" style="
        width: 100%;
        padding: 12px;
        background: #00ff00;
        color: #000;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        font-weight: bold;
        font-size: 15px;
        font-family: 'Courier New', monospace;
      ">${okBtnText}</button>
    </div>
  `;

  document.body.appendChild(dialog);
  dialog.querySelector('#registerRejectOkBtn').addEventListener('click', () => {
    dialog.remove();
  });
}

function showRegisterRulesDialog(onConfirm) {
  const existing = document.getElementById('register-rules-dialog');
  if (existing) existing.remove();

  const dialog = document.createElement('div');
  dialog.id = 'register-rules-dialog';
  dialog.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.92);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 3300;
    font-family: 'Courier New', monospace;
  `;

  dialog.innerHTML = `
    <div style="
      background: rgba(0, 20, 0, 0.95);
      border: 2px solid #00ff00;
      border-radius: 12px;
      padding: 24px 28px;
      max-width: 480px;
      width: 90%;
      color: #00ff00;
      box-shadow: 0 0 30px rgba(0, 255, 0, 0.3);
    ">
      <h3 style="margin: 0 0 14px 0; font-size: 20px; color: #00ff00; text-align: center;">
        ${_t('registerRules.title')}
      </h3>
      <p style="margin: 0 0 16px 0; color: #88ff88; font-size: 13px; line-height: 1.5;">
        ${_t('registerRules.intro')}
      </p>

      <div style="margin-bottom: 14px;">
        <div style="font-size: 13px; color: #aaffaa; margin-bottom: 8px; font-weight: bold;">
          ${_t('registerRules.usernameRulesTitle')}
        </div>
        <ul style="margin: 0; padding-left: 18px; font-size: 13px; color: #aaffaa; line-height: 1.8;">
          <li>${_t('registerRules.rule1')}</li>
          <li>${_t('registerRules.rule2')} (<span style="color:#ff6666;">2222</span>, <span style="color:#ff6666;">aaaa</span>)</li>
          <li>${_t('registerRules.rule3')} (<span style="color:#ff6666;">test123</span>, <span style="color:#ff6666;">admin001</span>, <span style="color:#ff6666;">bot999</span>)</li>
          <li>${_t('registerRules.rule4')}</li>
          <li>${_t('registerRules.rule5')} (<span style="color:#ff6666;">asdk1234</span>)</li>
          <li>${_t('registerRules.rule6')} (<span style="color:#88ff88;">miduo2026</span>)</li>
        </ul>
      </div>

      <div style="margin-bottom: 20px;">
        <div style="font-size: 13px; color: #aaffaa; margin-bottom: 8px; font-weight: bold;">
          ${_t('registerRules.rateLimitTitle')}
        </div>
        <ul style="margin: 0; padding-left: 18px; font-size: 13px; color: #aaffaa; line-height: 1.8;">
          <li>${_t('registerRules.rate1')}</li>
          <li>${_t('registerRules.rate2')}</li>
          <li>${_t('registerRules.rate3')}</li>
        </ul>
      </div>

      <button id="registerRulesConfirmBtn" style="
        width: 100%;
        padding: 12px;
        background: #00ff00;
        color: #000;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        font-weight: bold;
        font-size: 15px;
        font-family: 'Courier New', monospace;
      ">${_t('registerRules.confirmBtn')}</button>
    </div>
  `;

  document.body.appendChild(dialog);
  dialog.querySelector('#registerRulesConfirmBtn').addEventListener('click', () => {
    dialog.remove();
    if (typeof onConfirm === 'function') onConfirm();
  });
}

function showRegisterDialog(loginScreen) {
  showRegisterRulesDialog(() => {
  // Create register dialog
  const registerDialog = document.createElement('div');
  registerDialog.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.9);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 2100;
  `;

  // Pre-compute translated strings for register dialog
  var regTitle = _t('register.title');
  var regSubtitle = _t('register.subtitle');
  var regUsernameLabel = _t('register.usernameLabel');
  var regUsernamePh = _t('register.usernamePlaceholder');
  var regUsernameHint = _t('register.usernameHint');
  var regEmailLabel = _t('register.emailLabel');
  var regEmailPh = _t('register.emailPlaceholder');
  var regEmailHint = _t('register.emailHint');
  var regPasswordLabel = _t('register.passwordLabel');
  var regPasswordPh = _t('register.passwordPlaceholder');
  var regPasswordHint = _t('register.passwordHint');
  var regConfirmPwdLabel = _t('register.confirmPasswordLabel');
  var regConfirmPwdPh = _t('register.confirmPasswordPlaceholder');
  var regSecQuestionLabel = _t('register.securityQuestionLabel');
  var regSecQuestionDefault = _t('register.securityQuestionDefault');
  var regSecAnswerLabel = _t('register.securityAnswerLabel');
  var regSecAnswerPh = _t('register.securityAnswerPlaceholder');
  var regSecAnswerHint = _t('register.securityAnswerHint');
  var regConfirmBtn = _t('register.confirmBtn');
  var regCancelBtn = _t('register.cancelBtn');

  registerDialog.innerHTML = `
    <div style="
      background: rgba(0, 0, 0, 0.95);
      border: 3px solid #00ff00;
      padding: 40px;
      border-radius: 15px;
      width: 400px;
      text-align: center;
      font-family: 'Courier New', monospace;
      box-shadow: 0 0 30px rgba(0, 255, 0, 0.5);
    ">
      <h2 style="color: #00ff00; margin-bottom: 10px; font-size: 28px;"><span data-i18n="register.title">${regTitle}</span></h2>
      <p style="color: #88ff88; font-size: 12px; margin-bottom: 25px;"><span data-i18n="register.subtitle">${regSubtitle}</span></p>
      
      <div style="text-align: left; margin-bottom: 15px;">
        <label style="color: #00ff00; font-size: 13px; display: block; margin-bottom: 5px;">
          <span data-i18n="register.usernameLabel">${regUsernameLabel}</span>
        </label>
        <input type="text" id="reg-username" data-i18n-placeholder="register.usernamePlaceholder" placeholder="${regUsernamePh}" maxlength="20" style="
          width: 100%;
          padding: 12px;
          background: rgba(0, 100, 0, 0.2);
          border: 2px solid #00ff00;
          border-radius: 5px;
          color: #00ff00;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        ">
        <div style="color: #88ff88; font-size: 11px; margin-top: 3px;">
          <span data-i18n="register.usernameHint">${regUsernameHint}</span>
        </div>
      </div>
      
      <div style="text-align: left; margin-bottom: 15px;">
        <label style="color: #00ff00; font-size: 13px; display: block; margin-bottom: 5px;">
          <span data-i18n="register.emailLabel">${regEmailLabel}</span>
        </label>
        <input type="email" id="reg-email" data-i18n-placeholder="register.emailPlaceholder" placeholder="${regEmailPh}" style="
          width: 100%;
          padding: 12px;
          background: rgba(0, 100, 0, 0.2);
          border: 2px solid #00ff00;
          border-radius: 5px;
          color: #00ff00;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        ">
        <div style="color: #88ff88; font-size: 11px; margin-top: 3px;">
          <span data-i18n="register.emailHint">${regEmailHint}</span>
        </div>
      </div>
      
      <div style="text-align: left; margin-bottom: 15px;">
        <label style="color: #00ff00; font-size: 13px; display: block; margin-bottom: 5px;">
          <span data-i18n="register.passwordLabel">${regPasswordLabel}</span>
        </label>
        <input type="password" id="reg-password" data-i18n-placeholder="register.passwordPlaceholder" placeholder="${regPasswordPh}" style="
          width: 100%;
          padding: 12px;
          background: rgba(0, 100, 0, 0.2);
          border: 2px solid #00ff00;
          border-radius: 5px;
          color: #00ff00;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        ">
        <div style="color: #88ff88; font-size: 11px; margin-top: 3px;">
          <span data-i18n="register.passwordHint">${regPasswordHint}</span>
        </div>
      </div>
      
      <div style="text-align: left; margin-bottom: 25px;">
        <label style="color: #00ff00; font-size: 13px; display: block; margin-bottom: 5px;">
          <span data-i18n="register.confirmPasswordLabel">${regConfirmPwdLabel}</span>
        </label>
        <input type="password" id="reg-password-confirm" data-i18n-placeholder="register.confirmPasswordPlaceholder" placeholder="${regConfirmPwdPh}" style="
          width: 100%;
          padding: 12px;
          background: rgba(0, 100, 0, 0.2);
          border: 2px solid #00ff00;
          border-radius: 5px;
          color: #00ff00;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        ">
      </div>
      
      <div style="text-align: left; margin-bottom: 15px;">
        <label style="color: #00ff00; font-size: 13px; display: block; margin-bottom: 5px;">
          <span data-i18n="register.securityQuestionLabel">${regSecQuestionLabel}</span>
        </label>
        <select id="reg-security-question" style="
          width: 100%;
          padding: 12px;
          background: rgba(0, 100, 0, 0.2);
          border: 2px solid #00ff00;
          border-radius: 5px;
          color: #00ff00;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        ">
          <option value="" data-i18n="register.securityQuestionDefault">${regSecQuestionDefault}</option>
        </select>
      </div>
      
      <div style="text-align: left; margin-bottom: 25px;">
        <label style="color: #00ff00; font-size: 13px; display: block; margin-bottom: 5px;">
          <span data-i18n="register.securityAnswerLabel">${regSecAnswerLabel}</span>
        </label>
        <input type="text" id="reg-security-answer" data-i18n-placeholder="register.securityAnswerPlaceholder" placeholder="${regSecAnswerPh}" style="
          width: 100%;
          padding: 12px;
          background: rgba(0, 100, 0, 0.2);
          border: 2px solid #00ff00;
          border-radius: 5px;
          color: #00ff00;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        ">
        <div style="color: #88ff88; font-size: 11px; margin-top: 3px;">
          <span data-i18n="register.securityAnswerHint">${regSecAnswerHint}</span>
        </div>
      </div>
      
      <div id="register-error" style="
        color: #ff0000;
        font-size: 12px;
        margin-bottom: 15px;
        min-height: 20px;
      "></div>
      
      <button id="confirmRegisterBtn" style="
        width: 100%;
        padding: 12px;
        margin: 5px 0;
        background: #00ff00;
        color: #000;
        border: none;
        border-radius: 5px;
        cursor: pointer;
        font-weight: bold;
        font-size: 16px;
        font-family: 'Courier New', monospace;
      "><span data-i18n="register.confirmBtn">${regConfirmBtn}</span></button>
      
      <button id="cancelRegisterBtn" style="
        width: 100%;
        padding: 12px;
        margin: 5px 0;
        background: transparent;
        color: #00ff00;
        border: 2px solid #00ff00;
        border-radius: 5px;
        cursor: pointer;
        font-family: 'Courier New', monospace;
        font-size: 14px;
      "><span data-i18n="register.cancelBtn">${regCancelBtn}</span></button>
    </div>
  `;

  document.body.appendChild(registerDialog);

  // Get form elements
  const regUsername = document.getElementById('reg-username');
  const regEmail = document.getElementById('reg-email');
  const regPassword = document.getElementById('reg-password');
  const regPasswordConfirm = document.getElementById('reg-password-confirm');
  const regSecurityQuestion = document.getElementById('reg-security-question');
  const regSecurityAnswer = document.getElementById('reg-security-answer');
  const errorDiv = document.getElementById('register-error');
  const confirmBtn = document.getElementById('confirmRegisterBtn');
  const cancelBtn = document.getElementById('cancelRegisterBtn');

  // 加载安全问题选项列表
  (async function loadSecurityQuestions() {
    try {
      const result = await API.getSecurityQuestions();
      const questions = result.questions || [];
      if (questions.length > 0 && regSecurityQuestion) {
        questions.forEach(q => {
          const opt = document.createElement('option');
          opt.value = q.id;
          PlayerText.bind(opt, q.question_text);
          regSecurityQuestion.appendChild(opt);
        });
      }
    } catch (e) {
      console.warn('加载安全问题列表失败，使用默认选项:', e);
    }
  })();

  let registerCountdownTimer = null;

  // 清理倒计时（弹窗关闭时）
  function clearRegisterCountdown() {
    if (registerCountdownTimer) {
      clearInterval(registerCountdownTimer);
      registerCountdownTimer = null;
    }
  }

  function resetRegisterBtn() {
    clearRegisterCountdown();
    confirmBtn.disabled = false;
    confirmBtn.textContent = _t('register.confirmBtn');
    confirmBtn.style.opacity = '1';
  }

  function startRegisterCountdown(seconds, errorMsg) {
    clearRegisterCountdown();
    let remaining = Math.ceil(seconds);
    if (remaining <= 0) { resetRegisterBtn(); return; }
    var minUnit = _t('time.minute');
    var secUnit = _t('time.second');
    var waitRetry = _t('login.waitRetry');

    function tick() {
      if (remaining <= 0) { resetRegisterBtn(); return; }
      const mins = Math.floor(remaining / 60);
      const secs = remaining % 60;
      const timeStr = mins > 0 ? mins + minUnit + secs + secUnit : secs + secUnit;
      confirmBtn.textContent = '⏳ ' + timeStr;
      confirmBtn.disabled = true;
      confirmBtn.style.opacity = '0.6';
      if (errorDiv) {
        errorDiv.style.color = '#ffaa00';
        errorDiv.textContent = errorMsg + '（' + timeStr + waitRetry + '）';
      }
      remaining--;
    }
    tick();
    registerCountdownTimer = setInterval(tick, 1000);
  }

  // Cancel button
  cancelBtn.addEventListener('click', () => {
    clearRegisterCountdown();
    registerDialog.remove();
  });

  // Confirm register button
  confirmBtn.addEventListener('click', async () => {
    const username = regUsername.value.trim();
    const email = regEmail.value.trim();
    const password = regPassword.value;
    const passwordConfirm = regPasswordConfirm.value;

    // Validation
    errorDiv.style.color = '#ff0000';
    errorDiv.textContent = '';

    if (!username || !email || !password || !passwordConfirm) {
      errorDiv.textContent = _t('register.errorAllFields');
      return;
    }

    if (username.length < 3 || username.length > 20) {
      errorDiv.textContent = _t('register.errorUsernameLength');
      return;
    }

    if (password.length < 6) {
      errorDiv.textContent = _t('register.errorPasswordLength');
      return;
    }

    if (password !== passwordConfirm) {
      errorDiv.textContent = _t('register.errorPasswordMismatch');
      return;
    }

    const securityQuestionId = regSecurityQuestion ? regSecurityQuestion.value : '';
    const securityAnswer = regSecurityAnswer ? regSecurityAnswer.value.trim() : '';

    if (!securityQuestionId) {
      errorDiv.textContent = _t('register.errorNeedSecurityQuestion');
      return;
    }

    if (!securityAnswer) {
      errorDiv.textContent = _t('register.errorNeedSecurityAnswer');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      errorDiv.textContent = _t('register.errorInvalidEmail');
      return;
    }

    // Disable button during registration
    clearRegisterCountdown();
    confirmBtn.disabled = true;
    confirmBtn.textContent = _t('register.registering');
    confirmBtn.style.opacity = '0.6';

    try {
      const result = await API.register(username, email, password, securityQuestionId, securityAnswer);
      rememberPetVisit(null);
      localStorage.setItem('token', result.token);
      localStorage.setItem('userId', result.userId);
      localStorage.setItem('characterId', result.characterId);
      GAME_STATE.isLoggedIn = true;

      // Show success message
      errorDiv.style.color = '#00ff00';
      errorDiv.textContent = _t('register.success');

      // 游客模式注册成功后刷新页面（如果loginScreen已被移除则直接刷新）
      if (GAME_STATE.isGuest) {
        setTimeout(() => { window.location.reload(); }, 1500);
        return;
      }

      setTimeout(() => {
        registerDialog.remove();
        loginScreen.remove();
        window.i18n?.syncAccount?.();
        initializeGame();
      }, 1500);
    } catch (error) {
      errorDiv.style.color = '#ff0000';

      // 频率限制 (429)
      if (error.status === 429) {
        if (error.code === 'EMAIL_RECENTLY_USED') {
          errorDiv.textContent = '⚠️ ' + (PlayerText.message(error.message, error.code) || _t('login.pleaseWait'));
          showRegisterRejectDialog(error);
          if (error.retryAfter) {
            startRegisterCountdown(error.retryAfter, _t('login.pleaseWait'));
          } else {
            resetRegisterBtn();
          }
          return;
        }
        if (error.code === 'REGISTER_RATE_LIMITED_HOUR') {
          errorDiv.textContent = '⚠️ ' + (PlayerText.message(error.message, error.code) || _t('login.pleaseWait'));
          showRegisterRejectDialog(error);
          if (error.retryAfter) {
            startRegisterCountdown(error.retryAfter, _t('login.pleaseWait'));
          } else {
            resetRegisterBtn();
          }
          return;
        }
        // 通用频率限制
        errorDiv.textContent = '⚠️ ' + PlayerText.message(error.message, error.code);
        showRegisterRejectDialog(error);
        if (error.retryAfter) {
          startRegisterCountdown(error.retryAfter, _t('login.pleaseWait'));
        } else {
          resetRegisterBtn();
        }
        return;
      }

      // 可疑用户名 (400)
      if (error.code === 'SUSPICIOUS_USERNAME') {
        errorDiv.textContent = '⚠️ ' + (PlayerText.message(error.message, error.code) || _t('register.errorUsernameLength'));
        showRegisterRejectDialog(error);
        resetRegisterBtn();
        return;
      }

      // 账号已存在 (409)
      if (error.status === 409) {
        errorDiv.textContent = _t('registerReject.accountExistsMsg');
        showRegisterRejectDialog(error);
        resetRegisterBtn();
        return;
      }

      // 常规错误
      errorDiv.textContent = '❌ ' + (PlayerText.message(error.message, error.code) || _t('registerReject.titleFailed'));
      resetRegisterBtn();
    }
  });

  // Enter key support
  [regUsername, regEmail, regPassword, regPasswordConfirm].forEach(input => {
    input.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        confirmBtn.click();
      }
    });
  });
  });
}

// Main game loop - 玩家更新逻辑已移至 world.js animate() 中统一执行
// 鼠标旋转 + player.update + skillsManager.update + buildingManager.update
// 现在全部在 animate() 中与 renderer.render() 同一帧执行，消除双 rAF 竞争
const targetFPS = 60;
const targetFrameTime = 1000 / targetFPS;
let frameAccumulator = 0;

function gameLoop() {
  // 主循环已合并至 world.js animate()，本函数保留为空兼容旧调用
}

function updateDebugPanel() {
  if (!player) return;
  if (typeof window.updateCoordDisplay === 'function') {
    window.updateCoordDisplay(player.position);
    return;
  }
  const posEl = document.getElementById('debug-pos');
  if (posEl) {
    posEl.textContent = `X:${player.position.x.toFixed(1)} Y:${player.position.y.toFixed(1)} Z:${player.position.z.toFixed(1)}`;
  }
}

// Game loop will be started in initializeGame() after all components are ready

// ============================================
// 用户快捷按钮功能 - 个人资料 & 我的物品
// ============================================

/**
 * 初始化用户快捷按钮
 * 在右上角显示个人资料和物品栏入口
 */
function initializeUserQuickActions() {
  console.log('[UserActions] 初始化用户快捷按钮...');

  // 个人资料按钮
  const profileBtn = document.getElementById('btn-profile');
  if (profileBtn) {
    profileBtn.addEventListener('click', () => {
      console.log('[UserActions] 打开个人资料面板');
      openProfilePage();
    });
  }

  // 我的物品按钮
  const inventoryBtn = document.getElementById('btn-inventory');
  if (inventoryBtn) {
    inventoryBtn.addEventListener('click', () => {
      console.log('[UserActions] 打开物品栏面板');
      openInventoryPage();
    });
  }

  console.log('[UserActions] 用户快捷按钮初始化完成');
}

/**
 * 打开个人资料面板
 * 功能：显示并加载用户个人资料信息
 */
function openProfilePage() {
  if (GAME_STATE.isGuest) {
    UI.showNotification('🔒 ' + PlayerText.t("提示"), PlayerText.t("请先注册/登录以使用个人资料功能"), 3000);
    showLoginScreen();
    return;
  }
  const profilePage = document.getElementById('profile-page');
  if (!profilePage) {
    console.error('[Profile] 个人资料面板不存在');
    return;
  }

  // 显示面板
  profilePage.style.display = 'flex';

  // 每次打开都回到第一页（角色模板），避免停留在上次看过的页
  const _navFirst = document.querySelector('#profile-nav button[data-page="0"]');
  if (_navFirst) _navFirst.click();

  // 加载用户数据
  loadProfileData();

  // 暂停世界控制（可选）
  if (typeof MOUSE !== 'undefined') {
    MOUSE.isDragging = false;
  }

  console.log('[Profile] 个人资料面板已打开');
}

/**
 * 关闭个人资料面板
 */
function closeProfilePage() {
  const profilePage = document.getElementById('profile-page');
  if (profilePage) {
    profilePage.style.display = 'none';
    console.log('[Profile] 个人资料面板已关闭');
  }
}

/**
 * 加载个人资料数据
 * 从API获取用户信息和角色模板
 */
async function loadProfileData() {
  try {
    // 获取当前用户信息
    const userId = localStorage.getItem('userId');
    const characterId = localStorage.getItem('characterId');

    if (!userId || !characterId) {
      console.warn('[Profile] 用户未登录');
      return;
    }

    // 加载角色数据
    const characterData = await API.getCharacter(characterId);
    if (characterData && characterData.character) {
      const char = characterData.character;

      // 填充表单
      document.getElementById('profile-nickname').value = char.name || '';
      document.getElementById('profile-realname').value = char.realname || '';
      document.getElementById('profile-email').value = char.user_email || '';
      document.getElementById('profile-bio').value = char.bio || '';
      document.getElementById('profile-userid').textContent = userId.substring(0, 8) + '...';
      document.getElementById('profile-level').textContent = char.level || 1;
      document.getElementById('profile-joindate').textContent = new Date(char.created_at).toLocaleDateString(PlayerText.locale());

      // 左栏显示角色名：填完即摘掉 data-i18n，否则切语言时会被占位文案覆盖
      const pfNameEl = document.getElementById('pf-name-text');
      if (pfNameEl) {
        pfNameEl.textContent = char.name || '-';
        pfNameEl.removeAttribute('data-i18n');
      }
    }

    // 加载角色模板列表
    loadCharacterTemplates();

    console.log('[Profile] 个人资料数据加载完成');
  } catch (error) {
    console.error('[Profile] 加载个人资料失败:', error);
    UI.showNotification(PlayerText.t("错误"), PlayerText.t("加载个人资料失败"), 3000);
  }
}

/**
 * 加载角色模板列表
 */
async function loadCharacterTemplates() {
  try {
    const templateGrid = document.getElementById('template-grid');
    const loadingEl = document.getElementById('template-loading');

    if (loadingEl) loadingEl.style.display = 'block';

    const response = await fetch('/api/public/character-templates');
    const data = await response.json();

    if (loadingEl) loadingEl.style.display = 'none';

    if (data.templates && templateGrid) {
      templateGrid.innerHTML = '';

      data.templates.forEach(template => {
        const templateEl = document.createElement('div');
        templateEl.className = 'template-option';
        // 样式全部交给 CSS（.pf-tpl-grid .template-option），此处不再写内联样式
        const _curTplId = localStorage.getItem('selectedTemplateId');
        if (_curTplId && String(_curTplId) === String(template.id)) {
          templateEl.classList.add('on');
        }
        templateEl.innerHTML = `
          <div class="pf-tpl-thumb">${template.icon || '🎭'}</div>
          <div class="pf-tpl-name">${PlayerText.contentHtml('character', template.name)}</div>
        `;

        templateEl.addEventListener('click', (e) => {
          e.stopPropagation(); // 阻止事件冒泡，避免触发手风琴折叠
          // 弹出确认框，提醒用户需要刷新网页才能完全生效
          const shouldReload = confirm(PlayerText.t("切换角色模板需要刷新网页才能完全生效（避免显示T-pose问题）。\n\n点击\"确定\"立即刷新网页，切换将生效。\n点击\"取消\"仅选择模板，稍后可手动刷新。"));

          // 切换选中态（视觉样式由 CSS 的 .on 承担）
          document.querySelectorAll('.template-option').forEach(el => el.classList.remove('on'));
          templateEl.classList.add('on');

          // 若切换了模板，清除旧模板的动画 URL 缓存，避免污染新模板
          const _ANIM_KEYS_PROFILE = ['idle','walk','run','jump','attack1','attack2','attack3','hit','death',
            'turn_left','turn_right','attack_stab','attack_slash','attack_swing','attack_uppercut','draw_sword','sheath'];
          const oldTemplateId = localStorage.getItem('selectedTemplateId');
          if (oldTemplateId && String(oldTemplateId) !== String(template.id)) {
            _ANIM_KEYS_PROFILE.forEach(k => localStorage.removeItem('selectedTemplateAnim_' + k));
            localStorage.removeItem('selectedTemplateSkillAnims');
            if (window.SelfContainedChar) window.SelfContainedChar.clear();
            console.log('[Profile] 模板已切换，已清除旧动画缓存与自包含标记');
          }

          // 写入基础字段（过滤 null/undefined，避免存入字符串 "null"）
          localStorage.setItem('selectedTemplateId', template.id);
          // 【2026-11-30 引用式改造】玩家在本世界手动选了模板 → 角色已归本世界所有，
          // 必须清掉上一跳留下的「模板原始世界 + 模板ID」，否则下次传送还会去原始世界
          // 拉一个玩家已经不再使用的角色。（federationUI.js buildTemplateRef 也有本地优先
          // 的判断，这里是双保险，并顺手把 localStorage 里的过期标识清干净。）
          if (window.FederationPayload && window.FederationPayload.clearFedSource) {
            window.FederationPayload.clearFedSource();
          }
          const validGlbUrl = (template.glb_url && template.glb_url !== 'null') ? template.glb_url : '';
          localStorage.setItem('selectedTemplateGlbUrl', validGlbUrl);
          localStorage.setItem('selectedTemplateName', template.name || '');
          localStorage.setItem('selectedTemplateHeight', template.target_height || template.height || 1.8);

          // 写入所有动画 URL（直接从 API 数据读取，零网络开销）
          _ANIM_KEYS_PROFILE.forEach(k => {
            const url = template[`anim_${k}_url`] || '';
            localStorage.setItem('selectedTemplateAnim_' + k, url);
          });
          // 兼容旧接口
          localStorage.setItem('selectedTemplateWalkUrl', template.anim_walk_url || '');
          localStorage.setItem('selectedTemplateRunUrl',  template.anim_run_url  || '');

          // 写入骨骼映射、校准参数、武器插槽（JSON 配置）
          localStorage.setItem('selectedTemplateBoneMap',      JSON.stringify(template.bone_mapping_config  || {}));
          localStorage.setItem('selectedTemplateWeaponSocket', JSON.stringify(template.weapon_socket_config || {}));
          localStorage.setItem('selectedTemplateCalibration',  JSON.stringify(template.calibration_config   || {}));
          localStorage.setItem('selectedTemplateFitConfig',    JSON.stringify(template.fit_config           || {}));
          const selectedWeapon = template.weapon_id ? template.weapon_config : null;
          if (selectedWeapon) localStorage.setItem('selectedTemplateWeaponConfig', JSON.stringify(selectedWeapon));
          else localStorage.removeItem('selectedTemplateWeaponConfig');
          // 允许稍后再刷新时，当前角色也应换装，未绑定武器的模板会卸下旧剑。
          if (gameWorld && GAME_STATE.characterId) {
            gameWorld.updatePlayerWeaponConfig(GAME_STATE.characterId, selectedWeapon);
          }

          // 显示选中信息
          const infoEl = document.getElementById('template-selected-info');
          if (infoEl) {
            infoEl.textContent = `${PlayerText.t("已选择:")} ${PlayerText.content('character', template.name)}`;
          }

          console.log('[Profile] 选择角色模板:', template.name,
            '| GLB:', validGlbUrl || '(无)',
            '| 动画:', _ANIM_KEYS_PROFILE.filter(k => template[`anim_${k}_url`]).join('/') || '(无)');
          console.log('[Profile] weapon_id:', template.weapon_id, '| weapon_config:', JSON.stringify(template.weapon_config));

          // 立即在世界中应用模板（不需要点保存按钮）
          if (validGlbUrl && gameWorld && GAME_STATE.characterId) {
            const playerData = gameWorld.players.get(GAME_STATE.characterId);
            if (playerData) {
              console.log('[Profile] 立即应用模板到世界:', validGlbUrl);
              // 清除加载锁定标记，确保强制重新加载（即使 URL 相同）
              delete playerData.group.userData._loadingGlbUrl;
              gameWorld._loadPlayerGlb(GAME_STATE.characterId, playerData.group, playerData.nameSprite, validGlbUrl);
              if (player) player.glbUrl = validGlbUrl;
              // 立即广播模型更新给其他在线玩家
              WSClient.send({
                type: 'MODEL_UPDATE',
                payload: {
                  characterId: GAME_STATE.characterId,
                  glbUrl: validGlbUrl,
                  isSelfContainedBundle: window.SelfContainedChar ? window.SelfContainedChar.isActive() : false,
                },
              });
              console.log('📡 [Profile] 模板选择时广播 MODEL_UPDATE:', validGlbUrl);
              // 延迟加载动画，加载完成后广播动画数据
              setTimeout(() => {
                const broadcastAnimUrls = {};
                _ANIM_KEYS_PROFILE.forEach(k => {
                  const animUrl = template[`anim_${k}_url`];
                  if (animUrl && animUrl !== 'null' && animUrl.trim() !== '') {
                    gameWorld._loadPlayerAnimGlb(GAME_STATE.characterId, k, animUrl);
                    broadcastAnimUrls[k] = animUrl;
                  }
                });
                // 补发包含动画的 MODEL_UPDATE
                if (Object.keys(broadcastAnimUrls).length > 0) {
                  WSClient.send({
                    type: 'MODEL_UPDATE',
                    payload: {
                      characterId: GAME_STATE.characterId,
                      glbUrl: validGlbUrl,
                      animUrls: broadcastAnimUrls,
                      isSelfContainedBundle: window.SelfContainedChar ? window.SelfContainedChar.isActive() : false,
                    },
                  });
                  console.log('📡 [Profile] 动画加载完成，广播 MODEL_UPDATE（含动画）:', Object.keys(broadcastAnimUrls).join('/'));
                }
              }, 800);
            }
          }

          // 根据用户选择决定是否刷新页面
          if (shouldReload) {
            location.reload();
          }
        });

        templateGrid.appendChild(templateEl);
      });

      // 模板数量（数字与单位分离：数字由这里写，单位交给 i18n 翻译）
      const totalEl = document.getElementById('pf-tpl-total');
      if (totalEl) totalEl.textContent = String(data.templates.length);
    }
  } catch (error) {
    console.error('[Profile] 加载角色模板失败:', error);
  }
}

/**
 * 打开我的物品/背包面板
 * 功能：显示用户获得的所有奖励物品（支持跨虚拟世界）
 */
async function openInventoryPage() {
  if (GAME_STATE.isGuest) {
    UI.showNotification('🔒 ' + PlayerText.t("提示"), PlayerText.t("请先注册/登录以使用物品栏功能"), 3000);
    showLoginScreen();
    return;
  }
  const inventoryPage = document.getElementById('inventory-page');
  if (!inventoryPage) {
    console.error('[Inventory] 物品栏面板不存在');
    return;
  }

  // 显示面板
  inventoryPage.style.display = 'flex';

  // 加载背包数据
  await loadInventoryData();

  console.log('[Inventory] 物品栏面板已打开');
}

/**
 * 关闭我的物品面板
 */
function closeInventoryPage() {
  const inventoryPage = document.getElementById('inventory-page');
  if (inventoryPage) {
    inventoryPage.style.display = 'none';
    console.log('[Inventory] 物品栏面板已关闭');
  }
}

/**
 * 加载背包数据
 * 从API获取用户的所有奖励物品
 */
async function loadInventoryData() {
  try {
    // 家园世界模式：优先查家园世界背包（玩家注册的那个世界）
    const homeWorldApiUrl  = localStorage.getItem('homeWorldApiUrl');
    const homeWorldUserId  = localStorage.getItem('homeWorldUserId');
    const homeWorldToken   = localStorage.getItem('homeWorldToken');

    // 兼容旧联邦模式字段（未有 homeWorld* 时回退）
    const federatedApiUrl  = localStorage.getItem('federatedInventoryApiUrl');
    const federatedUserId  = localStorage.getItem('federatedUserId');
    const federatedToken   = localStorage.getItem('federatedToken');

    const localUserId      = localStorage.getItem('userId');

    // 优先级：家园世界 > 旧联邦 > 本地
    let apiUrl, fetchOptions, logTag;
    if (homeWorldApiUrl && homeWorldUserId) {
      apiUrl       = `${homeWorldApiUrl}/api/inventory/bag/${homeWorldUserId}`;
      fetchOptions = homeWorldToken ? { headers: { 'Authorization': `Bearer ${homeWorldToken}` } } : {};
      logTag       = `[${PlayerText.t("家园世界")} ${homeWorldApiUrl.replace(/https?:\/\//, '')}]`;
    } else if (federatedApiUrl && federatedUserId) {
      apiUrl       = `${federatedApiUrl}/api/inventory/bag/${federatedUserId}`;
      fetchOptions = federatedToken ? { headers: { 'Authorization': `Bearer ${federatedToken}` } } : {};
      logTag       = `[${PlayerText.t("源世界")} ${federatedApiUrl.replace(/https?:\/\//, '')}]`;
    } else if (localUserId) {
      apiUrl       = `/api/inventory/bag/${localUserId}`;
      fetchOptions = { headers: { Authorization: 'Bearer ' + localStorage.getItem('token') } };
      logTag       = '[' + PlayerText.t("本地") + ']';
    } else {
      console.warn('[Inventory] 用户未登录');
      return;
    }

    // 显示加载状态
    const listEl = document.getElementById('inventory-list');
    if (listEl) {
      listEl.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 40px;"><div style="font-size: 32px; margin-bottom: 10px;">⏳</div><div data-pt="加载中...">' + PlayerText.t("加载中...") + '</div></div>';
    }

    console.log(`[Inventory] ${logTag} 查询背包: ${apiUrl}`);
    const response = await fetch(apiUrl, fetchOptions);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();

    if (data.items) {
      renderInventoryItems(data.items);
      updateInventoryStats(data.items);
    }

    console.log(`[Inventory] ${logTag} 背包加载完成: ${data.items?.length || 0} 个物品`);
  } catch (error) {
    console.error('[Inventory] 加载背包数据失败:', error);
    const listEl = document.getElementById('inventory-list');
    if (listEl) {
      listEl.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #ff4444;"><div style="font-size: 32px; margin-bottom: 10px;">❌</div><div data-pt="加载失败，请重试">' + PlayerText.t("加载失败，请重试") + '</div></div>';
    }
  }
}

/**
 * 渲染背包物品列表
 * @param {Array} items - 物品列表
 */
function renderInventoryItems(items) {
  const listEl = document.getElementById('inventory-list');
  if (!listEl) return;

  if (!items || items.length === 0) {
    listEl.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #888;">
        <div style="font-size: 48px; margin-bottom: 15px;">📭</div>
        <div data-pt="背包空空如也">${PlayerText.t("背包空空如也")}</div>
        <div style="font-size: 12px; margin-top: 10px;" data-pt="在虚拟世界中探索，获得丰厚奖励！">${PlayerText.t("在虚拟世界中探索，获得丰厚奖励！")}</div>
      </div>
    `;
    return;
  }

  listEl.innerHTML = '';

  items.forEach(item => {
    const itemEl = document.createElement('div');
    itemEl.className = `inventory-item ${item.is_used ? 'used' : ''}`;

    // 根据奖励类型选择图标
    let icon = '🎁';
    if (item.reward_name?.includes('金币')) icon = '🪙';
    else if (item.reward_name?.includes('装备')) icon = '⚔️';
    else if (item.reward_name?.includes('皮肤')) icon = '👕';
    else if (item.reward_name?.includes('道具')) icon = '🧪';
    else if (item.reward_name?.includes('VIP')) icon = '👑';

    itemEl.innerHTML = `
      <div class="inventory-item-icon">${icon}</div>
      <div class="inventory-item-name">${PlayerText.contentHtml('reward', item.reward_name, '未知物品')}</div>
      <div class="inventory-item-desc">${PlayerText.labelHtml(item.is_used ? '已使用' : '未使用')}</div>
    `;

    // 点击显示详情
    itemEl.addEventListener('click', () => {
      showItemDetail(item);
    });

    listEl.appendChild(itemEl);
  });
}

/**
 * 更新背包统计信息
 * @param {Array} items - 物品列表
 */
function updateInventoryStats(items) {
  const total = items?.length || 0;
  const unused = items?.filter(i => !i.is_used).length || 0;
  const used = items?.filter(i => i.is_used).length || 0;

  const totalEl = document.getElementById('inv-total-count');
  const unusedEl = document.getElementById('inv-unused-count');
  const usedEl = document.getElementById('inv-used-count');

  if (totalEl) totalEl.textContent = total;
  if (unusedEl) unusedEl.textContent = unused;
  if (usedEl) usedEl.textContent = used;
}

/**
 * 显示物品详情弹窗
 * @param {Object} item - 物品数据
 */
function showItemDetail(item) {
  // 创建详情弹窗
  const modal = document.createElement('div');
  modal.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.8);
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 3000;
  `;

  modal.innerHTML = `
    <div style="
      background: rgba(0, 0, 0, 0.95);
      border: 3px solid #ffc107;
      border-radius: 15px;
      padding: 30px;
      max-width: 400px;
      width: 90%;
      color: #ffc107;
      font-family: 'Courier New', monospace;
    ">
      <div style="text-align: center; margin-bottom: 20px;">
        <div style="font-size: 48px; margin-bottom: 10px;">🎁</div>
        <div style="font-size: 20px; font-weight: bold;">${PlayerText.contentHtml('reward', item.reward_name, '未知物品')}</div>
      </div>

      <div style="background: rgba(255, 193, 7, 0.1); border-radius: 8px; padding: 15px; margin-bottom: 20px;">
        <div style="margin-bottom: 10px;">
          <span style="color: #888;" data-pt="描述：">${PlayerText.t("描述：")}</span>
          <span style="color: #ffeb3b;">${PlayerText.contentHtml('reward', item.reward_desc, '暂无描述')}</span>
        </div>
        <div style="margin-bottom: 10px;">
          <span style="color: #888;" data-pt="状态：">${PlayerText.t("状态：")}</span>
          <span style="color: ${item.is_used ? '#888' : '#00ff00'};">${PlayerText.labelHtml(item.is_used ? '已使用' : '未使用')}</span>
        </div>
        <div style="margin-bottom: 10px;">
          <span style="color: #888;" data-pt="获得时间：">${PlayerText.t("获得时间：")}</span>
          <span>${new Date(item.acquired_at).toLocaleString(PlayerText.locale())}</span>
        </div>
        ${item.platform_url ? `
        <div style="margin-bottom: 10px;">
          <span style="color: #888;" data-pt="兑换平台：">${PlayerText.t("兑换平台：")}</span>
          <a href="${item.platform_url}" target="_blank" style="color: #00ffff;" data-pt='点击访问'>${PlayerText.t("点击访问")}</a>
        </div>
        ` : ''}
        ${item.code ? `
        <div style="margin-top: 15px; padding: 10px; background: rgba(0, 0, 0, 0.5); border-radius: 5px;">
          <div style="color: #888; font-size: 11px; margin-bottom: 5px;" data-pt="兑换码：">${PlayerText.t("兑换码：")}</div>
          <div style="font-size: 18px; font-weight: bold; color: #00ff00; letter-spacing: 2px;">${item.code}</div>
        </div>
        ` : ''}
      </div>

      <div style="display: flex; gap: 10px;">
        ${!item.is_used && item.code ? `
        <button id="copy-code-btn" style="
          flex: 1;
          padding: 12px;
          background: #00ff00;
          color: #000;
          border: none;
          border-radius: 5px;
          font-weight: bold;
          cursor: pointer;
          font-family: 'Courier New', monospace;
        " data-pt="📋 复制兑换码">${PlayerText.t("📋 复制兑换码")}</button>
        ` : ''}
        <button id="close-detail-btn" style="
          flex: 1;
          padding: 12px;
          background: transparent;
          color: #ffc107;
          border: 2px solid #ffc107;
          border-radius: 5px;
          font-weight: bold;
          cursor: pointer;
          font-family: 'Courier New', monospace;
        " data-pt="关闭">${PlayerText.t("关闭")}</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // 复制兑换码功能
  const copyBtn = modal.querySelector('#copy-code-btn');
  if (copyBtn && item.code) {
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(item.code).then(() => {
        copyBtn.textContent = '✅ ' + PlayerText.t("已复制！");
        setTimeout(() => {
          copyBtn.textContent = '📋 ' + PlayerText.t("复制兑换码");
        }, 2000);
      });
    });
  }

  // 关闭按钮
  const closeBtn = modal.querySelector('#close-detail-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      modal.remove();
    });
  }

  // 点击背景关闭
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.remove();
    }
  });
}

// 在 DOM 就绪后初始化（不等 window.load：第三方扩展/外部资源挂起会让 load 永不触发）
function bootUserQuickActions() {
  // 延迟初始化，确保其他组件已加载
  setTimeout(() => {
    initializeUserQuickActions();
    initializeProfilePage();
    initializeInventoryPage();
  }, 1000);
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootUserQuickActions, { once: true });
} else {
  bootUserQuickActions();
}

/**
 * 初始化个人资料面板事件
 */
function initializeProfilePage() {
  // 右上角关闭按钮
  const closeBtn = document.getElementById('profile-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeProfilePage);
  }

  // 返回世界按钮
  const backBtn = document.getElementById('back-to-world-btn');
  if (backBtn) {
    backBtn.addEventListener('click', closeProfilePage);
  }

  // 保存按钮
  const saveBtn = document.getElementById('save-profile-btn');
  if (saveBtn) {
    saveBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      await saveProfileData();
    });
  }

  // 退出登录按钮
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      rememberPetVisit(null);
      // 仅注销玩家及其跨世界会话，保留同源后台登录与语言偏好。
      const sessionKeys = new Set(['token', 'userId', 'characterId', 'userInfo',
        'federatedInventoryApiUrl', 'federatedUserId', 'federatedToken',
        'homeWorldApiUrl', 'homeWorldUserId', 'homeWorldToken']);
      for (const key of Object.keys(localStorage)) {
        if (sessionKeys.has(key) || key.startsWith('gs_token_') || key.startsWith('selectedTemplate')) {
          localStorage.removeItem(key);
        }
      }
      window.location.reload();
    });
  }

  // 传送门管理按钮
  const portalBtn = document.getElementById('portal-manager-btn');
  if (portalBtn) {
    portalBtn.addEventListener('click', () => {
      closeProfilePage();
      if (typeof openPortalManager === 'function') {
        openPortalManager();
      }
    });
  }

  // 头像颜色选择
  document.querySelectorAll('.avatar-option').forEach(option => {
    option.addEventListener('click', () => {
      document.querySelectorAll('.avatar-option').forEach(opt => {
        opt.style.borderColor = 'transparent';
      });
      option.style.borderColor = '#00ff00';
      localStorage.setItem('avatarColor', option.dataset.color);
    });
  });

  // 初始化左侧导航分页
  initProfileTabs();
}

/**
 * 个人资料面板 · 左侧导航分页（原手风琴折叠改为双栏切页）
 * 三个页面常驻 DOM 只切换显隐，不重建节点，因此 i18n 与表单值都不受影响
 */
function initProfileTabs() {
  const main = document.getElementById('pf-main');
  const nav = document.getElementById('profile-nav');
  const scroll = document.getElementById('profile-scroll');
  if (!main || !nav) return;

  const pages = main.querySelectorAll('.pf-page');
  const buttons = nav.querySelectorAll('button[data-page]');
  const saveBtn = document.getElementById('save-profile-btn');
  if (!pages.length || !buttons.length) return;

  const show = (idx) => {
    main.setAttribute('data-page', String(idx));
    pages.forEach(p => p.classList.toggle('on', parseInt(p.getAttribute('data-page'), 10) === idx));
    buttons.forEach(b => b.classList.toggle('on', parseInt(b.getAttribute('data-page'), 10) === idx));
    // 角色模板页不需要「保存」：点模板即生效，只是需要刷新后才完全应用；「我的宠物」页同理无表单保存
    if (saveBtn) saveBtn.classList.toggle('is-hidden', idx === 0 || idx === 3);
    if (scroll) scroll.scrollTop = 0;
    updateProfileFade();
  };

  buttons.forEach(btn => {
    btn.addEventListener('click', () => show(parseInt(btn.getAttribute('data-page'), 10) || 0));
  });

  if (scroll) scroll.addEventListener('scroll', updateProfileFade);
  window.addEventListener('resize', updateProfileFade);

  show(0);
  setTimeout(updateProfileFade, 120);
}

/**
 * 右侧内容区是否还有未滚完的部分 → 底部渐隐 +「下滑查看更多」
 */
function updateProfileFade() {
  const scroll = document.getElementById('profile-scroll');
  const main = document.getElementById('pf-main');
  if (!scroll || !main) return;
  const remain = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
  main.classList.toggle('has-more', remain > 6);
}

/**
 * 初始化物品栏面板事件
 */
function initializeInventoryPage() {
  // 关闭按钮
  const closeBtn = document.getElementById('close-inventory-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeInventoryPage);
  }

  // 刷新按钮
  const refreshBtn = document.getElementById('refresh-inventory-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      refreshBtn.textContent = '⏳ ' + PlayerText.t("刷新中...");
      loadInventoryData().then(() => {
        refreshBtn.textContent = '🔄 ' + PlayerText.t("刷新");
      });
    });
  }
}

/**
 * 保存个人资料数据
 */
async function saveProfileData() {
  try {
    const characterId = localStorage.getItem('characterId');
    if (!characterId) return;

    const nickname = document.getElementById('profile-nickname').value;
    const realname = document.getElementById('profile-realname').value;
    const email = document.getElementById('profile-email').value;
    const bio = document.getElementById('profile-bio').value;

    // 调用后端API保存个人资料
    const response = await fetch(`/api/users/character/${characterId}/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${localStorage.getItem('token')}`
      },
      body: JSON.stringify({ name: nickname, realname, email, bio })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || PlayerText.t("保存失败"));
    }

    UI.showNotification(PlayerText.t("成功"), PlayerText.t("个人资料已保存"), 2000);
    closeProfilePage();
    // 注：角色模板已在选择时立即应用并广播 MODEL_UPDATE，保存时无需重复操作
  } catch (error) {
    console.error('[Profile] 保存失败:', error);
    UI.showNotification(PlayerText.t("错误"), PlayerText.t("保存失败：") + PlayerText.message(error.message, error.code), 3000);
  }
}

// ── 全局诊断函数：在浏览器控制台调用 debugCharacter() 可查看当前状态并强制重新加载模型 ──
window.debugCharacter = function(forceGlbUrl) {
  const glbUrl = forceGlbUrl || localStorage.getItem('selectedTemplateGlbUrl');
  const templateId = localStorage.getItem('selectedTemplateId');
  const templateName = localStorage.getItem('selectedTemplateName');
  console.group('🔍 角色模板诊断');
  console.log('templateId:', templateId, '| 模板名:', templateName);
  console.log('glbUrl (localStorage):', glbUrl);
  console.log('characterId:', GAME_STATE.characterId);
  console.log('gameWorld:', !!gameWorld);
  if (gameWorld && GAME_STATE.characterId) {
    const pd = gameWorld.players.get(GAME_STATE.characterId);
    console.log('playerData:', pd ? '存在' : '不存在！');
    if (pd) {
      console.log('glbModel:', pd.group.userData.glbModel ? '✅已加载' : '❌未加载（还是方块人）');
      console.log('_loadingGlbUrl:', pd.group.userData._loadingGlbUrl || '(无正在加载)');
    }
  }
  console.groupEnd();

  const url = forceGlbUrl || (glbUrl && glbUrl !== 'null' && glbUrl.trim() !== '' ? glbUrl : null);
  if (url && gameWorld && GAME_STATE.characterId) {
    const pd = gameWorld.players.get(GAME_STATE.characterId);
    if (pd) {
      // 清除加载锁定标记，强制重新加载
      delete pd.group.userData._loadingGlbUrl;
      console.log('🚀 强制重新加载模型:', url);
      gameWorld._loadPlayerGlb(GAME_STATE.characterId, pd.group, pd.nameSprite, url);
    } else {
      console.error('playerData 不存在，无法加载');
    }
  } else if (!url) {
    console.warn('没有有效的 GLB URL，尝试从 API 获取...');
    if (templateId) {
      fetch('/api/public/character-templates')
        .then(r => r.json())
        .then(data => {
          const tmpl = (data.templates || []).find(t => String(t.id) === String(templateId));
          if (tmpl && tmpl.glb_url) {
            console.log('API 返回 glb_url:', tmpl.glb_url);
            localStorage.setItem('selectedTemplateGlbUrl', tmpl.glb_url);
            window.debugCharacter(tmpl.glb_url);
          } else {
            console.warn('API 中也没有 GLB URL，模板数据:', tmpl);
            console.log('所有可用模板:', data.templates?.map(t => `${t.id}:${t.name}:${t.glb_url||'无GLB'}`));
          }
        });
    }
  }
};

// ── 全局快捷函数：直接按模板名加载 ──
window.loadTemplate = function(templateName) {
  fetch('/api/public/character-templates')
    .then(r => r.json())
    .then(data => {
      const tmpl = (data.templates || []).find(t => t.name === templateName || String(t.id) === String(templateName));
      if (!tmpl) { console.error('未找到模板:', templateName, '可用:', data.templates.map(t=>t.name)); return; }
      console.log('加载模板:', tmpl.name, 'GLB:', tmpl.glb_url);
      localStorage.setItem('selectedTemplateId', tmpl.id);
      if (tmpl.glb_url) {
        localStorage.setItem('selectedTemplateGlbUrl', tmpl.glb_url);
        window.debugCharacter(tmpl.glb_url);
      }
    });
};

