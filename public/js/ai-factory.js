/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * AI动作工厂 - 主逻辑
 * 负责角色管理、动作配置、批量生成控制
 */

// ===== 全局状态 =====
const AppState = {
    currentCharacter: null,       // 当前选中的角色
    characters: [],               // 角色列表
    motionConfigs: {},            // 当前角色的动作配置 { motionKey: { enabled, prompt, duration, ... } }
    characterMotions: {},         // 当前角色的已有动作数据
    batchGenerator: null,         // 批量生成器实例
    isGenerating: false,          // 是否正在生成
    isPaused: false,              // 是否暂停
    settings: {
        defaultFps: 30,
        defaultTpose: 'fbx',
        genInterval: 1,
        secretId: '',
        secretKey: ''
    }
};

// ===== 初始化 =====
document.addEventListener('DOMContentLoaded', () => {
    // 加载设置
    loadSettings();
    
    // 加载角色列表
    loadCharacters();
    
    // 绑定面板切换
    bindPanelTabs();
    
    // 更新统计
    updateStats();
});

// ===== 面板切换 =====
function bindPanelTabs() {
    document.querySelectorAll('.panel-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            const tabName = tab.dataset.tab;
            
            // 更新tab样式
            document.querySelectorAll('.panel-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            
            // 隐藏所有面板
            const emptyState = document.getElementById('empty-state');
            const motionCategories = document.getElementById('motion-categories');
            const settingsPanel = document.getElementById('settings-panel');
            
            if (emptyState) emptyState.style.display = 'none';
            if (motionCategories) motionCategories.style.display = 'none';
            if (settingsPanel) settingsPanel.style.display = 'none';
            
            // 显示对应的面板
            if (tabName === 'motions') {
                // 判断是否显示empty-state还是motion-categories
                if (AppState.currentCharacter && document.querySelector('.motion-item')) {
                    if (motionCategories) motionCategories.style.display = 'block';
                } else if (emptyState) {
                    emptyState.style.display = 'block';
                }
            } else if (tabName === 'settings') {
                if (settingsPanel) settingsPanel.style.display = 'block';
            }
        });
    });
}

// ===== 角色管理 =====

/**
 * 加载角色列表 - 从后台角色模板库获取
 */
async function loadCharacters() {
    try {
        console.log('[AI Factory] 正在加载角色模板...');
        const res = await fetch('/api/character-templates');
        console.log('[AI Factory] API响应状态:', res.status);
        const data = await res.json();
        console.log('[AI Factory] API返回数据:', data);
        
        if (!data.templates || data.templates.length === 0) {
            console.log('[AI Factory] 没有找到角色模板');
        }
        
        // 转换为AI工厂格式
        AppState.characters = (data.templates || []).map(template => {
            // 计算动作完成度
            const animFields = [
                'anim_idle_url', 'anim_walk_url', 'anim_run_url', 'anim_jump_url',
                'anim_attack1_url', 'anim_attack2_url', 'anim_attack3_url',
                'anim_hit_url', 'anim_death_url',
                'anim_turn_left_url', 'anim_turn_right_url',
                'anim_attack_stab_url', 'anim_attack_slash_url',
                'anim_attack_swing_url', 'anim_attack_uppercut_url',
                'anim_sheath_url', 'anim_draw_sword_url'
            ];
            
            const doneCount = animFields.filter(f => template[f]).length;
            
            return {
                id: template.id,
                name: template.name,
                emoji: '🎭',
                glbUrl: template.glb_url,
                fbxUrl: null, // FBX不存储在模板中，仅用于AI生成
                motionCount: { total: 17, done: doneCount },
                template: template // 保存完整模板数据
            };
        });
        
        renderCharacterList();
    } catch (err) {
        console.error('加载角色列表失败:', err);
        showToast(adminText("加载角色模板失败", "Could not load character templates"), 'error');
    }
}

/**
 * 渲染角色列表
 */
function displayTemplateName(char) {
    return window.i18n?.content?.('character', char.name) || char.name;
}

