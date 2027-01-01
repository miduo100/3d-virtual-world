      // 骨骼映射相关变量
      let currentBoneMapping = {}; // 存储当前映射关系
      let draggedBone = null; // 当前拖拽的骨骼
      let standardBones = []; // 标准骨骼列表
      let animationBones = []; // 动画骨骼列表

      // 标准骨骼定义（从 bone-platforms-config.js 获取，若未加载则使用默认值）
      const STANDARD_BONES = (typeof window.STANDARD_BONES !== 'undefined') 
        ? window.STANDARD_BONES 
        : ['root', 'hip', 'spine', 'chest', 'neck', 'head',
           'leftShoulder', 'leftArm', 'leftForearm', 'leftHand',
           'rightShoulder', 'rightArm', 'rightForearm', 'rightHand',
           'leftHip', 'leftLeg', 'leftCalf', 'leftFoot',
           'rightHip', 'rightLeg', 'rightCalf', 'rightFoot'];

      // 计算Levenshtein距离（用于模糊匹配）
      function levenshteinDistance(str1, str2) {
        const m = str1.length;
        const n = str2.length;
        const dp = Array(m + 1).fill().map(() => Array(n + 1).fill(0));

        for (let i = 0; i <= m; i++) dp[i][0] = i;
        for (let j = 0; j <= n; j++) dp[0][j] = j;

        for (let i = 1; i <= m; i++) {
          for (let j = 1; j <= n; j++) {
            const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(
              dp[i - 1][j] + 1,    // 删除
              dp[i][j - 1] + 1,    // 插入
              dp[i - 1][j - 1] + cost // 替换
            );
          }
        }
        return dp[m][n];
      }

      // 自动骨骼匹配
      function autoMatchBones(standardBonesList, animationBonesList) {
        const mapping = {};
        const usedAnimationBones = new Set();

        // 对每个标准骨骼，找到最相似的动画骨骼
        standardBonesList.forEach(standardBone => {
          let bestMatch = null;
          let bestDistance = Infinity;

          animationBonesList.forEach(animationBone => {
            if (usedAnimationBones.has(animationBone)) return;

            const distance = levenshteinDistance(standardBone.toLowerCase(), animationBone.toLowerCase());
            if (distance < bestDistance) {
              bestDistance = distance;
              bestMatch = animationBone;
            }
          });

          if (bestMatch && bestDistance < 3) { // 阈值设为3，距离小于3认为匹配
            mapping[standardBone] = bestMatch;
            usedAnimationBones.add(bestMatch);
          }
        });

        return mapping;
      }

      // 打开骨骼映射模态框
      function openBoneMappingModal(standardBonesList, animationBonesList, existingMapping) {
        standardBones = standardBonesList || STANDARD_BONES;
        animationBones = animationBonesList || [];
        currentBoneMapping = existingMapping || {};

        // 尝试自动匹配
        if (Object.keys(currentBoneMapping).length === 0) {
          const autoMapping = autoMatchBones(standardBones, animationBones);
          if (Object.keys(autoMapping).length > 0) {
            currentBoneMapping = autoMapping;
          }
        }

        populateBoneLists();
        updateBoneMappings();
        document.getElementById('bone-mapping-modal').classList.add('active');
      }

      // 关闭骨骼映射模态框
      function closeBoneMappingModal() {
        document.getElementById('bone-mapping-modal').classList.remove('active');
        currentBoneMapping = {};
        draggedBone = null;
        standardBones = [];
        animationBones = [];
      }

      // 填充骨骼列表
      function populateBoneLists() {
        const standardContainer = document.getElementById('standard-bones');
        const animationContainer = document.getElementById('animation-bones');

        // 清空容器
        standardContainer.innerHTML = '';
        animationContainer.innerHTML = '';

        // 填充标准骨骼
        standardBones.forEach(bone => {
          const boneElement = document.createElement('div');
          boneElement.style.cssText = `
            padding:8px 12px;
            background:rgba(0,0,0,0.3);
            border:1px solid var(--border);
            border-radius:6px;
            cursor:pointer;
            transition:all 0.2s;
            position:relative;
          `;
          boneElement.innerHTML = `
            <div style="font-size:12px;font-weight:600;color:var(--green)">${bone}</div>
            ${currentBoneMapping[bone] ? `<div style="font-size:10px;color:var(--muted)">映射: ${currentBoneMapping[bone]}</div>` : ''}
          `;
          boneElement.dataset.boneName = bone;
          boneElement.addEventListener('dragover', function(e) {
            e.preventDefault();
            this.style.background = 'rgba(0,255,0,0.1)';
          });
          boneElement.addEventListener('dragleave', function() {
            this.style.background = 'rgba(0,0,0,0.3)';
          });
          boneElement.addEventListener('drop', function(e) {
            e.preventDefault();
            this.style.background = 'rgba(0,0,0,0.3)';
            if (draggedBone) {
              currentBoneMapping[bone] = draggedBone;
              updateBoneMappings();
              populateBoneLists(); // 重新填充列表以显示映射
            }
          });
          standardContainer.appendChild(boneElement);
        });

        // 填充动画骨骼
        animationBones.forEach(bone => {
          const boneElement = document.createElement('div');
          boneElement.style.cssText = `
            padding:8px 12px;
            background:rgba(0,0,0,0.3);
            border:1px solid var(--border);
            border-radius:6px;
            cursor:grab;
            transition:all 0.2s;
          `;
          boneElement.innerHTML = `
            <div style="font-size:12px;font-weight:600;color:var(--orange)">${bone}</div>
          `;
          boneElement.dataset.boneName = bone;
          boneElement.draggable = true;
          boneElement.addEventListener('dragstart', function(e) {
            e.dataTransfer.setData('text/plain', bone);
            draggedBone = bone;
            this.style.cursor = 'grabbing';
          });
          boneElement.addEventListener('dragend', function() {
            this.style.cursor = 'grab';
            draggedBone = null;
          });
          animationContainer.appendChild(boneElement);
        });
      }

      // 更新映射关系显示
      function updateBoneMappings() {
        const mappingsContainer = document.getElementById('bone-mappings');
        mappingsContainer.innerHTML = '';

        if (Object.keys(currentBoneMapping).length === 0) {
          mappingsContainer.innerHTML = '<div style="color:var(--muted)">暂无映射关系</div>';
          return;
        }

        Object.entries(currentBoneMapping).forEach(([standardBone, animationBone]) => {
          const mappingElement = document.createElement('div');
          mappingElement.style.cssText = `
            padding:6px 10px;
            background:rgba(0,0,0,0.3);
            border-radius:4px;
            margin-bottom:4px;
            display:flex;
            justify-content:space-between;
            align-items:center;
          `;
          mappingElement.innerHTML = `
            <div>
              <span style="color:var(--green)">${standardBone}</span>
              <span style="color:var(--muted);margin:0 8px">→</span>
              <span style="color:var(--orange)">${animationBone}</span>
            </div>
            <button onclick="removeBoneMapping('${standardBone}')" style="
              background:none;
              border:none;
              color:var(--red);
              cursor:pointer;
              font-size:14px;
            ">×</button>
          `;
          mappingsContainer.appendChild(mappingElement);
        });
      }

      // 移除映射关系
      function removeBoneMapping(standardBone) {
        delete currentBoneMapping[standardBone];
        updateBoneMappings();
        populateBoneLists();
      }

      // 保存映射关系
      async function saveBoneMapping() {
        if (!_currentTmplId) {
          showToast('请先保存模板基本信息', 'error');
          return;
        }
        
        const token = localStorage.getItem('adminToken');
        try {
          const r = await fetch(`/api/character-templates/${_currentTmplId}/bone-mapping`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ bone_mapping: currentBoneMapping })
          });
          const data = await r.json();
          if (data.success) {
            showToast('骨骼映射已保存');
            closeBoneMappingModal();
          } else {
            showToast('保存失败: ' + (data.error || '未知错误'), 'error');
          }
        } catch(e) {
          showToast('保存失败: ' + e.message, 'error');
        }
      }

      // 检查是否需要骨骼映射
      function checkBoneMapping(animationBonesList) {
        if (!_currentTmplId) return false;
        
        // 检查是否存在现有映射
        if (_tmplAnimData && _tmplAnimData.bone_mapping) {
          return false; // 已有映射，不需要重新映射
        }
        
        // 尝试自动匹配
        const autoMapping = autoMatchBones(STANDARD_BONES, animationBonesList);
        const matchRate = Object.keys(autoMapping).length / STANDARD_BONES.length;
        
        // 如果匹配率低于80%，需要手动映射
        return matchRate < 0.8;
      }
