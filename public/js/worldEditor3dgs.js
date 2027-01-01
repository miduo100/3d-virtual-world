/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 世界编辑器 - 高斯场景库面板
 * 在 world_editor.html 左侧"高斯"按钮展示 public/scenes/3dgs 下的 3DGS 文件
 * 支持点击"添加到场景"打开放置预览框（转交 world_editor.html 内联 openGaussianPlace）
 */
(function () {
    'use strict';

    let dgsFiles = [];

    function escapeHtml(text) {
        if (text === null || text === undefined) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function escapeAttr(text) {
        return escapeHtml(text)
            .replace(/'/g, '&#39;')
            .replace(/"/g, '&quot;');
    }

    function formatBytes(bytes) {
        if (!bytes || bytes <= 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return (bytes / Math.pow(k, i)).toFixed(2) + ' ' + sizes[i];
    }

    // 与 world_editor.html 内联 weT 行为一致：仅英文查翻译，否则回退中文原文
    function weT(key, fallback) {
        if (window.i18n && window.i18n.initialized && window.i18n.getCurrentLocale() === 'en-US') {
            const text = window.i18n.t('worldEditor.' + key);
            return (text && text !== 'worldEditor.' + key) ? text : fallback;
        }
        return fallback;
    }

    async function load3dgsFiles() {
        const listEl = document.getElementById('dgs-file-list');
        if (!listEl) return;
        listEl.innerHTML = '<div style="text-align:center; padding:15px; color:#999; font-size:12px;">' + weT('common.loading', '加载中...') + '</div>';
        try {
            const res = await fetch('/api/three-dgs/list');
            const data = await res.json();
            if (!data.success) throw new Error(data.error || adminText("加载失败", "Load failed"));
            dgsFiles = data.files || [];
            renderDgsList();
        } catch (err) {
            console.error('[3DGS] 加载高斯文件失败:', err);
            listEl.innerHTML = '<div style="text-align:center; padding:15px; color:#e74c3c; font-size:12px;">❌ ' + escapeHtml(err.message) + '</div>';
        }
    }

    function renderDgsList() {
        const listEl = document.getElementById('dgs-file-list');
        const countEl = document.getElementById('dgs-count');
        if (countEl) countEl.textContent = dgsFiles.length;
        const searchEl = document.getElementById('dgs-search');
        const keyword = (searchEl && searchEl.value || '').trim().toLowerCase();
        let files = dgsFiles;
        if (keyword) files = files.filter(f => ((f.scene_name || '') + ' ' + f.filename + ' ' + (f.dir || '')).toLowerCase().includes(keyword));
        if (!files.length) {
            listEl.innerHTML = '<div style="text-align:center; padding:15px; color:#999; font-size:12px;">' + weT('panel3dgs.empty', '暂无高斯文件') + '</div>';
            return;
        }
        listEl.innerHTML = files.map(f => {
            const ext = (f.ext || '').replace('.', '').toUpperCase() || '3DGS';
            const displayName = f.scene_name || f.filename;
            const thumbUrl = f.db_thumbnail_url || f.auto_thumbnail;
            const thumb = thumbUrl
                ? '<img class="media-thumb" src="' + escapeAttr(thumbUrl) + '" alt="' + escapeAttr(displayName) + '" onerror="this.style.display=\'none\'">'
                : '<div class="media-thumb-video" style="display:flex;align-items:center;justify-content:center;font-size:28px;color:#a78bfa;background:#1e1e2e;">✨</div>';
            return '<div class="media-card" title="' + escapeAttr(f.relative_path) + '">'
                + thumb
                + '<span class="media-type-badge">' + escapeHtml(ext) + '</span>'
                + '<div class="media-info">'
                + '<div class="media-name" title="' + escapeAttr(f.registered ? (f.scene_name + ' · ' + f.filename) : f.filename) + '">' + escapeHtml(displayName) + '</div>'
                + '<div class="media-meta">' + (f.size ? formatBytes(f.size) : '') + (f.mtime ? ' · ' + new Date(f.mtime).toLocaleString() : '') + '</div>'
                + '<div class="media-actions">'
                + '<button class="btn-add-scene" onclick="event.stopPropagation();window.startGaussianPlace(\'' + escapeAttr(f.relative_path) + '\')">' + weT('panel3dgs.addToScene', '添加到场景') + '</button>'
                + '</div>'
                + '</div></div>';
        }).join('');
    }

    function filterDgsList() {
        renderDgsList();
    }

    // 点击"添加到场景"：查找文件对象并转交编辑器内联脚本打开放置预览框
    async function startGaussianPlace(relPath) {
        const f = dgsFiles.find(x => x.relative_path === relPath);
        if (!f) {
            console.warn('[3DGS] 未找到文件:', relPath);
            return;
        }
        if (typeof window.openGaussianPlace === 'function') {
            await window.openGaussianPlace(f);
        } else {
            console.error('[3DGS] 编辑器 openGaussianPlace 未定义');
        }
    }

    // 页面加载完成后自动加载列表（i18n 可能尚未初始化，渲染兜底走中文原文）
    window.addEventListener('DOMContentLoaded', function () {
        if (typeof load3dgsFiles === 'function') load3dgsFiles();
    });

    window.load3dgsFiles = load3dgsFiles;
    window.renderDgsList = renderDgsList;
    window.filterDgsList = filterDgsList;
    window.startGaussianPlace = startGaussianPlace;
})();

/* =========================================================================
 * 编辑器 3DGS 预览接入（对话③：放置预览框接入真实高斯渲染）
 * 仅由 world_editor.html 三处钩子调用：
 *   editorGaussianCreatePreview - createMediaPreview 的 gaussian_splat 分支
 *   editorGaussianUpdatePreview - updateMediaPreview 的 gaussian_splat 分支
 *   onEditorGaussianTick        - animate() 中 renderer.render 之前驱动
 * dispose 不可改 world_editor.html 的 cancelMediaPlace，改用 tick 自检自愈：
 * 取消/保存/关闭面板都会 scene.remove(group) → 下一帧检测到 parent 为 null 即释放。
 * ========================================================================= */
(function () {
    'use strict';

    // 预览和保存后的对象使用同一份抽稀结果，调整尺寸时只更新变换矩阵。
    const MAX_POINTS = 50000;
    function createEditorSplat(data, span = 1) {
        const splat = GaussianSplatRenderer.createSplatNode(data, {
            maxPointSize: 10,
            initialCount: Math.min(20000, data.count),
            incrementPerFrame: Math.max(2000, Math.ceil(data.count / 120))
        });
        // 仅归一化点云子节点。编辑器读取、拖动、保存的都是根节点的实际尺寸。
        // 子节点自身的 scale 不缩放 position，贴地偏移也要乘相同系数。
        const radius = data.boundingSphere?.radius;
        const factor = radius > 0.01 ? span / (2 * radius) : span;
        splat.object3D.scale.setScalar(factor);
        splat.object3D.position.y = -(data.minY || 0) * factor;
        return splat;
    }

    let _group = null;      // 当前预览 group（即 mediaPreviewMesh）
    let _splat = null;      // 当前 splat 节点 { object3D, update, dispose, setProgressCallback }
    let _splatRoot = null;  // group 内承载 占位盒/点云 的子节点（scale = w/3,h/3,w/3）
    let _placeholder = null; // 占位盒 + 中心点 容器
    let _sprite = null;     // 进度文字精灵（固定在 group 下，不受尺寸缩放影响）
    let _token = 0;         // 竞态令牌：切换/取消后旧异步结果直接丢弃

    const _isCurrent = (t) => t === _token;

    function disposePreview() {
        _token++;
        if (_splat) {
            _splat.object3D.removeFromParent();
            try { _splat.dispose(); } catch (e) { console.warn('[3DGS预览] dispose 异常:', e); }
            _splat = null;
        }
        disposeObject3D(_placeholder);
        disposeObject3D(_sprite);
        _group = null; _splatRoot = null; _placeholder = null; _sprite = null;
    }

    // 固定尺寸进度文字精灵（CanvasTexture，r128 兼容）
    function _makeSprite() {
        const canvas = document.createElement('canvas');
        canvas.width = 512; canvas.height = 128;
        const ctx = canvas.getContext('2d');
        const tex = new THREE.CanvasTexture(canvas);
        tex.minFilter = THREE.LinearFilter;
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
            map: tex, transparent: true, depthTest: false, depthWrite: false
        }));
        sprite.scale.set(4, 1, 1);
        sprite.userData.canvas = canvas;
        sprite.userData.ctx = ctx;
        sprite.userData.tex = tex;
        return sprite;
    }

    function _setText(text) {
        if (!_sprite || _sprite.userData.lastText === text) return;
        _sprite.userData.lastText = text;
        const canvas = _sprite.userData.canvas;
        const ctx = _sprite.userData.ctx;
        const tex = _sprite.userData.tex;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        // 半透明圆角底
        ctx.fillStyle = 'rgba(15, 15, 35, 0.78)';
        ctx.beginPath();
        ctx.moveTo(24, 0);
        ctx.lineTo(canvas.width - 24, 0);
        ctx.quadraticCurveTo(canvas.width, 0, canvas.width, 24);
        ctx.lineTo(canvas.width, canvas.height - 24);
        ctx.quadraticCurveTo(canvas.width, canvas.height, canvas.width - 24, canvas.height);
        ctx.lineTo(24, canvas.height);
        ctx.quadraticCurveTo(0, canvas.height, 0, canvas.height - 24);
        ctx.lineTo(0, 24);
        ctx.quadraticCurveTo(0, 0, 24, 0);
        ctx.closePath();
        ctx.fill();
        // 文字
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 46px "Microsoft YaHei", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
        tex.needsUpdate = true;
    }

    window.editorGaussianCreatePreview = function (item, x, y, z, ry, w, h) {
        // 清理旧预览（连续放置不同文件时不泄漏 GPU 资源）
        disposePreview();

        const group = new THREE.Group();
        group.position.set(x, y, z);
        group.rotation.y = ry * Math.PI / 180;
        group.userData.isMediaPreview = true;
        _group = group;

        // 尺寸根节点：占位盒/点云放这里，scale 由面板尺寸驱动（w/3,h/3,w/3）
        const root = new THREE.Group();
        root.scale.set(w / 3, h / 3, w / 3);
        group.add(root);
        _splatRoot = root;

        // 占位（紫色线框盒 + 中心点，风格与原占位一致）
        const placeholder = new THREE.Group();
        placeholder.add(new THREE.Mesh(
            new THREE.BoxGeometry(3, 3, 3),
            new THREE.MeshBasicMaterial({ color: 0xa78bfa, wireframe: true })
        ));
        placeholder.add(new THREE.Mesh(
            new THREE.SphereGeometry(0.2, 12, 12),
            new THREE.MeshBasicMaterial({ color: 0xa78bfa })
        ));
        root.add(placeholder);
        _placeholder = placeholder;

        // 进度文字
        const sprite = _makeSprite();
        sprite.position.set(0, 2.4, 0);
        group.add(sprite);
        _sprite = sprite;
        _setText(adminText("加载中 0%", "Loading 0%"));

        const token = _token;
        const url = (item && item.url) || '';
        if (!url) { _setText(adminText("加载失败", "Load failed")); return group; }

        GaussianSplatLoader.loadPLY(url, {
            onDownload: function (p) {
                if (!_isCurrent(token)) return;
                _setText(p > 0 ? (adminText("下载中", "Downloading") + ' ') + Math.round(p * 70) + '%' : adminText("下载中 …", "Downloading…"));
            },
            onParse: function (p) {
                if (!_isCurrent(token)) return;
                _setText((adminText("解析中", "Parsing") + ' ') + Math.round(70 + p * 30) + '%');
            },
            maxPoints: MAX_POINTS
        }).then(function (data) {
            // 已取消（group 被 scene.remove）或已切换文件 → 静默丢弃
            if (!_isCurrent(token) || !_group || _group.parent === null) return;

            const splat = createEditorSplat(data, 3); // 预览根节点尺寸为 w/3、h/3、w/3
            _splat = splat;
            splat.setProgressCallback(function (p) {
                if (!_isCurrent(token)) return;
                if (p >= 1) {
                    // 上屏完成：移除进度文字
                    splat.setProgressCallback(null);
                    disposeObject3D(_sprite);
                    _sprite = null;
                } else {
                    _setText((adminText("渲染中", "Rendering") + ' ') + Math.round(p * 100) + '%');
                }
            });
            // 替换占位：移除线框盒与中心点，挂上真实点云（进度文字保留到上屏完成）
            disposeObject3D(_placeholder);
            _placeholder = null;
            _splatRoot.add(splat.object3D);
        }).catch(function (err) {
            if (!_isCurrent(token)) return;
            console.error('[3DGS预览] 加载失败:', err);
            _setText(adminText("加载失败", "Load failed"));
        });

        return group;
    };

    window.editorGaussianUpdatePreview = function (group, w, h) {
        if (!group || group !== _group || !_splatRoot) return;
        // 3DGS 尺寸公式：深度跟随宽度（w/3, h/3, w/3）
        _splatRoot.scale.set(w / 3, h / 3, w / 3);
    };

    // 每帧渲染前调用（world_editor.html animate 中 renderer.render 之前）
    function tickPreview(camera, renderer) {
        if (!_group) return;
        // 下载途中取消、加载失败后关闭也要释放占位和画布。
        if (!_group.parent) disposePreview();
        else if (_splat) _splat.update(camera, renderer);
    }

/* =========================================================================
 * 编辑器 3DGS 已保存对象真实渲染
 * 由 world_editor.html createMeshFromObject 的 gaussian_splat 分支调用：
 *   editorGaussianLoadIntoGroup(obj, group) - 异步加载 PLY，替换占位为真实点云
 * 点云中心对齐 + 尺寸归一化规则与 world3dgs.js 的 fitSplatToGroup 完全一致，
 * 保证编辑器所见 = 世界所得（同一 group.scale × 同一点云）。
 * 资源释放沿用 tick 自检自愈：刷新/删除对象 group 被 scene.remove → 下一帧 dispose。
 * ========================================================================= */
    // 编辑器内所有"已保存对象"splat 注册表（key: 'obj-'+id -> record）
    const records = new Map();

    // 简洁进度精灵（CanvasTexture，r128 兼容）
    function makeProgressSprite() {
        const canvas = document.createElement('canvas');
        canvas.width = 256; canvas.height = 64;
        const ctx = canvas.getContext('2d');
        const tex = new THREE.CanvasTexture(canvas);
        tex.minFilter = THREE.LinearFilter;
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
            map: tex, transparent: true, depthTest: false, depthWrite: false
        }));
        sprite.scale.set(3, 0.75, 1);
        sprite.userData.canvas = canvas;
        sprite.userData.ctx = ctx;
        sprite.userData.tex = tex;
        return sprite;
    }

    function setSpriteText(sprite, text) {
        if (!sprite || sprite.userData.lastText === text) return;
        sprite.userData.lastText = text;
        const canvas = sprite.userData.canvas;
        const ctx = sprite.userData.ctx;
        const tex = sprite.userData.tex;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(15, 15, 35, 0.78)';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 24px "Microsoft YaHei", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
        tex.needsUpdate = true;
    }

    function disposeObject3D(obj) {
        if (!obj) return;
        obj.removeFromParent();
        obj.traverse(function (node) {
            // Three.Sprite 内部四边形由所有精灵共享。
            if (!node.isSprite && node.geometry) { try { node.geometry.dispose(); } catch (e) {} }
            if (node.material) {
                const mats = Array.isArray(node.material) ? node.material : [node.material];
                mats.forEach(function (m) {
                    if (m.map) { try { m.map.dispose(); } catch (e) {} }
                    try { m.dispose(); } catch (e) {}
                });
            }
        });
    }

    // 移除占位视觉（线框盒/中心点）；keepSprite=true 时保留进度精灵（上屏阶段继续显示）
    function removePlaceholderVisuals(group, keepSprite) {
        if (!group) return;
        for (let i = group.children.length - 1; i >= 0; i--) {
            const child = group.children[i];
            if (!child.userData) continue;
            if (child.userData.gsPlaceholder || (child.userData.gsProgress && !keepSprite)) {
                disposeObject3D(child);
            }
        }
    }

    function disposeRecord(rec) {
        if (!rec || rec.disposed) return;
        rec.disposed = true;
        if (rec.splat) {
            rec.splat.object3D.removeFromParent();
            try { rec.splat.dispose(); } catch (e) { console.warn('[3DGS对象] dispose 异常:', e); }
            rec.splat = null;
        }
        if (rec.group) removePlaceholderVisuals(rec.group, false);
    }

    window.editorGaussianLoadIntoGroup = function (obj, group, onReady) {
        if (!obj || !group) return;

        // 同一对象重复加载（刷新场景）→ 释放旧记录，防 GPU 泄漏
        const id = (obj.id !== undefined && obj.id !== null) ? obj.id : obj.objectId;
        const key = 'obj-' + id;
        if (records.has(key)) {
            const old = records.get(key);
            if (old.group === group) return;
            disposeRecord(old);
            records.delete(key);
        }

        const url = obj.model_path || obj.url || '';
        if (!url || !window.GaussianSplatLoader || !window.GaussianSplatRenderer) return;

        const rec = { group, splat: null, disposed: false };
        records.set(key, rec);

        // 进度精灵（固定在 group 下，不受 group.scale 影响文字清晰度）
        const sprite = makeProgressSprite();
        rec.sprite = sprite;
        sprite.position.set(0, 2.2, 0);
        sprite.userData.gsProgress = true;
        group.add(sprite);
        setSpriteText(sprite, adminText("加载中 0%", "Loading 0%"));

        // 与世界内一致: 按重要度抽稀到 5 万点(与 world3dgs.js 相同预算), 编辑器所见 = 世界所得
        GaussianSplatLoader.loadPLY(url, {
            maxPoints: MAX_POINTS,
            onDownload: function (p) {
                if (rec.disposed) return;
                setSpriteText(sprite, p > 0 ? (adminText("下载中", "Downloading") + ' ') + Math.round(p * 70) + '%' : adminText("下载中 …", "Downloading…"));
            },
            onParse: function (p) {
                if (rec.disposed) return;
                setSpriteText(sprite, (adminText("解析中", "Parsing") + ' ') + Math.round(70 + p * 30) + '%');
            }
        }).then(function (data) {
            // 已释放/已刷新（group 出场景）→ 静默丢弃
            if (rec.disposed || group.parent === null) return;

            const splat = createEditorSplat(data);
            rec.splat = splat;

            // 等待期间镜头可能已经远离，保留范围巡检要求显示的占位。
            const show = group.userData._showReal !== false;
            splat.object3D.visible = sprite.visible = show;
            if (show) removePlaceholderVisuals(group, true);

            splat.setProgressCallback(function (p) {
                if (rec.disposed) return;
                if (p >= 1) {
                    // 上屏完成：移除进度精灵
                    splat.setProgressCallback(null);
                    disposeObject3D(sprite);
                    rec.sprite = null;
                } else {
                    setSpriteText(sprite, (adminText("渲染中", "Rendering") + ' ') + Math.round(p * 100) + '%');
                }
            });

            group.add(splat.object3D);
            if (onReady) onReady(group);
        }).catch(function (err) {
            if (rec.disposed) return;
            console.error('[3DGS对象] 加载失败:', url, err);
            setSpriteText(sprite, adminText("加载失败", "Load failed"));
        });
    };

    // 每帧驱动预览和已保存对象。占位模式跳过更新，防止 LOD 再次打开点云。
    window.onEditorGaussianTick = function (camera, renderer) {
        tickPreview(camera, renderer);
        records.forEach(function (rec, key) {
            if (rec.disposed) { records.delete(key); return; }
            if (!rec.group || rec.group.parent === null) {
                // 对象被删除/刷新（group 出场景）→ 自愈释放 GPU 资源
                disposeRecord(rec);
                records.delete(key);
                return;
            }
            const show = rec.group.userData._showReal !== false;
            if (rec.sprite) rec.sprite.visible = show;
            if (!show || !rec.group.visible) {
                if (rec.splat) rec.splat.object3D.visible = false;
                return;
            }
            if (rec.splat) {
                try { rec.splat.update(camera, renderer); } catch (e) {}
            }
        });
    };
})();