function renderCharacterList() {
    const container = document.getElementById('char-list');
    
    if (AppState.characters.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="icon">🎭</div>
                <div class="text">${adminLabel("角色模板库为空", "No character templates")}</div>
                <div style="font-size:11px;color:#666;margin-top:5px;">${adminLabel("点击上方", "Select ")}"${adminLabel("新建模板", "New template")}"${adminLabel("创建", " to get started.")}</div>
            </div>
        `;
        return;
    }
    
    container.innerHTML = AppState.characters.map(char => {
        const progress = char.motionCount.total > 0 
            ? Math.round((char.motionCount.done / char.motionCount.total) * 100) 
            : 0;
        const isSelected = AppState.currentCharacter && AppState.currentCharacter.id === char.id;
        const hasGlb = !!char.glbUrl;
        
        return `
            <div class="char-card ${isSelected ? 'selected' : ''}" 
                 onclick="selectCharacter('${char.id}')">
                <div class="char-card-header">
                    <span class="char-icon">${char.emoji}</span>
                    <div class="char-info">
                        <div class="char-name">${motionHtml(displayTemplateName(char))}</div>
                        <div class="char-files">
                            ${hasGlb 
                                ? ('<span class="has" title="' + adminText("已上传GLB模型", "GLB model uploaded") + '">🟢 ' + adminLabel("模型已就绪", "Model ready") + '</span>') 
                                : ('<span class="missing" title="' + adminText("需要上传GLB模型", "Upload a GLB model") + '">🔴 ' + adminLabel("缺少模型", "Missing model") + '</span>')}
                        </div>
                    </div>
                </div>
                <div class="char-progress">
                    <div class="char-progress-bar" style="width: ${progress}%"></div>
                </div>
                <div style="font-size:10px;color:#888;margin-top:4px;">
                    ${char.motionCount.done}/${char.motionCount.total} ${adminText("动作已完成", " motions complete")}
                </div>
            </div>
        `;
    }).join('');
}

/**
 * 选择角色
 */
async function selectCharacter(charId) {
    const char = AppState.characters.find(c => c.id === charId);
    if (!char) return;
    
    AppState.currentCharacter = char;
    
    // 更新选中状态
    document.querySelectorAll('.char-card').forEach(card => card.classList.remove('selected'));
    if (event && event.currentTarget) {
        event.currentTarget.classList.add('selected');
    }
    
    // 更新预览区
    document.getElementById('preview-char-name').textContent = displayTemplateName(char);
    document.getElementById('preview-char-motions').textContent = 
        `${char.motionCount.done}/${char.motionCount.total} ${adminText("动作已完成", " motions complete")}`;
    
    // 加载角色的动作配置
    loadMotionConfigs(char.id);
    
    // 加载模板详情（获取已有动作状态）
    loadTemplateDetails(char.id);
    
    // 加载模型到3D预览
    if (char.glbUrl) {
        loadCharacterModel(char.glbUrl);
    }
    
    // 显示动作配置区
    showMotionConfig();
    
    showToast(adminText("已选择模板 · ", "Selected template · ") + displayTemplateName(char));
}

/**
 * 显示新建角色弹窗
 */
function showCreateChar() {
    // 重置表单
    document.getElementById('create-char-name').value = '';
    removeCreateGlb();
    removeCreateFbx();
    
    // 初始化平台选择器（增加调试+防御性检查）
    var platformContainer = document.getElementById('platform-selector-container');
    if (platformContainer && typeof PlatformSelector !== 'undefined') {
        // 🔍 调试日志：确认全局变量是否存在
        console.log('[Debug] window.SUPPORTED_PLATFORMS 类型:', typeof window.SUPPORTED_PLATFORMS);
        console.log('[Debug] 平台列表:', window.SUPPORTED_PLATFORMS || '❌ 未定义');
        
        // 🛡️ 防御性检查：如果配置未加载，提示用户
        if (!window.SUPPORTED_PLATFORMS || !Array.isArray(window.SUPPORTED_PLATFORMS)) {
            console.warn('[AI Factory] ⚠️ 平台配置未加载！脚本可能加载失败');
            // 显示错误信息到容器内
            platformContainer.innerHTML = ('<div style="color:#ff4444;padding:10px;background:rgba(255,0,0,0.1);border-radius:6px;font-size:12px;">⚠️ ' + adminLabel("平台选择器配置加载失败", "Could not load platform selector") + '<br><span style="color:#888;">' + adminLabel("请按 F12 查看控制台错误，或刷新页面重试", "Check the console (F12) or reload the page.") + '</span></div>');
            // 不再继续初始化，但仍然显示弹框
        } else {
            // ✅ 配置正常，执行初始化
            PlatformSelector.init('platform-selector-container');
            PlatformSelector.setGlbFile(createGlbFile);
            localizeModelSource();
            PlatformSelector.onPlatformChange(function(platformId, config) {
                localizeModelSource();
                if (platformId) {
                    console.log('[AI Factory] 已选择平台:', platformId);
                }
            });
        }
    }
    
    // 显示弹框
    document.getElementById('create-char-modal').classList.add('show');
}

/**
 * 关闭新建角色弹窗
 */
function closeCreateChar() {
    document.getElementById('create-char-modal').classList.remove('show');
}

/**
 * 保存角色到服务器（保留旧API以兼容）
 */
async function saveCharacter(char) {
    try {
        await fetch('/api/ai-factory/characters', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(char)
        });
    } catch (err) {
        console.error('保存角色失败:', err);
    }
}

// ===== 新建模板弹框的文件处理 =====

let createGlbFile = null;
let createFbxFile = null;

/**
 * 处理新建弹框的GLB上传
 */
function handleCreateGlbUpload(input) {
    const file = input.files[0];
    if (!file) return;
    
    if (!file.name.match(/\.(glb|gltf)$/i)) {
        showToast(adminText("请上传 GLB 或 GLTF 格式文件", "Upload a GLB or GLTF file."), 'error');
        return;
    }
    
    createGlbFile = file;
    
    // 显示文件信息
    document.getElementById('create-glb-file').style.display = 'flex';
    document.getElementById('create-glb-name').textContent = file.name;
    document.getElementById('create-glb-size').textContent = formatFileSize(file.size);
    document.getElementById('create-glb-text').textContent = (adminText("已选择:", "Selected: ") + ' ') + file.name;
    document.getElementById('create-glb-icon').textContent = '✅';
    document.getElementById('create-glb-zone').style.borderColor = '#00ff00';
}

/**
 * 处理新建弹框的FBX上传
 */
function handleCreateFbxUpload(input) {
    const file = input.files[0];
    if (!file) return;
    
    if (!file.name.match(/\.fbx$/i)) {
        showToast(adminText("请上传 FBX 格式文件", "Upload an FBX file."), 'error');
        return;
    }
    
    createFbxFile = file;
    
    // 显示文件信息
    document.getElementById('create-fbx-file').style.display = 'flex';
    document.getElementById('create-fbx-name').textContent = file.name;
    document.getElementById('create-fbx-size').textContent = formatFileSize(file.size);
    document.getElementById('create-fbx-text').textContent = (adminText("已选择:", "Selected: ") + ' ') + file.name;
    document.getElementById('create-fbx-icon').textContent = '✅';
    document.getElementById('create-fbx-zone').style.borderColor = '#ff8800';
}

/**
 * 移除新建弹框的GLB文件
 */
function removeCreateGlb() {
    createGlbFile = null;
    document.getElementById('create-glb-file').style.display = 'none';
    document.getElementById('create-glb-input').value = '';
    document.getElementById('create-glb-text').textContent = adminText("拖拽或点击上传 GLB 模型", "Drop a GLB file here or click to upload");
    document.getElementById('create-glb-icon').textContent = '📁';
    document.getElementById('create-glb-zone').style.borderColor = '';
}

/**
 * 移除新建弹框的FBX文件
 */
function removeCreateFbx() {
    createFbxFile = null;
    if (!document.getElementById('create-fbx-file')) return;
    document.getElementById('create-fbx-file').style.display = 'none';
    document.getElementById('create-fbx-input').value = '';
    document.getElementById('create-fbx-text').textContent = adminText("拖拽或点击上传 FBX T-Pose", "Drop an FBX T-pose here or click to upload");
    document.getElementById('create-fbx-icon').textContent = '📁';
    document.getElementById('create-fbx-zone').style.borderColor = '';
}

/**
 * 创建角色模板
 */
async function createCharacter() {
    const name = document.getElementById('create-char-name').value.trim();
    if (!name) {
        showToast(adminText("请输入模板名称", "Enter a template name."), 'error');
        return;
    }
    
    if (!createGlbFile) {
        showToast(adminText("请上传 GLB 模型文件", "Upload a GLB model."), 'error');
        return;
    }
    
    const btn = document.getElementById('btn-create-char');
    btn.disabled = true;
    btn.innerHTML = ('<span class="loading-spinner"></span> ' + adminText("创建中...", "Creating…"));
    
    try {
        const formData = new FormData();
        formData.append('name', name);
        formData.append('glb_file', createGlbFile);
        formData.append('access_level', 'public');
        formData.append('character_role', 'player');
        
        // 添加平台信息和骨骼映射配置
        if (typeof PlatformSelector !== 'undefined') {
            var selectedPlatform = PlatformSelector.getCurrentPlatform();
            if (selectedPlatform) {
                formData.append('model_source_platform', selectedPlatform);
                if (selectedPlatform !== 'manual' && typeof generateSystemBoneMap === 'function') {
                    var boneMap = generateSystemBoneMap(selectedPlatform);
                    formData.append('auto_bone_map', JSON.stringify(boneMap));
                    console.log('[AI Factory] 提交平台配置:', selectedPlatform, boneMap);
                }
            }
        }
        
        const res = await fetch('/api/character-templates', {
            method: 'POST',
            body: formData
        });
        
        const data = await res.json();
        
        if (data.success) {
            // 关闭弹框
            closeCreateChar();
            
            // 重新加载角色列表
            await loadCharacters();
            
            // 选中新创建的角色
            const newChar = AppState.characters.find(c => c.id === data.template.id);
            if (newChar) {
                AppState.currentCharacter = newChar;
                if (newChar.glbUrl) {
                    loadCharacterModel(newChar.glbUrl);
                }
                renderCharacterList();
                showMotionConfig();
            }
            
            showToast((adminText("模板创建成功:", "Template created: ") + ' ') + name, 'success');
        } else {
            showToast((adminText("创建失败:", "Creation failed: ") + ' ') + (data.error || adminText("未知错误", "Unknown error")), 'error');
        }
    } catch (err) {
        console.error('创建模板失败:', err);
        showToast((adminText("创建失败:", "Creation failed: ") + ' ') + err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = ('✅ ' + adminText("创建模板", "Create template"));
    }
}

// ===== 拖拽上传绑定（已移除，使用新建弹框上传） =====

// ===== 动作配置 =====

/**
 * 显示动作配置区
 */
function showMotionConfig() { console.log('[AI Factory] showMotionConfig called');
    var es = document.getElementById('empty-state'); var mc = document.getElementById('motion-categories'); console.log('[AI Factory] elements:', es, mc); if (es) es.style.display = 'none'; if (mc) mc.style.display = 'block';
    
    document.getElementById('config-footer').style.display = 'flex';
    
    renderMotionCategories();
}

/**
 * 加载模板详情并更新动作状态
 */
async function loadTemplateDetails(templateId) {
    try {
        const res = await fetch('/api/character-templates/' + templateId);
        const data = await res.json();
        
        if (data.template) {
            // 更新当前角色的完整模板数据
            AppState.currentCharacter.template = data.template;
            
            // 动作字段映射 - 注意：key必须与MOTION_PRESETS中的key一致
            const animFieldMap = {
                'idle': 'anim_idle_url',
                'walk': 'anim_walk_url',
                'run': 'anim_run_url',
                'jump': 'anim_jump_url',
                'turn_left': 'anim_turn_left_url',
                'turn_right': 'anim_turn_right_url',
                'attack_normal': 'anim_attack1_url',
                'attack_stab': 'anim_attack_stab_url',
                'attack_chop': 'anim_attack_chop_url',  // 注意：这里是attack_chop而不是attack_slash
                'attack_swing': 'anim_attack_swing_url',
                'attack_uppercut': 'anim_attack_uppercut_url',
                'combo_2': 'anim_attack2_url',
                'combo_3': 'anim_attack3_url',
                'combo_4': 'anim_attack4_url',  // 添加缺失的combo_4
                'draw_weapon': 'anim_draw_weapon_url',  // 注意：这里是draw_weapon而不是draw_sword
                'sheath_weapon': 'anim_sheath_weapon_url',  // 注意：这里是sheath_weapon而不是sheath
                'hurt': 'anim_hurt_url',  // 注意：这里是hurt而不是hit
                'death': 'anim_death_url'
            };
            
            // 更新动作状态
            const template = data.template;
            Object.entries(animFieldMap).forEach(([motionKey, fieldName]) => {
                if (AppState.motionConfigs[motionKey]) {
                    const hasAnim = template[fieldName] ? true : false;
                    AppState.motionConfigs[motionKey].status = hasAnim ? 'done' : 'pending';
                    AppState.motionConfigs[motionKey].animUrl = template[fieldName] || null;
                }
            });
            
            // 重新渲染动作列表
            renderMotionCategories();
            updateStats();
        }
    } catch (err) {
        console.error('加载模板详情失败:', err);
    }
}

/**
 * 加载动作配置
 */
function loadMotionConfigs(charId) {
    // 初始化默认配置
    AppState.motionConfigs = {};
    
    MOTION_PRESETS.forEach(preset => {
        AppState.motionConfigs[preset.key] = {
            enabled: true,
            prompt: preset.defaultPrompt,
            duration: preset.defaultDuration,
            intensity: preset.intensity,
            templateIndex: null,
            status: 'pending'
        };
    });
    
    // 立即渲染默认配置列表
    renderMotionCategories();
    updateStats();
    
    // 从服务器加载已有配置（异步）
    loadSavedMotionConfigs(charId);
}

/**
 * 加载已保存的动作配置
 */
async function loadSavedMotionConfigs(charId) {
    try {
        const res = await fetch('/api/ai-factory/characters/' + charId + '/configs');
        const data = await res.json();
        
        if (data.configs) {
            Object.assign(AppState.motionConfigs, data.configs);
        }
    } catch (err) {
        console.error('加载动作配置失败:', err);
    }
    
    renderMotionCategories();
    updateStats();
}

/**
 * 渲染动作分类
 */
function renderMotionCategories() {
    const container = document.getElementById('motion-categories');
    const categoryOrder = getCategoryOrder();
    
    container.innerHTML = categoryOrder.map(catKey => {
        const cat = MOTION_CATEGORIES[catKey];
        const motions = getMotionsByCategory(catKey);
        
        return `
            <div class="motion-category" id="cat-${catKey}">
                <div class="cat-header">
                    <span class="cat-icon">${cat.icon}</span>
                    <span class="cat-title">${cat.title}</span>
                    <span class="cat-count">(${motions.length})</span>
                    <div class="cat-actions">
                        <button onclick="toggleCategoryAll('${catKey}', true)">${adminText("全部启用", "Enable all")}</button>
                        <button class="skip" onclick="toggleCategoryAll('${catKey}', false)">${adminText("全部跳过", "Skip all")}</button>
                    </div>
                </div>
                <div class="cat-body">
                    ${motions.map(m => renderMotionItem(m)).join('')}
                </div>
            </div>
        `;
    }).join('');
}

/**
 * 渲染单个动作项
 */
function renderMotionItem(preset) {
    const config = AppState.motionConfigs[preset.key] || {};
    const isEnabled = config.enabled !== false;
    const isModified = config.prompt !== preset.defaultPrompt;
    const isDone = config.status === 'done';
    const isError = config.status === 'error';
    const hasAnim = config.animUrl && isDone;
    
    let statusClass = '';
    let badgeHtml = '';
    
    if (isError) {
        statusClass = 'error';
        badgeHtml = ('<span class="moti-badge error">❌ ' + adminLabel("失败", "Failed") + '</span>');
    } else if (isDone) {
        statusClass = 'done';
        badgeHtml = ('<span class="moti-badge done">✅ ' + adminLabel("已生成", "Generated") + '</span>');
    } else if (isModified) {
        statusClass = 'modified';
        badgeHtml = ('<span class="moti-badge modified">✏️ ' + adminLabel("已修改", "Edited") + '</span>');
    }
    
    if (!isEnabled) {
        statusClass += ' disabled';
    }
    
    const promptDisplay = config.prompt || preset.defaultPrompt;
    const previewBtn = hasAnim 
        ? `<button class="moti-preview" onclick="previewMotion('${preset.key}')" title="${adminText("预览动作", "Preview motion")}">▶</button>`
        : `<button class="moti-preview" onclick="generateAndPreviewMotion('${preset.key}')" title="${adminText("生成并预览", "Generate and preview")}">🎬</button>`;
    
    return `
        <div class="motion-item ${statusClass}" id="moti-${preset.key}" data-key="${preset.key}">
            <div class="moti-row">
                <div class="moti-left">
                    <span class="moti-emoji">${preset.emoji}</span>
                    <span class="moti-name">${preset.displayName}</span>
                    ${badgeHtml}
                </div>
                <div class="moti-prompt ${isModified ? 'user-edited' : ''}" 
                     onclick="toggleMotionDetail('${preset.key}')"
                     title="${motionHtml(promptDisplay)}">
                    ${motionHtml(promptDisplay.substring(0, 60))}...
                </div>
                <div class="moti-right">
                    ${previewBtn}
                    <label class="moti-toggle">
                        <input type="checkbox" ${isEnabled ? 'checked' : ''} 
                               onchange="toggleMotionEnabled('${preset.key}', this.checked)">
                        <span>${adminLabel("启用", "Enabled")}</span>
                    </label>
                    <button class="moti-expand ${config.expanded ? 'active' : ''}" 
                            onclick="toggleMotionDetail('${preset.key}')">
                        ${config.expanded ? adminText("收起", "Collapse") : adminText("展开", "Expand")}
                    </button>
                </div>
            </div>
            
            <div class="moti-detail ${config.expanded ? 'show' : ''}" id="detail-${preset.key}">
                <label>📝 ${adminLabel("AI 提示词（可修改）", "AI prompt (editable)")}</label>
                <textarea class="prompt-textarea" id="prompt-${preset.key}" rows="3"
                    placeholder="${adminText("输入动作描述...", "Describe the motion…")}"
                    onchange="updateMotionPrompt('${preset.key}', this.value)">${motionHtml(promptDisplay)}</textarea>
                <div class="prompt-footer">
                    <span class="char-count"><span id="count-${preset.key}">${promptDisplay.length}</span> / 500</span>
                    <div class="prompt-actions">
                        <button class="btn btn-secondary btn-small" onclick="resetMotionPrompt('${preset.key}')">
                            ↩️ ${adminText("恢复默认", "Restore default")}
                        </button>
                    </div>
                </div>
                
                <div class="moti-params">
                    <div class="param-group">
                        <label>⏱️ ${adminLabel("时长", "Duration")}</label>
                        <input type="range" min="0.5" max="12" step="0.5" 
                               value="${config.duration || preset.defaultDuration}"
                               id="duration-${preset.key}"
                               oninput="updateMotionDuration('${preset.key}', this.value)">
                        <span class="val" id="durval-${preset.key}">${config.duration || preset.defaultDuration}s</span>
                    </div>
                    <div class="param-group">
                        <label>💪 ${adminLabel("强度", "Intensity")}</label>
                        <select id="intensity-${preset.key}" onchange="updateMotionIntensity('${preset.key}', this.value)">
                            <option value="weak" ${config.intensity === 'weak' ? 'selected' : ''}>${adminText("弱", "Low")}</option>
                            <option value="medium" ${config.intensity === 'medium' ? 'selected' : ''}>${adminText("中", "Medium")}</option>
                            <option value="strong" ${config.intensity === 'strong' ? 'selected' : ''}>${adminText("强", "High")}</option>
                            <option value="extreme" ${config.intensity === 'extreme' ? 'selected' : ''}>${adminText("极强", "Extreme")}</option>
                        </select>
                    </div>
                </div>
                
                <div class="template-chips">
                    <label>💡 ${adminLabel("快捷模板（点击应用）", "Quick presets (click to apply)")}</label>
                    ${preset.templates.map((t, i) => `
                        <button class="chip" onclick="applyTemplate('${preset.key}', ${i})">
                            ${t.name}
                        </button>
                    `).join('')}
                </div>
            </div>
        </div>
    `;
}

/**
 * 切换动作详情展开
 */
function toggleMotionDetail(key) {
    const config = AppState.motionConfigs[key];
    if (!config) return;
    
    config.expanded = !config.expanded;
    
    // 更新UI
    const detail = document.getElementById('detail-' + key);
    const btn = document.querySelector(`#moti-${key} .moti-expand`);
    
    if (detail) {
        detail.classList.toggle('show', config.expanded);
    }
    if (btn) {
        btn.textContent = config.expanded ? adminText("收起", "Collapse") : adminText("展开", "Expand");
        btn.classList.toggle('active', config.expanded);
    }
}

/**
 * 切换动作启用状态
 */
function toggleMotionEnabled(key, enabled) {
    const config = AppState.motionConfigs[key];
    if (!config) return;
    
    config.enabled = enabled;
    
    // 更新UI
    const item = document.getElementById('moti-' + key);
    if (item) {
        item.classList.toggle('disabled', !enabled);
    }
    
    updateStats();
}

/**
 * 切换分类全选
 */
function toggleCategoryAll(category, enabled) {
    const motions = getMotionsByCategory(category);
    
    motions.forEach(m => {
        if (AppState.motionConfigs[m.key]) {
            AppState.motionConfigs[m.key].enabled = enabled;
        }
    });
    
    renderMotionCategories();
    updateStats();
}

/**
 * 更新动作提示词
 */
function updateMotionPrompt(key, value) {
    const config = AppState.motionConfigs[key];
    if (!config) return;
    
    config.prompt = value;
    
    // 更新字数统计
    const countEl = document.getElementById('count-' + key);
    if (countEl) {
        countEl.textContent = value.length;
    }
    
    // 更新预览文字样式
    const previewEl = document.querySelector(`#moti-${key} .moti-prompt`);
    if (previewEl) {
        previewEl.textContent = value.substring(0, 60) + '...';
        previewEl.classList.add('user-edited');
    }
    
    // 更新badge
    updateMotionBadge(key);
    
    updateStats();
}

/**
 * 更新动作时长
 */
function updateMotionDuration(key, value) {
    const config = AppState.motionConfigs[key];
    if (!config) return;
    
    config.duration = parseFloat(value);
    
    // 更新显示
    const valEl = document.getElementById('durval-' + key);
    if (valEl) {
        valEl.textContent = value + 's';
    }
}

/**
 * 更新动作强度
 */
function updateMotionIntensity(key, value) {
    const config = AppState.motionConfigs[key];
    if (!config) return;
    
    config.intensity = value;
}

/**
 * 恢复默认提示词
 */
function resetMotionPrompt(key) {
    const preset = getMotionPreset(key);
    if (!preset) return;
    
    const config = AppState.motionConfigs[key];
    if (!config) return;
    
    config.prompt = preset.defaultPrompt;
    config.templateIndex = null;
    
    // 更新UI
    const textarea = document.getElementById('prompt-' + key);
    if (textarea) {
        textarea.value = preset.defaultPrompt;
    }
    
    const countEl = document.getElementById('count-' + key);
    if (countEl) {
        countEl.textContent = preset.defaultPrompt.length;
    }
    
    updateMotionBadge(key);
    updateStats();
}

/**
 * 应用模板
 */
function applyTemplate(key, templateIndex) {
    const preset = getMotionPreset(key);
    if (!preset) return;
    
    const config = AppState.motionConfigs[key];
    if (!config) return;
    
    const template = preset.templates[templateIndex];
    if (!template) return;
    
    config.prompt = template.prompt || preset.defaultPrompt;
    config.templateIndex = templateIndex;
    
    // 更新UI
    const textarea = document.getElementById('prompt-' + key);
    if (textarea) {
        textarea.value = config.prompt;
    }
    
    const countEl = document.getElementById('count-' + key);
    if (countEl) {
        countEl.textContent = config.prompt.length;
    }
    
    updateMotionBadge(key);
    showToast((adminText("已应用模板:", "Preset applied: ") + ' ') + template.name);
}

/**
 * 更新动作徽章
 */
function updateMotionBadge(key) {
    const config = AppState.motionConfigs[key];
    const preset = getMotionPreset(key);
    const item = document.getElementById('moti-' + key);
    
    if (!item || !config || !preset) return;
    
    // 移除旧badge
    item.querySelectorAll('.moti-badge').forEach(b => b.remove());
    
    // 添加新badge
    const leftDiv = item.querySelector('.moti-left');
    let badgeHtml = '';
    
    if (config.status === 'done') {
        badgeHtml = ('<span class="moti-badge done">✅ ' + adminLabel("已生成", "Generated") + '</span>');
    } else if (config.prompt !== preset.defaultPrompt) {
        badgeHtml = ('<span class="moti-badge modified">✏️ ' + adminLabel("已修改", "Edited") + '</span>');
    }
    
    leftDiv.insertAdjacentHTML('beforeend', badgeHtml);
}

/**
 * 恢复所有动作为默认
 */
function resetAllPrompts() {
    if (!confirm(adminText("确定要恢复所有动作为默认提示词吗？", "Reset all prompts to their defaults?"))) return;
    
    MOTION_PRESETS.forEach(preset => {
        const config = AppState.motionConfigs[preset.key];
        if (config) {
            config.prompt = preset.defaultPrompt;
            config.duration = preset.defaultDuration;
            config.intensity = preset.intensity;
            config.templateIndex = null;
        }
    });
    
    renderMotionCategories();
    updateStats();
    showToast(adminText("已恢复所有默认设置", "Defaults restored"));
}

/**
 * 更新统计
 */
function updateStats() {
    let total = MOTION_PRESETS ? MOTION_PRESETS.length : 0;
    let modified = 0;
    let enabled = 0;
    let pending = 0;
    let done = 0;
    
    if (MOTION_PRESETS) {
        MOTION_PRESETS.forEach(preset => {
            const config = AppState.motionConfigs[preset.key];
            if (config) {
                if (config.prompt !== preset.defaultPrompt) modified++;
                if (config.enabled) enabled++;
                if (config.enabled) {
                    if (config.status === 'done') done++;
                    else if (config.status !== 'error') pending++;
                }
            }
        });
    }
    
    // 安全更新元素
    const safeSet = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    safeSet('stat-total', total);
    safeSet('stat-done', done);
    safeSet('stat-pending', pending);
    safeSet('stat-modified', modified);
    safeSet('stat-enabled', enabled);
    safeSet('footer-pending', pending);
    safeSet('footer-done', done);
    safeSet('btn-count', pending);
    
    const cost = estimateCost ? estimateCost(enabled) : { display: '-' };
    safeSet('stat-cost', cost.display);
    
    const dur = estimateDuration ? estimateDuration(enabled) : '-';
    safeSet('footer-duration', dur);
}


// ===== 批量生成 =====

/**
 * 开始批量生成
 */
async function startBatchGenerate() {
    if (!AppState.currentCharacter) {
        showToast(adminText("请先选择一个角色", "Select a character first."), 'error');
        return;
    }
    
    // 检查是否有T-Pose文件
    if (!AppState.currentCharacter.glbUrl && !AppState.currentCharacter.fbxUrl) {
        showToast(adminText("请先上传模型文件", "Upload a model first."), 'error');
        return;
    }
    
    // 收集待生成的动作
    const queue = [];
    MOTION_PRESETS.forEach(preset => {
        const config = AppState.motionConfigs[preset.key];
        if (config && config.enabled && config.status !== 'done') {
            queue.push({
                key: preset.key,
                displayName: preset.displayName,
                emoji: preset.emoji,
                prompt: config.prompt,
                duration: config.duration || preset.defaultDuration
            });
        }
    });
    
    if (queue.length === 0) {
        showToast(adminText("没有需要生成的动作", "No motions to generate"), 'error');
        return;
    }
    
    // 显示生成面板
    showGenPanel(queue);
    
    // 开始生成
    await runBatchGenerate(queue);
}

/**
 * 显示生成面板
 */
function showGenPanel(queue) {
    AppState.isGenerating = true;
    AppState.isPaused = false;
    
    const panel = document.getElementById('gen-panel');
    panel.classList.add('show');
    
    // 初始化面板
    document.getElementById('gen-progress-text').textContent = `0 / ${queue.length} ${adminText("完成", " complete")}`;
    document.getElementById('gen-progress-bar').style.width = '0%';
    document.getElementById('gen-current-name').textContent = adminText("准备开始...", "Preparing…");
    document.getElementById('gen-current-detail').textContent = adminText("等待中", "Waiting");
    
    // 渲染队列
    const listEl = document.getElementById('gen-completed-list');
    listEl.innerHTML = queue.map(q => `
        <div class="gen-item" id="gen-item-${q.key}">
            <div class="emoji">${q.emoji}</div>
            <div class="name">${q.displayName}</div>
            <div class="time" id="gen-time-${q.key}">${adminText("等待", "Queued")}</div>
        </div>
    `).join('');
    
    // 按钮状态
    document.getElementById('btn-pause-gen').style.display = 'inline-flex';
    document.getElementById('btn-finish-gen').style.display = 'none';
}

/**
 * 运行批量生成
 */
async function runBatchGenerate(queue) {
    let completed = 0;
    let failed = 0;
    const total = queue.length;
    const interval = AppState.settings.genInterval * 1000;
    
    for (let i = 0; i < queue.length; i++) {
        if (!AppState.isGenerating) break;
        
        // 检查暂停
        while (AppState.isPaused && AppState.isGenerating) {
            await sleep(500);
        }
        
        if (!AppState.isGenerating) break;
        
        const item = queue[i];
        const startTime = Date.now();
        
        // 更新当前状态
        document.getElementById('gen-current-name').textContent = `${item.emoji} ${item.displayName}`;
        document.getElementById('gen-current-detail').textContent = adminText("正在生成...", "Generating…");
        
        // 更新队列项状态
        const itemEl = document.getElementById('gen-item-' + item.key);
        if (itemEl) {
            itemEl.classList.add('current');
            itemEl.classList.remove('done', 'error');
        }
        
        try {
            // 更新配置状态
            if (AppState.motionConfigs[item.key]) {
                AppState.motionConfigs[item.key].status = 'generating';
            }
            
            // 调用生成API
            const result = await generateMotion(item);
            
            // 生成成功
            if (AppState.motionConfigs[item.key]) {
                AppState.motionConfigs[item.key].status = 'done';
                AppState.motionConfigs[item.key].keyframes = result.keyframes;
                AppState.motionConfigs[item.key].cost = result.cost || 1.5;
            }
            
            completed++;
            
            // 更新UI
            if (itemEl) {
                itemEl.classList.remove('current');
                itemEl.classList.add('done');
            }
            
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            document.getElementById('gen-time-' + item.key).textContent = elapsed + 's';
            
        } catch (err) {
            console.error('生成失败:', item.key, err);
            failed++;
            
            // 更新配置状态
            if (AppState.motionConfigs[item.key]) {
                AppState.motionConfigs[item.key].status = 'error';
                AppState.motionConfigs[item.key].error = err.message;
            }
            
            // 更新UI
            if (itemEl) {
                itemEl.classList.remove('current');
                itemEl.classList.add('error');
            }
            document.getElementById('gen-time-' + item.key).textContent = adminText("失败", "Failed");
        }
        
        // 更新进度
        const progress = Math.round(((i + 1) / total) * 100);
        document.getElementById('gen-progress-text').textContent = 
            `${completed + failed} / ${total} ${adminText("完成", " complete")} ${failed > 0 ? '(' + failed + adminText("失败)", " failed)") : ''}`;
        document.getElementById('gen-progress-bar').style.width = progress + '%';
        
        // 更新配置面板
        renderMotionCategories();
        updateStats();
        
        // 保存到服务器
        saveMotionToServer(item.key);
        
        // 间隔
        if (i < queue.length - 1 && AppState.isGenerating) {
            await sleep(interval);
        }
    }
    
    // 全部完成
    AppState.isGenerating = false;
    document.getElementById('gen-current-name').textContent = ('🎉 ' + adminText("全部完成!", "All done!"));
    document.getElementById('gen-current-detail').textContent = 
        `${adminText("成功", "Successful")} ${completed} ${adminText("个", " items")}${failed > 0 ? (adminText("，失败", ", failed") + ' ') + failed + (' ' + adminText("个", " items")) : ''}`;
    
    document.getElementById('btn-pause-gen').style.display = 'none';
    document.getElementById('btn-finish-gen').style.display = 'inline-flex';
}

/**
 * 调用单个动作生成API
 */
async function generateMotion(item) {
    // 获取T-Pose文件
    const tposeFile = AppState.currentCharacter.fbxUrl || AppState.currentCharacter.glbUrl;
    
    const res = await fetch('/api/ai-factory/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            tposeFile: tposeFile,
            characterId: AppState.currentCharacter.id,
            motionKey: item.key,
            textPrompt: item.prompt,
            duration: item.duration
        })
    });
    
    if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || adminText("生成失败", "Generation failed"));
    }
    
    return await res.json();
}

