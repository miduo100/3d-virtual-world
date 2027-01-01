/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// Portal Management UI
const PortalManager = {
  /**
   * 显示传送门管理界面
   */
  show() {
    const manager = document.getElementById('portal-manager');
    if (manager) {
      manager.style.display = 'block';
      this.loadPortalsList();
      this.loadScenesList();
    }
  },

  /**
   * 隐藏传送门管理界面
   */
  hide() {
    const manager = document.getElementById('portal-manager');
    if (manager) {
      manager.style.display = 'none';
    }
  },

  /**
   * 初始化传送门管理器
   */
  init() {
    window.addEventListener('genesis:locale', () => {
      window.gameWorld?.refreshPortalLabels?.();
      const nearby = window.player?.nearPortal;
      if (nearby && document.getElementById('portal-hint')) {
        window.player.showPortalHint(PortalLocale.field(nearby), 0, nearby.id, nearby);
      }
      if (document.getElementById('guest-portal-hint')) window.player?.showGuestPortalHint?.();
      if (document.getElementById('portal-manager')?.style.display === 'block') {
        this.loadPortalsList(this.portals);
        this.loadScenesList(this.scenes);
        if (document.getElementById('coord-input')?.value) this.updateCoordPreview();
      }
    });
    // 打开传送门管理器按钮（个人资料页面中的按钮）
    const openBtn = document.getElementById('portal-manager-btn');
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        this.show();
      });
    }

    // 世界传送门按钮（主界面上的按钮）
    const worldPortalBtn = document.getElementById('world-portal-btn');
    if (worldPortalBtn) {
      worldPortalBtn.addEventListener('click', () => {
        this.show();
      });
    }

    // 关闭按钮
    const closeBtn = document.getElementById('close-portal-manager');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        this.hide();
      });
    }

    // 坐标输入实时预览
    // 【2026-11-05 修复】粘贴框只当"解析器"：解析成功即拆入右侧 X/Y/Z 三框，三框是唯一真值来源。
    // 旧实现把整段文本当作可传送来源，且三框 id 与左下 debug 面板的 span 重名（#coord-x），
    // getElementById 命中的是 span，导致三框既填不进值、也读不出值 —— 手动输入永远传不出去。
    const coordInput = document.getElementById('coord-input');
    if (coordInput) {
      coordInput.addEventListener('input', () => {
        this.updateCoordPreview();
      });
      coordInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.updateCoordPreview();
        }
      });
    }

    // 手动改 X/Y/Z → 清空粘贴框，避免"粘贴框显示 A、实际传 B"的错觉
    ['tp-x', 'tp-y', 'tp-z'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => {
          this.clearPasteInput();
        });
      }
    });

    // 使用当前位置按钮
    const useCurrentPosBtn = document.getElementById('use-current-pos-btn');
    if (useCurrentPosBtn) {
      useCurrentPosBtn.addEventListener('click', () => {
        this.useCurrentPosForCoord();
      });
    }

    // 坐标传送按钮
    const teleportCoordBtn = document.getElementById('teleport-coord-btn');
    if (teleportCoordBtn) {
      teleportCoordBtn.addEventListener('click', () => {
        this.teleportToCoord();
      });
    }
  },

  /**
   * 使用玩家当前位置
   */
  useCurrentPosition() {
    if (!player) {
      PortalLocale.system(PortalLocale.t('无法获取玩家位置', 'Player position unavailable.'));
      return;
    }

    const pos = player.position;
    document.getElementById('portal-source-x').value = Math.round(pos.x * 10) / 10;
    document.getElementById('portal-source-y').value = Math.round(pos.y * 10) / 10;
    document.getElementById('portal-source-z').value = Math.round(pos.z * 10) / 10;

    PortalLocale.system(PortalLocale.t('✅ 已使用当前位置', '✅ Using your current position.'));
  },

  /**
   * 加载传送门列表
   */
  async loadPortalsList(cached) {
    const listContainer = document.getElementById('portals-list');
    if (!listContainer) return;

    try {
      listContainer.innerHTML = '<div style="text-align: center; padding: 10px; color: #888;">' + PortalLocale.t('加载中...', 'Loading…') + '</div>';

      const portals = cached || await API.get('/portal');
      this.portals = portals;
      
      const visiblePortals = portals.filter((p) => p.show_in_list !== false);

      if (visiblePortals.length === 0) {
        listContainer.innerHTML = '<div style="text-align: center; padding: 10px; color: #888;">' + PortalLocale.t('暂无传送门', 'No portals yet') + '</div>';
        return;
      }

      let html = '';
      visiblePortals.forEach((portal) => {
        const isRemote = portal.portal_type === 'remote';
        const typeColor = isRemote ? '#ff00ff' : '#00ffff';
        const isScene = portal.portal_type === 'scene';
        const typeText = isScene ? PortalLocale.t('场景', 'Scene') : isRemote ? PortalLocale.t('跨服', 'Cross-world') : PortalLocale.t('本地', 'Local');
        const sx = Math.round(portal.source_position.x);
        const sy = Math.round(portal.source_position.y);
        const sz = Math.round(portal.source_position.z);
        // 跨服门可以为 NULL（出生点模式），本地门必有坐标 —— 直接读 .x 会抛异常
        const tp = portal.target_position;
        const tx = tp ? Math.round(tp.x) : null;
        const ty = tp ? Math.round(tp.y) : null;
        const tz = tp ? Math.round(tp.z) : null;
        const esc = PortalLocale.escape;
        const name = esc(PortalLocale.field(portal));
        const description = esc(PortalLocale.field(portal, 'description'));
        // 跨服门不显示坐标，显示目标世界名 + 落点方式；跨服门恒为单向
        const targetText = isScene ? esc(portal.target_scene_slug || '—') : isRemote
          ? `${esc(portal.target_world_name || portal.target_world_url || PortalLocale.t('远程世界', 'Remote world'))}${tp ? ` @ (${tx},${ty},${tz})` : PortalLocale.t('（出生点）', ' (spawn)')}`
          : `(${tx},${ty},${tz})`;
        const tags = [
          !isRemote && !isScene && portal.is_bidirectional ? PortalLocale.t('🔄双向', '🔄 Two-way') : PortalLocale.t('➡️单向', '➡️ One-way'),
          portal.cooldown_seconds > 0 ? `⏱️${portal.cooldown_seconds}s` : '',
          portal.required_level > 1 ? `Lv.${portal.required_level}` : ''
        ].filter(Boolean).join(' ');

        html += `
          <div style="
            background: rgba(0, 0, 0, 0.5);
            border: 2px solid ${typeColor};
            border-radius: 6px;
            padding: 8px 12px;
            font-size: 12px;
            font-family: 'Courier New', monospace;
          ">
            <!-- 第1行：名称 + 信息 + 状态 + 传送按钮 -->
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; flex-wrap: wrap; gap: 6px;">
              <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; min-width: min(145px,100%); flex: 1; overflow-wrap:anywhere;">
                <span style="font-weight: bold; color: ${typeColor};">🌀 ${name}</span>
                <span style="color: #aaa; font-size: 11px;">${typeText} | ${esc(portal.creator_name || PortalLocale.t('系统', 'System'))}</span>
                ${description ? `<span style="color:#bbb;font-size:12px;flex-basis:100%;">${description}</span>` : ''}
              </div>
              <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                <span style="
                  background: ${portal.is_active ? '#00ff00' : '#ff0000'};
                  color: #000;
                  padding: 2px 8px;
                  border-radius: 10px;
                  font-size: 10px;
                  font-weight: bold;
                ">${portal.is_active ? PortalLocale.t('✅激活', '✅ Active') : PortalLocale.t('❌禁用', '❌ Disabled')}</span>
                <button onclick="PortalManager.teleportToPortal('${portal.id}')" style="
                  padding: 5px 14px;
                  background: #006666;
                  color: #00ffff;
                  border: 1px solid #00ffff;
                  border-radius: 5px;
                  cursor: pointer;
                  font-size: 12px;
                  font-weight: bold;
                  white-space: nowrap;
                ">${PortalLocale.t('📍 传送', '📍 Teleport')}</button>
              </div>
            </div>
            <!-- 第2行：源位置 → 目标位置 + 属性标签 -->
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
              <div style="color: #ccc; font-size: 12px;">
                <span style="color: #888;">${PortalLocale.t('源', 'From')}</span> <span style="color: #00ff00;">(${sx},${sy},${sz})</span>
                <span style="color: #555; margin: 0 6px;">→</span>
                <span style="color: #888;">${PortalLocale.t('目标', 'To')}</span> <span style="color: #00ffff;">${targetText}</span>
              </div>
              <div style="color: #888; font-size: 11px; white-space: nowrap;">
                ${tags}
              </div>
            </div>
          </div>
        `;
      });

      listContainer.style.display = 'grid';
      listContainer.style.gridTemplateColumns = window.innerWidth <= 640 ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))';
      listContainer.style.gap = '6px';
      listContainer.innerHTML = html;
    } catch (error) {
      console.error('❌ 加载传送门列表失败:', error);
      listContainer.innerHTML = '<div style="text-align: center; padding: 10px; color: #ff0000;">' + PortalLocale.t('加载失败', 'Could not load') + '</div>';
    }
  },

  /**
   * 加载已上传作品（AI 作品接入）列表：点「传送」直接跳到 /play/<slug>
   */
  async loadScenesList(cached) {
    const box = document.getElementById('scenes-portal-list');
    if (!box) return;
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
    try {
      box.innerHTML = '<div style="text-align: center; padding: 10px; color: #888;">' + PortalLocale.t('加载中...', 'Loading…') + '</div>';
      const scenes = cached || (await fetch('/api/scene/list').then((r) => r.json())).scenes || [];
      this.scenes = scenes;
      if (!scenes.length) {
        box.innerHTML = '<div style="text-align: center; padding: 10px; color: #888;">' + PortalLocale.t('暂无已上传的作品', 'No creations yet') + '</div>';
        return;
      }
      let html = '';
      scenes.forEach((sc) => {
        html += `
          <div style="
            background: rgba(0, 0, 0, 0.5);
            border: 2px solid #00ffff;
            border-radius: 6px;
            padding: 8px 12px;
            font-size: 12px;
            font-family: 'Courier New', monospace;
          ">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; flex-wrap: wrap; gap: 6px;">
              <div style="display:flex;align-items:center;gap:4px 10px;min-width:min(145px,100%);flex:1;flex-wrap:wrap;overflow-wrap:anywhere;">
                <span style="font-weight:bold;color:#00ffff;">🎮 ${esc(PortalLocale.scene(sc.name))}</span>
                <span style="color:#aaa;font-size:11px;">${PortalLocale.t('作品 | AI 接入', 'AI creation')}</span>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                <span style="
                  background: #00ff00;
                  color: #000;
                  padding: 2px 8px;
                  border-radius: 10px;
                  font-size: 10px;
                  font-weight: bold;
                ">${PortalLocale.t('✅可进入', '✅ Open')}</span>
                <button onclick="PortalManager.teleportToScene('${esc(sc.slug)}')" style="
                  padding: 5px 14px;
                  background: #006666;
                  color: #00ffff;
                  border: 1px solid #00ffff;
                  border-radius: 5px;
                  cursor: pointer;
                  font-size: 12px;
                  font-weight: bold;
                  white-space: nowrap;
                ">${PortalLocale.t('📍 传送', '📍 Teleport')}</button>
              </div>
            </div>
            <div style="color: #ccc; font-size: 12px;">
              <span style="color: #888;">${PortalLocale.t('地址', 'Address')}</span> <span style="color: #00ffff;">/play/${esc(sc.slug)}</span>
            </div>
          </div>
        `;
      });
      box.style.display = 'grid';
      box.style.gridTemplateColumns = window.innerWidth <= 640 ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))';
      box.style.gap = '6px';
      box.innerHTML = html;
    } catch (e) {
      console.error('[PortalManager] 加载已上传作品失败:', e);
      box.innerHTML = '<div style="text-align: center; padding: 10px; color: #ff0000;">' + PortalLocale.t('加载失败', 'Could not load') + '</div>';
    }
  },

  /**
   * 传送到已上传作品（/play/<slug>）
   */
  teleportToScene(slug) {
    if (!slug) return;
    this.hide();
    window.location.href = '/play/' + encodeURIComponent(String(slug));
  },

  /**
   * 创建传送门
   */
  async createPortal() {
    try {
      const portalData = {
        name: document.getElementById('portal-name').value,
        description: document.getElementById('portal-description').value,
        source_position: {
          x: parseFloat(document.getElementById('portal-source-x').value),
          y: parseFloat(document.getElementById('portal-source-y').value),
          z: parseFloat(document.getElementById('portal-source-z').value),
        },
        target_position: {
          x: parseFloat(document.getElementById('portal-target-x').value),
          y: parseFloat(document.getElementById('portal-target-y').value),
          z: parseFloat(document.getElementById('portal-target-z').value),
        },
        portal_type: document.getElementById('portal-type').value,
        is_bidirectional: document.getElementById('portal-bidirectional').checked,
        cooldown_seconds: parseInt(document.getElementById('portal-cooldown').value),
      };

      console.log('🌀 创建传送门:', portalData);

      const response = await API.post('/portal/create', portalData);

      if (response.portal) {
        PortalLocale.system(`✨ ${PortalLocale.t('传送门创建成功: ', 'Portal created: ')}${PortalLocale.field(response.portal)}`);
        
        // 在3D世界中添加传送门
        if (gameWorld) {
          gameWorld.addPortal(
            response.portal.id,
            response.portal.name,
            response.portal.source_position,
            response.portal.target_position,
            response.portal.portal_type, response.portal.target_world_url, response.portal.target_world_name,
            response.portal.target_scene_slug, response.portal.translations
          );
        }

        // 重置表单
        document.getElementById('create-portal-form').reset();
        
        // 重新加载列表
        this.loadPortalsList();

        // 广播传送门创建事件
        if (WSClient.isConnected()) {
          WSClient.send({
            type: 'PORTAL_CREATE',
            payload: {
              portalId: response.portal.id,
              name: response.portal.name,
              sourcePosition: response.portal.source_position,
              targetPosition: response.portal.target_position,
              portalType: response.portal.portal_type,
            },
          });
        }
      }
    } catch (error) {
      console.error('❌ 创建传送门失败:', error);
      PortalLocale.system(`${PortalLocale.t('创建传送门失败: ', 'Could not create portal: ')}${PortalLocale.error(error.message)}`);
      alert(`${PortalLocale.t('创建传送门失败: ', 'Could not create portal: ')}${PortalLocale.error(error.message)}`);
    }
  },

  /**
   * 传送到传送门位置
   */
  async teleportToPortal(portalId) {
    try {
      console.log('🌀 开始传送，传送门ID:', portalId);
      console.log('角色ID:', GAME_STATE.characterId);
      
      // 检查是否为游客
      if (GAME_STATE && GAME_STATE.isGuest) {
        if (!GAME_STATE.allowGuestTeleport) {
          PortalLocale.system(PortalLocale.t('⚠️ 游客模式无法使用传送功能，请注册后使用', '⚠️ Register or sign in to use portals.'));
          alert(PortalLocale.t('⚠️ 游客模式无法使用传送功能\n\n请注册账号后使用传送门', '⚠️ Register or sign in to use portals.'));
          return;
        }
        // 【2026-12-26】后台已开启「允许游客传送」：按门类型分流，不碰需登录的 /portal/use 与联邦令牌
        if (!player) {
          PortalLocale.system(PortalLocale.t('无法获取玩家对象', 'Player unavailable.'));
          return;
        }
        let portalInfo = null;
        try {
          portalInfo = await API.get('/portal/' + encodeURIComponent(String(portalId)));
        } catch (e) {
          console.warn('[Portal] 游客查询门类型失败:', e && e.message);
        }
        if (portalInfo && portalInfo.portal_type === 'remote') {
          if (portalInfo.target_world_url) {
            PortalLocale.system(`🌍 ${PortalLocale.t('正在进入：', 'Entering ')}${portalInfo.target_world_name || portalInfo.target_world_url}`);
            window.location.href = portalInfo.target_world_url;
          } else {
            PortalLocale.system(PortalLocale.t('⚠️ 目标世界未配置', '⚠️ No destination world is set.'));
          }
          this.hide();
          return;
        }
        if (portalInfo && portalInfo.portal_type === 'scene') {
          if (!portalInfo.target_scene_slug) {
            PortalLocale.system(PortalLocale.t('⚠️ 这个场景门还没绑定作品', '⚠️ No scene is linked to this portal.'));
            return;
          }
          return this.teleportToScene(portalInfo.target_scene_slug);
        }
        // 本地门：前端直接读 target_position 瞬移
        let targetPos = portalInfo ? portalInfo.target_position : null;
        if (typeof targetPos === 'string') {
          try { targetPos = JSON.parse(targetPos); } catch (_) {}
        }
        if (targetPos && [targetPos.x, targetPos.y, targetPos.z].every((v) => Number.isFinite(Number(v)))) {
          player.position.set(Number(targetPos.x), Number(targetPos.y), Number(targetPos.z));
          if (gameWorld) gameWorld.createTeleportEffect(player.position);
          PortalLocale.system(PortalLocale.t('✨ 传送成功！', '✨ Teleport complete!'));
          this.hide();
        } else {
          PortalLocale.system(PortalLocale.t('传送失败：没有目标位置', 'Teleport failed. No destination is set.'));
          alert(PortalLocale.t('传送失败：没有目标位置', 'Teleport failed. No destination is set.'));
        }
        return;
      }
      
      if (!player) {
        console.error('❌ 玩家对象不存在');
        PortalLocale.system(PortalLocale.t('无法获取玩家对象', 'Player unavailable.'));
        alert(PortalLocale.t('无法获取玩家对象', 'Player unavailable.'));
        return;
      }

      if (!GAME_STATE.characterId) {
        console.error('❌ 角色ID不存在');
        PortalLocale.system(PortalLocale.t('角色ID不存在，请重新登录', 'Character unavailable. Please sign in again.'));
        alert(PortalLocale.t('角色ID不存在，请重新登录', 'Character unavailable. Please sign in again.'));
        return;
      }

      // 先查门类型：非本地门必须走各自的跳转，不能走 /portal/use 的本地坐标传送
      //   - remote 跨服门：走联邦 token（/federation/teleport/generate）
      //   - scene 场景门：跳 /play/<slug>（target_position 恒为 NULL，/portal/use 必报「没有目标位置」）
      // （/portal/use 会写 portal_logs，再调 generate 会误判冷却；故这两类直接分流，不碰 /portal/use）
      let portalInfo = null;
      try {
        portalInfo = await API.get('/portal/' + encodeURIComponent(String(portalId)));
      } catch (e) {
        console.warn('[Portal] 查询门类型失败，按本地门处理:', e && e.message);
      }
      if (portalInfo && portalInfo.portal_type === 'remote') {
        return await this.teleportToRemotePortal(portalId, portalInfo);
      }
      if (portalInfo && portalInfo.portal_type === 'scene') {
        if (!portalInfo.target_scene_slug) {
          PortalLocale.system(PortalLocale.t('⚠️ 这个场景门还没绑定作品', '⚠️ No scene is linked to this portal.'));
          alert(PortalLocale.t('⚠️ 这个场景门还没绑定作品', '⚠️ No scene is linked to this portal.'));
          return;
        }
        return this.teleportToScene(portalInfo.target_scene_slug);
      }

      console.log('正在调用传送门API...');
      const response = await API.post('/portal/use', {
        portal_id: portalId,
        character_id: GAME_STATE.characterId,
      });

      console.log('✅ API响应:', response);

      if (response.target_position) {
        // 确保 target_position 是对象而不是字符串
        let targetPos = response.target_position;
        if (typeof targetPos === 'string') {
          targetPos = JSON.parse(targetPos);
        }

        console.log('目标位置:', targetPos);
        
        player.position.set(targetPos.x, targetPos.y, targetPos.z);
        
        // 创建传送特效
        if (gameWorld) {
          gameWorld.createTeleportEffect(player.position);
        }

        PortalLocale.system(PortalLocale.t('✨ 传送成功！', '✨ Teleport complete!'));
        this.hide();
      } else {
        console.error('❌ 响应中没有目标位置');
        PortalLocale.system(PortalLocale.t('传送失败：没有目标位置', 'Teleport failed. No destination is set.'));
        alert(PortalLocale.t('传送失败：没有目标位置', 'Teleport failed. No destination is set.'));
      }
    } catch (error) {
      console.error('❌ 传送失败，详细错误:', error);
      const errorMsg = error.message || error.toString();
      PortalLocale.system(`${PortalLocale.t('传送失败: ', 'Teleport failed: ')}${PortalLocale.error(errorMsg)}`);
      alert(`${PortalLocale.t('传送失败: ', 'Teleport failed: ')}${PortalLocale.error(errorMsg)}`);
    }
  },

  /**
   * 跨服传送门（remote）：走联邦 token 跳转，与世界内走近门（player.js）共用同一实现。
   * 坐标 / 等级 / 冷却全部由服务端按 portalId 从库里取，前端不参与。
   */
  async teleportToRemotePortal(portalId, portalInfo) {
    const targetName = portalInfo.target_world_name || portalInfo.target_world_url || PortalLocale.t('远程世界', 'Remote world');
    PortalLocale.system(`${PortalLocale.t('正在传送到 ', 'Teleporting to ')}${targetName}…`);
    let fed = null;
    try {
      fed = await API.post('/federation/teleport/generate', {
        portalId,
        context: (window.FederationPayload && typeof window.FederationPayload.buildContext === 'function')
          ? window.FederationPayload.buildContext(null)
          : undefined
      });
    } catch (err) {
      const msg = err && err.message ? err.message : PortalLocale.t('无法生成传送凭证', 'Unable to create a teleport pass.');
      PortalLocale.system(`⚠️ ${PortalLocale.error(msg)}`);
      alert(`⚠️ ${PortalLocale.error(msg)}`);
      return;
    }
    if (!fed || !fed.success || !fed.teleportToken || !fed.targetUrl) {
      PortalLocale.system(PortalLocale.t('⚠️ 传送凭证生成失败，请稍后再试', '⚠️ Unable to create a teleport pass. Try again later.'));
      return;
    }
    try {
      const u = new URL(fed.targetUrl);
      u.searchParams.set('teleport', 'true');
      u.searchParams.set('token', fed.teleportToken);
      PortalLocale.system(`🌍 ${PortalLocale.t('正在进入：', 'Entering ')}${fed.targetWorldName || targetName}`);
      window.location.href = u.toString();
    } catch (e) {
      console.error('[Portal] 目标地址非法:', fed.targetUrl, e);
      PortalLocale.system(`⚠️ ${PortalLocale.t('目标世界地址无效：', 'Invalid world address: ')}${fed.targetUrl}`);
    }
  },

  /**
   * 切换传送门状态
   */
  async togglePortal(portalId, isActive) {
    try {
      await API.put(`/portal/${portalId}`, { is_active: isActive });
      PortalLocale.system(isActive ? PortalLocale.t('传送门已启用', 'Portal enabled') : PortalLocale.t('传送门已禁用', 'Portal disabled'));
      this.loadPortalsList();
    } catch (error) {
      console.error('❌ 切换传送门状态失败:', error);
      alert(`${PortalLocale.t('操作失败: ', 'Action failed: ')}${PortalLocale.error(error.message)}`);
    }
  },

  /**
   * 删除传送门
   */
  async deletePortal(portalId) {
    if (!confirm(PortalLocale.t('确定要删除这个传送门吗？此操作不可恢复。', 'Delete this portal? This cannot be undone.'))) {
      return;
    }

    try {
      await API.delete(`/portal/${portalId}`);
      
      // 从3D世界中移除
      if (gameWorld) {
        gameWorld.removePortal(portalId);
      }

      PortalLocale.system(PortalLocale.t('✅ 传送门已删除', '✅ Portal deleted.'));
      this.loadPortalsList();
    } catch (error) {
      console.error('❌ 删除传送门失败:', error);
      alert(`${PortalLocale.t('删除失败: ', 'Could not delete portal: ')}${PortalLocale.error(error.message)}`);
    }
  },

  /**
   * 解析坐标字符串，支持多种格式:
   *   "X:8.2 Y:1.5 Z:34.7"
   *   "8.2, 1.5, 34.7"
   *   "x=8.2 y=1.5 z=34.7"
   * 返回 { x, y, z } 或 null
   */
  parseCoordString(str) {
    if (!str || !str.trim()) return null;

    // 格式1: X:8.2 Y:1.5 Z:34.7（不区分大小写）
    const match1 = str.match(/[xX]\s*[:=]\s*(-?\d+\.?\d*)\s*[,;\s]*\s*[yY]\s*[:=]\s*(-?\d+\.?\d*)\s*[,;\s]*\s*[zZ]\s*[:=]\s*(-?\d+\.?\d*)/);
    if (match1) {
      return {
        x: parseFloat(match1[1]),
        y: parseFloat(match1[2]),
        z: parseFloat(match1[3])
      };
    }

    // 格式2: 8.2, 1.5, 34.7
    const match2 = str.match(/^(-?\d+\.?\d*)\s*[,，\s]\s*(-?\d+\.?\d*)\s*[,，\s]\s*(-?\d+\.?\d*)$/);
    if (match2) {
      return {
        x: parseFloat(match2[1]),
        y: parseFloat(match2[2]),
        z: parseFloat(match2[3])
      };
    }

    return null;
  },

  /**
   * 清空粘贴框与解析提示（手改 X/Y/Z 或"使用当前位置"时调用）
   */
  clearPasteInput() {
    const input = document.getElementById('coord-input');
    if (input && input.value) input.value = '';
    const preview = document.getElementById('coord-preview');
    if (preview) preview.style.display = 'none';
  },

  /**
   * 坐标输入框实时预览：解析成功即刻写入 X/Y/Z 三框
   */
  updateCoordPreview() {
    const input = document.getElementById('coord-input');
    const preview = document.getElementById('coord-preview');

    if (!input || !preview) return;

    const coord = this.parseCoordString(input.value);

    if (coord) {
      // 同步到右侧三个数字框（真正参与传送的是它们）
      const xInput = document.getElementById('tp-x');
      const yInput = document.getElementById('tp-y');
      const zInput = document.getElementById('tp-z');
      if (xInput) xInput.value = coord.x;
      if (yInput) yInput.value = coord.y;
      if (zInput) zInput.value = coord.z;

      preview.style.display = 'block';
      preview.textContent = PortalLocale.t('✅ 已填入右侧: X=', '✅ Filled in X=') + coord.x + ' Y=' + coord.y + ' Z=' + coord.z;
      preview.style.borderColor = '#00ff00';
      preview.style.background = 'rgba(0, 255, 0, 0.1)';
    } else if (input.value.trim()) {
      preview.style.display = 'block';
      preview.textContent = PortalLocale.t('⚠️ 无法解析坐标，请检查格式', '⚠️ Check the coordinate format.');
      preview.style.borderColor = '#ffaa00';
      preview.style.background = 'rgba(255, 170, 0, 0.1)';
    } else {
      preview.style.display = 'none';
    }
  },

  /**
   * 从右侧 X/Y/Z 三个数字框读取最终坐标（唯一真值来源）
   */
  getFinalCoord() {
    const xInput = document.getElementById('tp-x');
    const yInput = document.getElementById('tp-y');
    const zInput = document.getElementById('tp-z');

    if (!xInput || !yInput || !zInput) return null;

    const x = parseFloat(xInput.value);
    const y = parseFloat(yInput.value);
    const z = parseFloat(zInput.value);

    if (isNaN(x) || isNaN(y) || isNaN(z)) return null;

    return { x, y, z };
  },

  /**
   * 使用玩家当前位置填充坐标输入框
   */
  useCurrentPosForCoord() {
    if (!player) {
      PortalLocale.system(PortalLocale.t('无法获取玩家位置', 'Player position unavailable.'));
      return;
    }

    const pos = player.position;
    document.getElementById('tp-x').value = Math.round(pos.x * 10) / 10;
    document.getElementById('tp-y').value = Math.round(pos.y * 10) / 10;
    document.getElementById('tp-z').value = Math.round(pos.z * 10) / 10;

    // 粘贴框里的旧文本会和三框显示不一致，一并清掉
    this.clearPasteInput();

    PortalLocale.system(PortalLocale.t('✅ 已填入当前位置', '✅ Current position filled in.'));
  },

  /**
   * 执行坐标传送
   */
  teleportToCoord() {
    // 检查是否为游客
    if (GAME_STATE && GAME_STATE.isGuest && !GAME_STATE.allowGuestTeleport) {
      PortalLocale.system(PortalLocale.t('⚠️ 游客模式无法使用坐标传送功能，请注册后使用', '⚠️ Register or sign in to teleport to coordinates.'));
      alert(PortalLocale.t('⚠️ 游客模式无法使用坐标传送功能\n\n请注册账号后使用传送功能', '⚠️ Register or sign in to teleport to coordinates.'));
      return;
    }
    
    const coord = this.getFinalCoord();

    if (!coord) {
      // 区分"没填完"和"填了非法值"，否则用户只看到一句笼统提示，不知道错在哪
      const empty = ['tp-x', 'tp-y', 'tp-z'].some((id) => {
        const el = document.getElementById(id);
        return !el || String(el.value).trim() === '';
      });
      UI.addChatMessage(
        PortalLocale.t('系统', 'System'),
        empty
          ? PortalLocale.t('⚠️ 请填完整的 X / Y / Z（也可在上方粘贴整段坐标自动填入）', '⚠️ Enter X, Y and Z or paste the full coordinates above.')
          : PortalLocale.t('⚠️ 坐标格式不正确，请检查 X / Y / Z', '⚠️ Check that X, Y and Z are numbers.')
      );
      return;
    }

    if (!player) {
      PortalLocale.system(PortalLocale.t('无法获取玩家对象', 'Player unavailable.'));
      return;
    }

    console.log('🚀 坐标传送: X=' + coord.x + ' Y=' + coord.y + ' Z=' + coord.z);
    player.position.set(coord.x, coord.y, coord.z);

    // 创建传送特效
    if (gameWorld) {
      gameWorld.createTeleportEffect(player.position);
    }

    PortalLocale.system(PortalLocale.t('✨ 已传送到 X=', '✨ Teleported to X=') + coord.x + ' Y=' + coord.y + ' Z=' + coord.z);
    this.hide();
  },
};

// 页面加载完成后初始化
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    PortalManager.init();
  });
} else {
  PortalManager.init();
}
