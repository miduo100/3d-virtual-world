/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// WebSocket client for real-time communication
class WSClient {
  static ws = null;
  static connected = false;
  static messageQueue = [];
  static reconnectAttempts = 0;
  static maxReconnectAttempts = 5;

  static connect(url) {
    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(url);

        this.ws.onopen = () => {
          console.log('WebSocket connected');
          this.connected = true;
          this.reconnectAttempts = 0;
          this.flushMessageQueue();
          // 重连由 wsPresenceGuard 补发 PLAYER_JOIN。服务端的 WORLD_STATE 不含怪物。
          if (this.monstersStarted) {
            this.fetchWorldState().catch(err => console.warn('[WS] 怪物重连同步失败', err));
          }
          resolve();
        };

        this.ws.onmessage = (event) => {
          const data = JSON.parse(event.data);
          this.handleMessage(data);
        };

        this.ws.onerror = (error) => {
          console.error('WebSocket error:', error);
          reject(error);
        };

        this.ws.onclose = () => {
          console.log('WebSocket disconnected');
          this.connected = false;
          this.attemptReconnect();
        };
      } catch (error) {
        reject(error);
      }
    });
  }

  static send(message) {
    if (this.connected) {
      this.ws.send(JSON.stringify(message));
    } else {
      this.messageQueue.push(message);
    }
  }

  static flushMessageQueue() {
    while (this.messageQueue.length > 0) {
      const message = this.messageQueue.shift();
      this.send(message);
    }
  }

  // 请求快照期间按顺序暂存增量，避免网络较慢时旧快照将已死亡的怪物重新放回场内。
  static async fetchWorldState() {
    this.monstersStarted = true;
    const pending = this.pendingMonsters = [];
    try {
      const state = await API.getWorldState();
      if (pending === this.pendingMonsters) window.gameWorld?.syncMonsterSnapshot(state);
      return state;
    } finally {
      if (pending === this.pendingMonsters) {
        this.pendingMonsters = null;
        for (const event of pending) this.handleMessage(event);
      }
    }
  }

  static handleMessage(data) {
    const { type, payload } = data;
    if (this.pendingMonsters && (type === 'MONSTERS_MOVED' || type?.startsWith('MONSTER_'))) {
      this.pendingMonsters.push(data);
      return;
    }

    switch (type) {
      case 'WORLD_STATE':
        if (window.WorldPets && window.WorldPets.onWorldState) window.WorldPets.onWorldState();
        this.handleWorldState(payload);
        break;

      case 'PLAYER_JOINED':
        this.handlePlayerJoined(payload);
        break;

      case 'POSITION_UPDATE':
        this.handlePositionUpdate(payload);
        break;

      case 'SKILL_CAST':
        this.handleSkillCast(payload);
        break;

      case 'MONSTER_ATTACK':
        this.handleMonsterAttack(payload);
        break;

      case 'MONSTER_SPAWNED':
      case 'MONSTER_UPDATED':
        window.gameWorld?.syncMonster(payload, type === 'MONSTER_SPAWNED');
        break;

      case 'MONSTER_APPEARANCE':
        window.gameWorld?.setMonsterAppearance(payload.id, payload.geometry_type, payload.geometry_color);
        break;

      case 'MONSTER_MOVE':
        window.gameWorld?.updateMonsterPosition(payload.monsterId, payload.position);
        break;

      case 'MONSTERS_MOVED': {
        const now = performance.now();
        for (const move of payload.moves) {
          window.gameWorld?.updateMonsterPosition(move.monsterId, move.position, now);
        }
        break;
      }

      case 'MONSTER_HEALTH':
        window.gameWorld?.updateMonsterHealth(payload.monsterId, payload.health, payload.max_health);
        break;

      case 'MONSTER_DIED':
        window.gameWorld?.removeMonster(payload.monsterId, payload.silent === true);
        break;

      case 'VOICE_COMMAND':
        this.handleVoiceCommand(payload);
        break;

      // 附近语音对讲（voiceChat.js 处理）
      case 'VOICE_GRANTED':
      case 'VOICE_DENIED':
      case 'VOICE_PROBE_RESULT':
      case 'VOICE_MESSAGE':
      case 'VOICE_STATE':
        if (window.voiceChat) window.voiceChat.handleServerMessage(type, payload);
        break;

      case 'CHAT':
        this.handleChat(payload);
        break;

      // 服务端限流回执（2026-10-09）：此前超频消息被服务端静默丢弃，
      // 玩家看到的是"点了发送毫无反应"，这里给出可读提示
      case 'RATE_LIMITED':
        if (typeof UI !== 'undefined' && UI.addChatMessage) {
          UI.addChatMessage(PlayerText.t("系统"), (payload && payload.message) || PlayerText.t("操作过于频繁，请稍后再试"));
        }
        break;

      case 'WEATHER_CHANGE':
        this.handleWeatherChange(payload);
        break;

      case 'PET_BEHAVIOR_CHANGE':
        if (window.WorldPets && window.WorldPets.onBehaviorChange) window.WorldPets.onBehaviorChange(payload);
        break;

      case 'PET_VISIT_CHANGE':
        if (window.WorldPets && window.WorldPets.onVisitChange) window.WorldPets.onVisitChange(payload);
        break;

      case 'MODEL_UPDATE':
        this.handleModelUpdate(payload);
        break;

      // 【内存治理】玩家离场：此前无处理分支，远端玩家的 GLB 模型/动画 mixer/
      // 骨骼物理在整个会话内只增不减（服务器在连接 close 时会广播此消息）
      case 'PLAYER_LEFT':
        this.handlePlayerLeft(payload);
        break;

      default:
        console.log('Unknown message type:', type);
    }
  }

  static handlePlayerLeft(payload) {
    const { characterId, characterName } = payload || {};
    if (!characterId || characterId === GAME_STATE.characterId) return;
    if (!window.gameWorld || !gameWorld.players.has(characterId)) return;
    // 回收该玩家的模型/骨骼物理/灯池点光（removePlayer 内部已处理 dispose 类清理）
    gameWorld.removePlayer(characterId);
    // 清理头顶气泡与 🎤 speaking 残留（说话中直接关世界的玩家此前会永久残留）
    if (window.nearbyBubbles && nearbyBubbles.removeFor) nearbyBubbles.removeFor(characterId);
    UI.addChatMessage(PlayerText.t("系统"), `${characterName || characterId} ${PlayerText.t("离开了虚拟世界")}`);
  }

  static handleModelUpdate(payload) {
    const { characterId, glbUrl, animUrls, isSelfContainedBundle } = payload;
    // 忽略自己的广播
    if (characterId === GAME_STATE.characterId) return;
    if (!gameWorld) return;

    const finalGlbUrl = glbUrl && glbUrl !== 'null' ? glbUrl : null;
    // 若没有 glbUrl 但有 animUrls，仍要加载动画
    if (!finalGlbUrl && !animUrls) return;

    const playerData = gameWorld.players.get(characterId);

    if (!playerData) {
      // 该玩家在本地还未创建（PLAYER_JOINED 尚未到达），缓存并多次重试
      console.warn(`[WS] MODEL_UPDATE: 玩家 ${characterId} 不在本地，稍后重试`);
      let retries = 0;
      const maxRetries = 6;
      const retry = () => {
        retries++;
        const pd = gameWorld && gameWorld.players.get(characterId);
        if (pd) {
          if (window.SelfContainedChar) window.SelfContainedChar.markGroup(pd.group, isSelfContainedBundle === true);
          if (finalGlbUrl) {
            delete pd.group.userData._loadingGlbUrl;
            gameWorld._loadPlayerGlb(characterId, pd.group, pd.nameSprite, finalGlbUrl);
          }
          if (animUrls) WSClient._loadRemotePlayerAnims(characterId, animUrls);
          console.log(`[WS] MODEL_UPDATE 重试成功(第${retries}次): ${characterId} →`, finalGlbUrl);
        } else if (retries < maxRetries) {
          setTimeout(retry, 500);
        } else {
          console.warn(`[WS] MODEL_UPDATE 重试${maxRetries}次仍未找到玩家 ${characterId}，放弃`);
        }
      };
      setTimeout(retry, 500);
      return;
    }

    if (window.SelfContainedChar) window.SelfContainedChar.markGroup(playerData.group, isSelfContainedBundle === true);

    if (finalGlbUrl) {
      console.log(`[WS] MODEL_UPDATE: 更新玩家 ${characterId} 的模型 →`, finalGlbUrl);
      // 清除重复加载锁，确保可以重新加载
      delete playerData.group.userData._loadingGlbUrl;
      gameWorld._loadPlayerGlb(characterId, playerData.group, playerData.nameSprite, finalGlbUrl);
    }
    // 加载动画（模型加载后 _loadPlayerAnimGlb 内部会自动重试等待模型就绪）
    if (animUrls) WSClient._loadRemotePlayerAnims(characterId, animUrls);
  }

  // 为远端玩家加载所有动画 GLB
  // 若模型已加载：直接调用 _loadPlayerAnimGlb；
  // 若模型未加载：写入 _pendingAnimUrls，等 _loadPlayerGlb 完成后自动消费
  static _loadRemotePlayerAnims(characterId, animUrls) {
    if (!gameWorld || !animUrls) return;
    const pd = gameWorld.players.get(characterId);
    if (!pd) return;

    const model = pd.group.userData.glbModel;
    if (model) {
      // 模型已就绪，直接加载动画
      console.log(`[WS] 远端玩家 ${characterId} 模型已就绪，直接加载动画:`, Object.keys(animUrls).join('/'));
      Object.entries(animUrls).forEach(([type, url]) => {
        if (url && url.trim() !== '' && url !== 'null') {
          gameWorld._loadPlayerAnimGlb(characterId, type, url);
        }
      });
    } else {
      // 模型未加载，写入 _pendingAnimUrls 等待模型就绪后触发
      if (!pd.group.userData._pendingAnimUrls) pd.group.userData._pendingAnimUrls = {};
      Object.entries(animUrls).forEach(([type, url]) => {
        if (url && url.trim() !== '' && url !== 'null') {
          pd.group.userData._pendingAnimUrls[type] = url;
        }
      });
      console.log(`[WS] 远端玩家 ${characterId} 模型未就绪，动画已写入 _pendingAnimUrls:`, Object.keys(animUrls).join('/'));
    }
  }

  /**
   * AI 标识（红线：AI 必须在界面上一眼可辨，不允许被误认成真人）
   *
   * 2026-09-20 修复两处漏标（真人实测"你这个 AI 名字旁边没有机器人标识"）：
   *   ① 原实现只在 PLAYER_JOINED 分支加 `🤖` 前缀，而**真人刷新/后进场**时 Agent 是从
   *      WORLD_STATE 快照建出来的（那条路径直接传 characterName）→ 头顶名字没有标识；
   *   ② 聊天行用的是服务端下发的 `sender`（原始名），所以聊天里也没有标识。
   * 这里做成统一出口：只要该 characterId 已知是 Agent，就补上 `🤖`（幂等，不重复加）。
   */
  static agentDisplayName(characterId, name) {
    if (this.isAgentCharacter(characterId) && name && !String(name).startsWith('🤖')) return '🤖' + name;
    return name;
  }

  /** 该 characterId 是否已知是 Agent（C 2026-09-23：聊天栏高亮要用；拿不到玩家表按"不是"处理） */
  static isAgentCharacter(characterId) {
    try {
      const pd = gameWorld && gameWorld.players && gameWorld.players.get(characterId);
      return !!(pd && pd.group && pd.group.userData && pd.group.userData.isAgent);
    } catch (e) { return false; }
  }

  /** 头顶名字标签自愈：Agent 因历史原因没带标识时，就地改名重建 sprite（幂等） */
  static ensureAgentNameTag(characterId) {
    try {
      const pd = gameWorld.players.get(characterId);
      if (pd && pd.group.userData.isAgent && pd.name && !String(pd.name).startsWith('🤖')) {
        gameWorld.updatePlayerName(characterId, '🤖' + pd.name);
      }
    } catch (e) { /* 忽略 */ }
  }

  static handlePlayerJoined(payload) {
    const { characterId, characterName, position, isGuest, glbUrl, animUrls, weaponConfig, boneMapConfig, weaponSocketConfig, calibrationConfig, isSelfContainedBundle, entityType } = payload;

    if (characterId !== GAME_STATE.characterId) {
      const isAgent = entityType === 'agent';
      const displayName = isAgent ? '🤖' + characterName : characterName;
      const finalGlbUrl = glbUrl && glbUrl !== 'null' ? glbUrl : null;

      // Agent：初始位置同样做贴地+1.5 补偿，否则出生即半身埋地
      if (isAgent) {
        this.snapAgentPosition(position);
      }
      // 把所有配置直接传给 addPlayer，确保在 _loadPlayerGlb 之前写入 userData
      // isGuest为true → isLoggedIn传false，显示星星粒子
      gameWorld.addPlayer(characterId, displayName, position, !isGuest, finalGlbUrl, weaponConfig || null, boneMapConfig || null, weaponSocketConfig || null, calibrationConfig || null);
      // 标记 Agent 实体：供 handlePositionUpdate 做客户端地形贴地（服务器端 Agent 恒 y=0）
      if (isAgent) {
        const pdMark = gameWorld.players.get(characterId);
        if (pdMark) pdMark.group.userData.isAgent = true;
      }

      const pd = gameWorld.players.get(characterId);
      if (pd && window.SelfContainedChar) {
        window.SelfContainedChar.markGroup(pd.group, isSelfContainedBundle === true);
      }

      if (animUrls && pd) {
        if (!pd.group.userData._pendingAnimUrls) pd.group.userData._pendingAnimUrls = {};
        Object.entries(animUrls).forEach(([type, url]) => {
          if (url && url.trim() !== '' && url !== 'null') {
            pd.group.userData._pendingAnimUrls[type] = url;
          }
        });
        console.log(`[WS] PLAYER_JOINED 预写动画 URL: ${Object.keys(animUrls).join('/')} → 玩家 ${characterId}`);
        // 若模型已就绪（通常不会，但兜底处理），立即触发
        if (pd.group.userData.glbModel) {
          const pending = pd.group.userData._pendingAnimUrls;
          delete pd.group.userData._pendingAnimUrls;
          Object.entries(pending).forEach(([type, url]) => {
            gameWorld._loadPlayerAnimGlb(characterId, type, url);
          });
        }
      }

      const statusText = isAgent ? PlayerText.t("(AI)加入了") : (!isGuest ? PlayerText.t("加入了") : PlayerText.t("(游客)加入了"));
      UI.addChatMessage(PlayerText.t("系统"), `${displayName} ${statusText}${PlayerText.t("虚拟世界")}`);
    }
  }

  static handlePositionUpdate(payload) {
    const { characterId, position, animMode, rotation, baseY } = payload;

    if (characterId !== GAME_STATE.characterId) {
      // Agent 地形贴地 + 模型原点补偿：服务器端 Agent 贴 y=0 平面移动（无地形数据）。
      // Y 向偏移按实际模型动态判断：几何棍人脚底在原点下方 1.5 → +1.5；
      // GLB 模型经 fitModel 原点即脚底 → +0。否则半身埋地/浮空。
      const pd = gameWorld.players && gameWorld.players.get(characterId);
      if (pd && pd.group.userData.isAgent) {
        const isGlb = !!(pd.group.userData.isGlbLoaded || pd.group.userData.glbModel);
        this.snapAgentPosition(position, isGlb ? 0 : 1.5, baseY);
      }
      if (pd && !pd.group.userData.isAgent && !payload.snap && pd.receivedPosition) {
        const p = pd.group.position;
        const distance = (position.x-p.x)**2 + (position.y-p.y)**2 + (position.z-p.z)**2;
        if (distance < 25 && (distance > 0 || pd.group.rotation.y !== rotation)) {
          pd.remoteMotion = {
            start: performance.now(), from: p.clone(), to: position,
            yaw: pd.group.rotation.y, rotation, animMode, stopped: payload.moving === false
          };
          return;
        }
      }
      if (pd) { pd.receivedPosition = true; pd.remoteMotion = null; }
      gameWorld.updatePlayerPosition(characterId, position, false, animMode, rotation);
    }
  }

  /**
   * Agent 专用贴地：y = 地形高度 + yOffset + 服务器垂直偏移
   *
   * 缺陷 T2 修复（2026-09-19）：原实现 `y = getGroundHeight(probe) + yOffset` 会把服务器算出的
   * **垂直位移整个抹平** —— Agent jump 时服务器权威 y 从 1.42 抬到 2.04（观察者收到 6 条带 y
   * 的广播），真人端显示 y 却恒为 1.5（Δ0），jump 对真人完全不可见。
   * 现在保留"相对地面基准"的那一段：offset = position.y − baseY（baseY 由服务端随
   * POSITION_UPDATE 下发，= 该任务的服务端地面高度）。baseY 缺失（旧服务端 / 首次快照）
   * 时退化为 base=position.y → offset=0，行为与修复前一致（向后兼容）。
   * @returns {number} 本次应用在贴地高度之上的垂直偏移（诊断/验收用）
   */
  static snapAgentPosition(position, yOffset = 1.5, baseY) {
    const serverY = Number.isFinite(position.y) ? position.y : 0;
    const base = Number.isFinite(baseY) ? baseY : serverY;
    const lift = serverY - base;
    try {
      if (typeof gameWorld.getGroundHeight === 'function') {
        const probe = { x: position.x, y: serverY + 30, z: position.z };
        const gy = gameWorld.getGroundHeight(probe);
        position.y = (Number.isFinite(gy) ? gy : base) + yOffset + lift;
        return lift;
      }
    } catch (e) { /* 地形查询失败走兜底 */ }
    position.y = serverY + yOffset;
    return lift;
  }

  static handleSkillCast(payload) {
    const { characterId, skillName, effect, duration } = payload;

    if (effect === 'ATTACK_BOOST_3MIN') {
      UI.addChatMessage(PlayerText.t("系统"), `${characterId} ${PlayerText.t("使用了攻击强化技能！")}`);
    } else if (effect === 'ENABLE_FLIGHT') {
      UI.addChatMessage(PlayerText.t("系统"), `${characterId} ${PlayerText.t("启动了飞行技能！")}`);
    }
  }

  static handleMonsterAttack(payload) {
    const { monsterId, targetCharacterId, damage, timestamp } = payload;

    if (targetCharacterId === GAME_STATE.characterId) {
      player.takeDamage(damage);
      UI.addChatMessage(PlayerText.t('系统'), PlayerText.t('受到 {amount} 点伤害').replace('{amount}', () => damage));
    }
  }

  static handleVoiceCommand(payload) {
    const { characterId, recognizedText, timestamp } = payload;

    if (characterId !== GAME_STATE.characterId) {
      UI.addChatMessage(PlayerText.t("语音"), `${characterId}: ${recognizedText}`);
    }
  }

  static handleWorldState(payload) {
    const { players, weather, timestamp } = payload;

    // Update all players in world
    players.forEach((player) => {
      if (player.characterId !== GAME_STATE.characterId) {
        const finalGlbUrl = player.glbUrl && player.glbUrl !== 'null' ? player.glbUrl : null;
        // AI 标识：快照路径同样加 🤖（漏这里就是"真人刷新后 AI 名字没标识"的根因）
        const displayName = player.entityType === 'agent' ? '🤖' + player.characterName : player.characterName;
        if (!gameWorld.players.has(player.characterId)) {
          // Agent：快照路径初始位置贴地+1.5 补偿
          if (player.entityType === 'agent') {
            this.snapAgentPosition(player.position);
          }
          // 直接传入骨骼/武器/校准配置，确保在 _loadPlayerGlb 之前写入 userData
          // 游客玩家显示星星粒子，正式玩家显示完整模型
          gameWorld.addPlayer(player.characterId, displayName, player.position, !player.isGuest, finalGlbUrl, player.weaponConfig || null, player.boneMapConfig || null, player.weaponSocketConfig || null, player.calibrationConfig || null);
          const pd = gameWorld.players.get(player.characterId);
          // 快照路径同样标记 Agent 实体（人类后进场时 Agent 经 WORLD_STATE 到达）
          if (pd && player.entityType === 'agent') pd.group.userData.isAgent = true;
          // 旧会话遗留（名字已建好但没标识）：就地改名，头顶标签补上 🤖
          if (pd && player.entityType === 'agent' && !String(pd.name || '').startsWith('🤖')) {
            gameWorld.updatePlayerName(player.characterId, displayName);
          }
          if (pd && window.SelfContainedChar) {
            window.SelfContainedChar.markGroup(pd.group, player.isSelfContainedBundle === true);
          }
          if (pd) {
            if (player.animUrls) {
              if (!pd.group.userData._pendingAnimUrls) pd.group.userData._pendingAnimUrls = {};
              Object.entries(player.animUrls).forEach(([type, url]) => {
                if (url && url.trim() !== '' && url !== 'null') pd.group.userData._pendingAnimUrls[type] = url;
              });
              if (pd.group.userData.glbModel) {
                const pending = pd.group.userData._pendingAnimUrls;
                delete pd.group.userData._pendingAnimUrls;
                Object.entries(pending).forEach(([type, url]) => gameWorld._loadPlayerAnimGlb(player.characterId, type, url));
              }
            }
          }
        } else {
          // 已存在的玩家：Agent 若缺标识则就地补（覆盖"AI 先进场、真人后刷新"的顺序）
          if (player.entityType === 'agent') this.ensureAgentNameTag(player.characterId);
          gameWorld.updatePlayerPosition(player.characterId, player.position);
          // 如果 WORLD_STATE 里携带了 glbUrl，但本地该玩家还没有模型（仍是木棍人），则立即加载
          if (finalGlbUrl) {
            const pd = gameWorld.players.get(player.characterId);
            if (pd && !pd.group.userData.glbModel && !pd.group.userData._loadingGlbUrl) {
              console.log(`[WS] WORLD_STATE 补充加载玩家模型 ${player.characterId}:`, finalGlbUrl);
              // 先写入骨骼/武器配置，再加载模型
              if (player.boneMapConfig && Object.keys(player.boneMapConfig).length > 0) pd.group.userData._remoteBoneMapConfig = player.boneMapConfig;
              if (player.weaponSocketConfig && Object.keys(player.weaponSocketConfig).length > 0) pd.group.userData._remoteWeaponSocketConfig = player.weaponSocketConfig;
              if (player.animUrls) {
                if (!pd.group.userData._pendingAnimUrls) pd.group.userData._pendingAnimUrls = {};
                Object.entries(player.animUrls).forEach(([type, url]) => {
                  if (url && url.trim() !== '' && url !== 'null') pd.group.userData._pendingAnimUrls[type] = url;
                });
              }
              gameWorld._loadPlayerGlb(player.characterId, pd.group, pd.nameSprite, finalGlbUrl);
            }
          }
        }
      }
    });

    // 同步天气（新玩家加入时）
    if (weather && gameWorld && gameWorld.setWeather) {
      console.log('🌤️ 服务器发送的天气:', weather);
      gameWorld.setWeather(weather.type || 'clear', weather);
      // 同步前端天气按钮高亮
      document.querySelectorAll('.wb').forEach(b => b.classList.remove('active'));
      document.getElementById('wb-' + (weather.type || 'clear'))?.classList.add('active');
    }
  }

  static handleWeatherChange(payload) {
    if (!gameWorld || !gameWorld.setWeather) return;
    gameWorld.setWeather(payload.type || 'clear', payload);
    // 同步前端天气按钮高亮
    document.querySelectorAll('.wb').forEach(b => b.classList.remove('active'));
    document.getElementById('wb-' + (payload.type || 'clear'))?.classList.add('active');
    // 聊天提示
    const names = { clear:PlayerText.t("晴天") + '☀️', rain:PlayerText.t("雨天") + '🌧️', snow:PlayerText.t("雪天") + '❄️', fog:PlayerText.t("大雾") + '🌫️', storm:PlayerText.t("雷暴") + '⛈️' };
    UI.addChatMessage(PlayerText.t("系统"), `${PlayerText.t("天气变化：")}${names[payload.type] || payload.type}`);
  }

  static handleChat(payload) {
    const { sender, message, characterId, sceneName, system } = payload;
    // AI 标识：聊天里的名字同样带 🤖（服务端下发的 sender 是原始名）
    const isAgent = this.isAgentCharacter(characterId);
    let label;
    if (system) {
      label = PlayerText.t("系统");                                    // 进出场景提示：走系统消息样式
    } else if (sceneName) {
      label = '【' + sceneName + '】' + (sender || PlayerText.t("玩家")); // 坑 A：场景里的话，主世界标注来源场景
    } else {
      label = this.agentDisplayName(characterId, sender);
    }
    // C（2026-09-23）：AI 消息在聊天栏高亮（可回溯）；气泡时长则全局统一 10s/15s
    UI.addChatMessage(label, message, { kind: isAgent ? 'agent' : 'human' });
    // 头顶名字标签自愈：收到 Agent 消息时顺手补标识（真人无需刷新即可看到）
    if (characterId) this.ensureAgentNameTag(characterId);
    // 所有消息都在头顶显示气泡（包括自己的，服务器会回显给发送者）
    if (characterId && window.nearbyBubbles) {
      window.nearbyBubbles.show(characterId, label, message);
    }
  }

  static attemptReconnect() {
    if (this.reconnectAttempts < this.maxReconnectAttempts) {
      this.reconnectAttempts++;
      const delay = Math.pow(2, this.reconnectAttempts) * 1000;
      console.log(`Attempting to reconnect in ${delay}ms...`);

      setTimeout(() => {
        this.connect(CONFIG.WS_URL).catch(() => {
          this.attemptReconnect();
        });
      }, delay);
    } else {
      console.error('Max reconnect attempts reached');
    }
  }

  static isConnected() {
    return this.connected;
  }
}

// 暴露到全局作用域
if (typeof window !== 'undefined') {
  window.WSClient = WSClient;
}