/**
 * 保存动作到服务器（更新角色模板库）
 */
async function saveMotionToServer(motionKey) {
    const config = AppState.motionConfigs[motionKey];
    if (!config || !AppState.currentCharacter) return;
    
    // 动作字段映射
    const animFieldMap = {
        'idle': 'anim_idle',
        'walk': 'anim_walk',
        'run': 'anim_run',
        'jump': 'anim_jump',
        'turn_left': 'anim_turn_left',
        'turn_right': 'anim_turn_right',
        'attack_normal': 'anim_attack1',
        'attack_stab': 'anim_attack_stab',
        'attack_slash': 'anim_attack_slash',
        'attack_swing': 'anim_attack_swing',
        'attack_uppercut': 'anim_attack_uppercut',
        'combo_2': 'anim_attack2',
        'combo_3': 'anim_attack3',
        'draw_sword': 'anim_draw_sword',
        'sheath': 'anim_sheath',
        'hit': 'anim_hit',
        'death': 'anim_death'
    };
    
    const fieldName = animFieldMap[motionKey];
    if (!fieldName) return;
    
    // 如果有生成的动画文件URL，需要上传到服务器
    if (config.animUrl) {
        try {
            // 从AI生成获取的是动画GLB文件，需要上传
            const formData = new FormData();
            formData.append(fieldName, dataURItoBlob(config.animUrl), motionKey + '.glb');
            
            const res = await fetch('/api/character-templates/' + AppState.currentCharacter.id, {
                method: 'PUT',
                body: formData
            });
            
            const data = await res.json();
            if (data.success) {
                console.log('动作已保存到模板库:', motionKey);
                
                // 更新本地模板数据
                if (AppState.currentCharacter.template) {
                    const urlField = fieldName + '_url';
                    AppState.currentCharacter.template[urlField] = data.template[urlField];
                    
                    // 更新完成度
                    AppState.currentCharacter.motionCount.done++;
                    renderCharacterList();
                }
            }
        } catch (err) {
            console.error('保存动作到模板库失败:', err);
        }
    }
}

/**
 * 将DataURL转换为Blob
 */
function dataURItoBlob(dataURI) {
    const byteString = atob(dataURI.split(',')[1]);
    const mimeString = dataURI.split(',')[0].split(':')[1].split(';')[0];
    const ab = new ArrayBuffer(byteString.length);
    const ia = new Uint8Array(ab);
    for (let i = 0; i < byteString.length; i++) {
        ia[i] = byteString.charCodeAt(i);
    }
    return new Blob([ab], { type: mimeString });
}

/**
 * 暂停/继续生成
 */
function togglePauseGen() {
    AppState.isPaused = !AppState.isPaused;
    
    const btn = document.getElementById('btn-pause-gen');
    if (AppState.isPaused) {
        btn.innerHTML = ('▶ ' + adminText("继续", "Resume"));
        document.getElementById('gen-current-detail').textContent = adminText("已暂停", "Paused");
    } else {
        btn.innerHTML = ('⏸ ' + adminText("暂停", "Pause"));
        document.getElementById('gen-current-detail').textContent = adminText("继续生成...", "Resuming…");
    }
}

/**
 * 取消批量生成
 */
function cancelBatchGen() {
    if (!confirm(adminText("确定要取消剩余的生成任务吗？", "Cancel the remaining jobs?"))) return;
    
    AppState.isGenerating = false;
    AppState.isPaused = false;
    
    document.getElementById('gen-panel').classList.remove('show');
    showToast(adminText("已取消批量生成", "Batch cancelled"));
}

/**
 * 完成批量生成
 */
function finishBatchGen() {
    document.getElementById('gen-panel').classList.remove('show');
    showToast(adminText("动作生成完成!", "Motions generated!"), 'success');
}

// ===== 设置 =====

/**
 * 加载设置
 */
function loadSettings() {
    try {
        const saved = localStorage.getItem('ai-factory-settings');
        if (saved) {
            Object.assign(AppState.settings, JSON.parse(saved));
        }
    } catch (err) {
        console.error('加载设置失败:', err);
    }
    
    // 更新UI
    document.getElementById('default-fps').value = AppState.settings.defaultFps;
    document.getElementById('default-tpose').value = AppState.settings.defaultTpose;
    document.getElementById('gen-interval').value = AppState.settings.genInterval;
    document.getElementById('tencent-secret-id').value = AppState.settings.secretId || '';
    document.getElementById('tencent-secret-key').value = AppState.settings.secretKey || '';
}

/**
 * 保存设置
 */
function saveSettings() {
    AppState.settings.defaultFps = parseInt(document.getElementById('default-fps').value);
    AppState.settings.defaultTpose = document.getElementById('default-tpose').value;
    AppState.settings.genInterval = parseFloat(document.getElementById('gen-interval').value);
    AppState.settings.secretId = document.getElementById('tencent-secret-id').value;
    AppState.settings.secretKey = document.getElementById('tencent-secret-key').value;
    
    localStorage.setItem('ai-factory-settings', JSON.stringify(AppState.settings));
    
    showToast(adminText("设置已保存", "Settings saved"), 'success');
}

// ===== 工具函数 =====

/**
 * 格式化文件大小
 */
function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

/**
 * 显示Toast提示
 */
function showToast(message, type = 'info') {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.className = 'toast ' + type;
    toast.classList.add('show');
    
    setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

/**
 * 睡眠函数
 */
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ===== 3D预览相关（委托给ai-factory-player.js）=====

/**
 * 加载角色模型到3D预览
 */
function loadCharacterModel(url) {
    if (window.AIFactoryPlayer) {
        window.AIFactoryPlayer.loadModel(url);
    } else {
        console.warn('AIFactoryPlayer 未加载');
    }
}

// 导出给全局
window.AppState = AppState;
window.selectCharacter = selectCharacter;
window.showCreateChar = showCreateChar;
window.closeCreateChar = closeCreateChar;
window.handleCreateGlbUpload = handleCreateGlbUpload;
window.handleCreateFbxUpload = handleCreateFbxUpload;
window.removeCreateGlb = removeCreateGlb;
window.removeCreateFbx = removeCreateFbx;
window.createCharacter = createCharacter;
window.toggleMotionDetail = toggleMotionDetail;
window.toggleMotionEnabled = toggleMotionEnabled;
window.toggleCategoryAll = toggleCategoryAll;
window.updateMotionPrompt = updateMotionPrompt;
window.updateMotionDuration = updateMotionDuration;
window.updateMotionIntensity = updateMotionIntensity;
window.resetMotionPrompt = resetMotionPrompt;
window.applyTemplate = applyTemplate;
window.resetAllPrompts = resetAllPrompts;
window.startBatchGenerate = startBatchGenerate;
window.togglePauseGen = togglePauseGen;
window.cancelBatchGen = cancelBatchGen;
window.finishBatchGen = finishBatchGen;
window.saveSettings = saveSettings;
window.loadCharacterModel = loadCharacterModel;
window.previewMotion = previewMotion;
window.generateAndPreviewMotion = generateAndPreviewMotion;

/**
 * 预览已生成的动作
 */
async function previewMotion(motionKey) {
    const config = AppState.motionConfigs[motionKey];
    const preset = getMotionPreset(motionKey);
    
    if (!config || !preset) {
        showToast(adminText("动作配置不存在", "Motion settings unavailable"), 'error');
        return;
    }
    
    if (!config.animUrl) {
        showToast(adminText("该动作尚未生成，请先生成", "Generate this motion first."), 'error');
        return;
    }
    
    showToast(adminText("正在加载动作预览...", "Loading preview…"));
    
    // 调用播放器的动作加载功能
    if (window.AIFactoryPlayer) {
        await window.AIFactoryPlayer.loadMotionAnimation(config.animUrl, motionKey);
        window.AIFactoryPlayer.playAnimation();
        showToast((adminText("正在预览:", "Previewing: ") + ' ') + preset.displayName, 'success');
    } else {
        showToast(adminText("播放器未初始化", "Player not initialized"), 'error');
    }
}

/**
 * 生成并预览动作
 */
async function generateAndPreviewMotion(motionKey) {
    const config = AppState.motionConfigs[motionKey];
    const preset = getMotionPreset(motionKey);
    
    if (!config || !preset) {
        showToast(adminText("动作配置不存在", "Motion settings unavailable"), 'error');
        return;
    }
    
    if (!AppState.currentCharacter) {
        showToast(adminText("请先选择一个角色", "Select a character first."), 'error');
        return;
    }
    
    // 检查是否有模型
    const modelUrl = AppState.currentCharacter.glbUrl || AppState.currentCharacter.fbxUrl;
    if (!modelUrl) {
        showToast(adminText("当前角色没有模型文件", "No model for this character"), 'error');
        return;
    }
    
    showToast((adminText("正在生成动作:", "Generating: ") + ' ') + preset.displayName + '...');
    
    try {
        // 调用生成API
        const result = await fetch('/api/ai-factory/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tposeFile: modelUrl,
                characterId: AppState.currentCharacter.id,
                motionKey: motionKey,
                textPrompt: config.prompt || preset.defaultPrompt,
                duration: config.duration || preset.defaultDuration
            })
        });
        
        if (!result.ok) {
            const err = await result.json();
            throw new Error(err.message || adminText("生成失败", "Generation failed"));
        }
        
        const data = await result.json();
        
        // 更新配置状态
        config.status = 'done';
        config.animUrl = data.animUrl;
        
        // 重新渲染动作列表
        renderMotionCategories();
        updateStats();
        
        showToast(adminText("生成成功，正在预览...", "Generated. Opening preview…"));
        
        // 播放预览
        if (window.AIFactoryPlayer && data.animUrl) {
            await window.AIFactoryPlayer.loadMotionAnimation(data.animUrl, motionKey);
            window.AIFactoryPlayer.playAnimation();
        }
        
    } catch (err) {
        console.error('生成失败:', err);
        config.status = 'error';
        config.error = err.message;
        renderMotionCategories();
        showToast((adminText("生成失败:", "Generation failed: ") + ' ') + err.message, 'error');
    }
}

// Display-only localization. Prompts and file names are editable source data.
function motionHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
}

function localizeModelSource() {
    const selector = window.PlatformSelector;
    if (!selector || !selector._containerId) return;
    const select = document.getElementById(selector._selectId);
    if (!select || window.i18n.getCurrentLocale() !== 'en-US') return;
    const labels = {
        blender: 'Blender (custom rig)', hunyuan3d: 'Hunyuan3D (Tencent)',
        manual: 'Manual configuration'
    };
    const descriptions = {
        mixamo: 'GLB or FBX exported from Adobe Mixamo with a T-pose rig.',
        rpm: 'Ready Player Me model in A-pose, using meters.',
        vroid: 'VRoid Studio model with a J_Bip_ skeleton.',
        blender: 'Model rigged in Blender with custom bone names.',
        hunyuan3d: 'Generated by Tencent Hunyuan3D.',
        tripo: 'Generated by Tripo AI.', makehuman: 'Generated by MakeHuman.',
        manual: 'Configure the bone mapping manually without a preset.'
    };
    for (const option of select.options) {
        if (labels[option.value]) option.textContent = labels[option.value];
    }
    const description = document.getElementById(selector._infoId + '-desc');
    const name = document.getElementById(selector._infoId + '-name');
    if (description && descriptions[select.value]) description.textContent = descriptions[select.value];
    if (name && labels[select.value]) name.textContent = labels[select.value];
}

function syncMotionLanguage() {
    const byId = id => document.getElementById(id);
    const language = byId('factory-language');
    if (!language) return;
    language.value = window.i18n.getCurrentLocale();
    const char = AppState.currentCharacter;
    byId('preview-char-name').textContent = char ? displayTemplateName(char) : adminText('未选择角色', 'No character selected');
    const counts = char?.motionCount || {done: 0, total: 0};
    byId('preview-char-motions').textContent = counts.done + '/' + counts.total + adminText(' 动作已完成', ' motions complete');
    byId('create-char-name').placeholder = adminText('输入模板名称', 'Enter a template name');
    byId('create-glb-text').textContent = createGlbFile
        ? adminText('已选择: ', 'Selected: ') + createGlbFile.name
        : adminText('拖拽或点击上传 GLB 模型', 'Drop a GLB file here or click to upload');
    if (!byId('btn-create-char').disabled) byId('btn-create-char').textContent = adminText('✅ 创建模板', '✅ Create template');
    if (window.PlatformSelector?._containerId) {
        window.PlatformSelector.reRender();
        localizeModelSource();
    }
    if (AppState.characters.length) renderCharacterList();

    // Keep the same inputs, caret, slider values, selection, and current animation.
    for (const [key, category] of Object.entries(MOTION_CATEGORIES)) {
        const title = byId('cat-' + key)?.querySelector('.cat-title');
        if (title) title.textContent = category.title;
    }
    for (const preset of MOTION_PRESETS) {
        const row = byId('moti-' + preset.key);
        if (!row) continue;
        const config = AppState.motionConfigs[preset.key] || {};
        row.querySelector('.moti-name').textContent = preset.displayName;
        row.querySelector('.moti-expand').textContent = config.expanded ? adminText('收起', 'Collapse') : adminText('展开', 'Expand');
        row.querySelector('.moti-preview').title = config.animUrl && config.status === 'done'
            ? adminText('预览动作', 'Preview motion') : adminText('生成并预览', 'Generate and preview');
        row.querySelector('.prompt-textarea').placeholder = adminText('输入动作描述...', 'Describe the motion…');
        row.querySelector('.prompt-actions button').textContent = adminText('↩️ 恢复默认', '↩️ Restore default');
        row.querySelectorAll('.chip').forEach((chip, i) => { chip.textContent = preset.templates[i].name; });
        const levels = [adminText('弱', 'Low'), adminText('中', 'Medium'), adminText('强', 'High'), adminText('极强', 'Extreme')];
        row.querySelectorAll('.param-group option').forEach((option, i) => { option.textContent = levels[i]; });
    }
}

window.addEventListener('genesis:locale', syncMotionLanguage);
document.getElementById('factory-language').addEventListener('change', async function () {
    this.disabled = true;
    try {
        const ok = await window.i18n.setLocaleLocal(this.value);
        if (!ok) showToast(adminText('语言切换失败，请重试', 'Could not switch language. Try again.'), 'error');
    } finally {
        this.value = window.i18n.getCurrentLocale();
        this.disabled = false;
    }
});
