/**
 * worldEditorGrouping.js
 * 世界编辑器 - 框选 + 编组 + 组整体拖动/复制/删除（M1）
 *
 * 功能：
 *  1. 框选：工具栏「框选」按钮（框选模式）或 Shift+左键拖拽，矩形框选多个对象
 *  2. 编组：选中 >=2 个对象 → 「编组」→ THREE.Group，可整体拖动/旋转/缩放
 *  3. 拖动结束自动烘焙保存（每个成员的世界变换写回数据库）
 *  4. 组感知复制：整组复制并自动重新编组，副本可直接整体拖动
 *  5. 组感知删除：删除组内任一对象 = 删除整组
 *  6. 解组：成员恢复独立（世界变换保持不变）
 *  7. 方向键整体移动：按 ↑↓←→ 移动所选对象（Shift 加速，跟随相机视角），保持编组关系
 *  8. 组变换数值面板：右侧属性面板显示组的位置/旋转/缩放输入框，精确控制整体变换（绕组中心旋转/缩放），无需拖拽
 *  9. 多选整体变换锚点：框选多个对象后点「移动/旋转/缩放」，gizmo 附着整体中心，拖动即整体变换全部选中对象
 *
 * 依赖（world_editor.html 提供，均为全局顶层声明，直接按标识符引用）：
 *  scene/camera/renderer/controls/transformControls/editMode/worldObjects/selectedObjects/API_BASE
 *  weT/weTp/showNotification/highlightObject/clearSelectionState/updateSelection/pickEditorObject/
 *  updateObjectList/updateStats/disposeObject3D/setEditMode/deleteSelected/loadWorldObjects
 *  THREE（r185）
 */
(function () {
    'use strict';

    // ===== 模块状态 =====
    let marqueeMode = false;        // 框选模式开关
    // 持久化编组后：组的 3D 容器由 worldObjectGroups.js 持有（恒等变换），
    // 这里只记录「当前激活哪个组」，整体变换一律走多选锚点（onAnchorObjectChange）。
    let activeGroupId = null;       // 当前激活的组 id（null = 未激活任何组）
    let groupMembers = [];          // 当前激活组的成员 worldObj 引用
    let _marqueeState = null;       // 框选进行中状态
    let _suppressClickUntil = 0;    // 框选结束后抑制 click 的截止时间
    let _bakeTimer = null;          // 烘焙保存防抖定时器
    let pendingBake = null;         // 保存发生变换时的成员，不能等计时器到点再读当前选择
    let saveTail = Promise.resolve();

    // ===== 对外暴露（HTML 按钮直接调用） =====
    window.toggleMarqueeMode = toggleMarqueeMode;
    window.groupSelected = groupSelected;
    window.ungroupActive = ungroupActive;
    window.copySelectedGroupAware = copySelectedGroupAware;
    window.deleteSelectedGroupAware = deleteSelectedGroupAware;
    window.cleanupEditorGroup = cleanupEditorGroup;
    window.applyGroupTransform = applyGroupTransform;
    // 供右侧面板三态判断（编组中优先显示组变换面板，不显示批量/单对象表单）
    window.__weGroupActive = function () { return !!activeGroupId; };
    // 供 worldObjectGroups.js 驱动（激活/退出组、查询当前组）
    window.WorldEditorGrouping = {
        activate: activateGroup,
        deactivate: deactivateGroup,
        activeId: function () { return activeGroupId; },
        members: function () { return groupMembers.slice(); },
        bake: function (silent) { bakeGroupAndSave(!!silent); },
        finishDrag: finishGroupDrag,
        saveObject: saveObject,
        flush: flushPendingBake
    };

    // ===== 初始化：轮询等待编辑器就绪后绑定事件 =====
    function tryInit() {
        try {
            if (typeof scene === 'undefined' || typeof camera === 'undefined' ||
                typeof renderer === 'undefined' || typeof controls === 'undefined' ||
                typeof transformControls === 'undefined' ||
                !scene || !camera || !renderer || !controls || !transformControls) {
                return false;
            }
        } catch (e) {
            // worldEditorGrouping.js 先于主脚本（let scene 等）加载，
            // 全局 let 变量此时处于 TDZ（typeof 同样抛 ReferenceError），
            // 返回 false 让 waitForEditor 稍后重试，避免整个模块崩溃
            return false;
        }
        bindEvents();
        return true;
    }
    (function waitForEditor() {
        try {
            if (!tryInit()) setTimeout(waitForEditor, 200);
        } catch (e) {
            // 任何未知异常都不能中断轮询
            setTimeout(waitForEditor, 200);
        }
    })();

    function bindEvents() {
        const container = document.getElementById('canvas-container');
        if (!container) return;

        // capture 阶段拦截 pointerdown：
        //  先于 OrbitControls（canvas target 阶段）执行，空白处启动框选并禁用它，阻止旋转视角
        renderer.domElement.addEventListener('pointerdown', onCanvasPointerDownCapture, true);

        // capture 阶段拦截 click：
        //  1) 框选拖拽结束后抑制后续 click（避免触发取消选择/点选）
        //  2) 组模式下点击组成员 → 保持整组选择（不切换到成员单选）
        container.addEventListener('click', onCapturedClick, true);

        // 方向键平移当前选择，不改变编组关系
        document.addEventListener('keydown', onGroupKeyDown);

        // 注入框选矩形样式 + 组变换面板
        injectMarqueeStyle();
        injectGroupPanel();

        // 多选整体变换锚点：gizmo 拖动时把变换应用到所有选中对象
        transformControls.addEventListener('objectChange', onAnchorObjectChange);
        // 包装全局选择/模式函数，保持锚点与选择状态同步
        wrapGlobalFunctions();
    }

    // ===== 框选 =====
    function toggleMarqueeMode() {
        marqueeMode = !marqueeMode;
        if (marqueeMode && editMode !== 'select') {
            setEditMode('select');
        }
        const btn = document.getElementById('ctb-marquee');
        if (btn) btn.classList.toggle('active', marqueeMode);
        showNotify(
            marqueeMode
                ? weT('group.marqueeOn', '🔲 框选模式已开启：在画布上拖拽矩形框选多个对象')
                : weT('group.marqueeOff', '🔲 框选模式已关闭'),
            'info'
        );
    }

    function onCanvasPointerDownCapture(e) {
        if (_marqueeState) return;
        if (e.button !== 0) return;                       // 仅左键
        _suppressClickUntil = 0;                         // 前次拖拽若没发 click，不应吞掉这次点击
        if (transformControls && transformControls.dragging) return; // gizmo 拖动中

        const shift = e.shiftKey;
        const shouldMarquee = marqueeMode || shift;       // 框选模式 或 Shift 临时框选
        if (!shouldMarquee) return;
        // Shift 拖缩放手柄用于单轴缩放，不能同时触发框选。
        if (transformControls?.object && transformControls.axis) return;

        // 点到对象 → 交给 click 正常选择；仅在空白处启动框选
        if (pickEditorObject(e.clientX, e.clientY)) return;

        // capture 先于 OrbitControls 执行：禁用后其 onPointerDown 直接 return，不进入旋转
        if (controls) controls.enabled = false;
        beginMarquee(e.clientX, e.clientY, shift);
    }

    function beginMarquee(clientX, clientY, append) {
        const container = document.getElementById('canvas-container');
        const crect = container.getBoundingClientRect();
        _marqueeState = {
            startX: clientX, startY: clientY, append: !!append,
            el: null, moved: false,
            cLeft: crect.left, cTop: crect.top   // 容器相对视口的偏移
        };
        const el = document.createElement('div');
        el.id = 'marquee-selector';
        el.style.display = 'none';
        container.appendChild(el);
        _marqueeState.el = el;
        if (controls) controls.enabled = false;           // 框选时暂停相机操作
        document.addEventListener('pointermove', onMarqueeMove);
        document.addEventListener('pointerup', onMarqueeUp);
    }

    function onMarqueeMove(e) {
        const s = _marqueeState;
        if (!s) return;
        const dx = e.clientX - s.startX;
        const dy = e.clientY - s.startY;
        if (Math.abs(dx) + Math.abs(dy) > 3) s.moved = true;
        const x = Math.min(s.startX, e.clientX) - s.cLeft;   // 视口坐标 → 容器局部坐标
        const y = Math.min(s.startY, e.clientY) - s.cTop;
        s.el.style.display = 'block';
        s.el.style.left = x + 'px';
        s.el.style.top = y + 'px';
        s.el.style.width = Math.abs(dx) + 'px';
        s.el.style.height = Math.abs(dy) + 'px';
        s.endX = e.clientX;
        s.endY = e.clientY;
    }

    function onMarqueeUp(e) {
        if (!_marqueeState) return;
        const s = _marqueeState;
        const viewport = s.moved && renderer.domElement.getBoundingClientRect();
        document.removeEventListener('pointermove', onMarqueeMove);
        document.removeEventListener('pointerup', onMarqueeUp);
        if (s.el && s.el.parentNode) s.el.parentNode.removeChild(s.el);
        _marqueeState = null;
        if (controls) controls.enabled = true;
        if (s.moved) finishMarquee(s, viewport);
    }

    function finishMarquee(s, viewport) {
        const rect = {
            left: Math.min(s.startX, s.endX),
            right: Math.max(s.startX, s.endX),
            top: Math.min(s.startY, s.endY),
            bottom: Math.max(s.startY, s.endY)
        };

        // 所有对象共用同一次画布测量和临时向量，先投影中心，只有命中才检查八角。
        const box = new THREE.Box3();
        const point = new THREE.Vector3();
        const hits = worldObjects.filter(function (obj) {
            return obj.mesh && testObjectInRect(obj.mesh, rect, viewport, box, point);
        });

        const previous = s.append ? new Set(selectedObjects) : null;
        if (!s.append) clearSelectionState();
        hits.forEach(function (obj) {
            if (previous && previous.has(obj)) return;
            selectedObjects.push(obj);
            highlightObject(obj.mesh, true);
        });
        // wrapGlobalFunctions 已在 updateSelection 后同步整体变换锚点。
        updateSelection();

        showNotify(
            hits.length
                ? weTp('group.selected', { count: hits.length }, '🔲 框选选中 ' + hits.length + ' 个对象')
                : weT('group.selectedNone', '🔲 框选未选中任何对象'),
            'info'
        );

        // 拖动超过阈值 → 抑制后续 click
        _suppressClickUntil = performance.now() + 300;
    }

    function testObjectInRect(mesh, rect, viewport, box, point) {
        box.setFromObject(mesh);
        if (box.isEmpty()) return false;
        box.getCenter(point).project(camera);
        if (point.z < -1 || point.z > 1) return false;
        const cx = (point.x + 1) * 0.5 * viewport.width + viewport.left;
        const cy = (1 - point.y) * 0.5 * viewport.height + viewport.top;
        if (!(cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom)) return false;

        // 保留原来的裁剪规则。跨越近远平面时，只用深度有效的角点计算屏幕包围盒。
        const min = box.min, max = box.max;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < 8; i++) {
            point.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).project(camera);
            if (point.z < -1 || point.z > 1) continue;
            const sx = (point.x + 1) * 0.5 * viewport.width + viewport.left;
            const sy = (1 - point.y) * 0.5 * viewport.height + viewport.top;
            if (sx < minX) minX = sx;
            if (sx > maxX) maxX = sx;
            if (sy < minY) minY = sy;
            if (sy > maxY) maxY = sy;
        }
        return minX <= rect.right && maxX >= rect.left && minY <= rect.bottom && maxY >= rect.top;
    }

    // ===== 组激活 / 退出（持久化编组）=====
    // 组的 3D 容器恒等变换（成员坐标 == 世界坐标），整体平移/旋转/缩放走多选锚点。
    /**
     * 激活一个组：选中全部成员、gizmo 附着包围盒中心、右侧切成组变换面板。
     * @param {string} groupId world_object_groups.id
     */
    function activateGroup(groupId) {
        if (!groupId || !window.WorldObjectGroups) return;
        const members = window.WorldObjectGroups.membersOf(groupId);
        if (!members.length) {
            showNotify(weT('group.emptyGroup', '⚠️ 该编组没有成员'), 'info');
            return;
        }
        if (activeGroupId !== groupId) flushPendingBake(true);

        activeGroupId = groupId;
        groupMembers = members.slice();

        // 勾选整组后再点定位，已有成员无需重新合批、拆批和创建高亮材质。
        const added = new Set(members);
        for (const obj of selectedObjects) {
            if (!added.delete(obj) && obj?.mesh) highlightObject(obj.mesh, false);
        }
        selectedObjects = members.slice();
        for (const obj of added) {
            if (obj.mesh && !window.EditorObjectLock?.isLocked(obj)) highlightObject(obj.mesh, true);
        }

        // 保留当前工具，连续旋转或缩放不同编组时无需重新切换。
        const btn = document.getElementById('ctb-group');
        if (btn) btn.classList.add('active');

        // updateSelection 内部对多选 detach；包装器随后 syncTransformAnchor 建立包围盒锚点
        updateSelection();
        syncGroupPanelUI();
    }

    /**
     * 退出组模式（不销毁组本身）。
     * @param {string} [groupId] 只在当前激活的组等于它时才退出
     */
    function deactivateGroup(groupId) {
        if (!activeGroupId) return;
        if (groupId && activeGroupId !== groupId) return;

        // 仅浏览/选中编组没有变换，无需向服务器发送每个成员的 PUT。
        flushPendingBake(true);

        transformControls.detach();
        destroyTransformAnchor();
        activeGroupId = null;
        groupMembers = [];
        const btn = document.getElementById('ctb-group');
        if (btn) btn.classList.remove('active');
        syncGroupPanelUI();
    }

    // 兼容旧调用（框选后点「组整体」等场景）
    function selectGroupAsWhole() {
        if (activeGroupId) activateGroup(activeGroupId);
    }

    // ===== 编组 / 解组（转交 worldObjectGroups.js：建组要落库、列表要成树）=====
    function groupSelected() {
        if (!window.WorldObjectGroups) {
            showNotify(('❌ ' + adminText("编组模块未加载，请刷新页面", "Reload to enable grouping.")), 'error');
            return;
        }
        // 规则：选中的对象已在别的组里 → 提示并禁止（不做「组内再分组」）
        window.WorldObjectGroups.createFromSelection();
    }

    function ungroupActive() {
        if (!activeGroupId) {
            showNotify(weT('group.noGroup', '⚠️ 没有选中的编组'), 'info');
            return;
        }
        window.WorldObjectGroups.release(activeGroupId);
    }

    // ===== 烘焙保存（组/多选锚点拖动结束自动写库） =====
    function finishGroupDrag() {
        if (activeGroupId) refreshGroupPanelValues();
        bakeGroupAndSave();
    }

    function bakeGroupAndSave(silent) {
        const members = activeGroupId && groupMembers.length ? groupMembers : selectedObjects;
        if (!members.length) return;
        if (pendingBake && (pendingBake.members.length !== members.length ||
            pendingBake.members.some((member, i) => member !== members[i]))) {
            flushPendingBake(true);
        }
        clearTimeout(_bakeTimer);
        pendingBake = { members: members.slice(), silent: !!silent };
        _bakeTimer = setTimeout(flushPendingBake, 250);
    }

    // 先快照再排队，连续拖动同一物体的旧请求不能晚于新位置落库。
    function queueSave(write) {
        const result = saveTail.then(write);
        saveTail = result.catch(() => {});
        return result;
    }

    function putObject(id, body) {
        return fetch(API_BASE + '/objects/' + id, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(r => r.json());
    }

    function saveObject(id, updates) {
        flushPendingBake(true);
        return queueSave(() => putObject(id, updates));
    }

    function flushPendingBake(silent) {
        if (!pendingBake) return saveTail;
        clearTimeout(_bakeTimer);
        _bakeTimer = null;
        const pending = pendingBake;
        pendingBake = null;
        return doBakeMembers(pending.members, silent || pending.silent);
    }

    // 用显式成员列表烘焙（退出组时要在清空 groupMembers 之前同步调用）
    async function doBakeMembers(members, silent) {
        if (!members || !members.length) return;
        const updates = members.map(function (obj) {
            if (!obj) return null;
            let pos, quat, scale;
            if (obj.mesh) {
                pos = new THREE.Vector3();
                quat = new THREE.Quaternion();
                scale = new THREE.Vector3();
                obj.mesh.getWorldPosition(pos);
                obj.mesh.getWorldQuaternion(quat);
                obj.mesh.getWorldScale(scale);
            } else {
                // 【2026-11-18】未加载成员没有 mesh，原代码在这里直接抛 TypeError
                //（mesh.getWorldPosition of null）→ 拖组/切组的落库整批失败。
                // 改用数据字段：它们可能已被整体拖动/旋转写回。
                pos = objVec3(obj);
                quat = objQuat(obj);
                scale = objScl(obj);
            }
            const euler = new THREE.Euler().setFromQuaternion(quat, 'XYZ');
            return {
                id: obj.id,
                body: {
                    position_x: pos.x, position_y: pos.y, position_z: pos.z,
                    rotation_x: euler.x, rotation_y: euler.y, rotation_z: euler.z,
                    scale_x: scale.x, scale_y: scale.y, scale_z: scale.z
                }
            };
        }).filter(Boolean);
        const isGroup = !!activeGroupId;
        return queueSave(async () => {
            // 现有接口每次只写一个变换，大组限制在途请求，避免同时发出上千个 PUT。
            let next = 0, failed = 0;
            async function worker() {
                while (next < updates.length) {
                    const u = updates[next++];
                    try {
                        const result = await putObject(u.id, u.body);
                        if (!result?.success) failed++;
                    } catch (e) { failed++; }
                }
            }
            await Promise.all(Array.from({ length: Math.min(6, updates.length) }, worker));
            if (failed) {
                showNotify(weTp('group.saveFailed', { count: failed }, '❌ ' + failed + ' 个对象变换保存失败'), 'error');
            } else if (!silent) {
                const count = updates.length;
                showNotify(isGroup
                    ? weTp('group.saved', { count }, '💾 组变换已保存 (' + count + ' 个对象)')
                    : weTp('group.savedMulti', { count }, '💾 整体变换已保存 (' + count + ' 个对象)'), 'success');
            }
        });
    }

    // ===== 组感知复制 =====
    async function copySelectedGroupAware() {
        if (selectedObjects.length === 0) {
            showNotify(weT('copy.selectObjectFirst', '⚠️ 请先选择对象'), 'info');
            return;
        }
        // 判断是否整组复制：当前选择 == 全部组成员
        const isGroupCopy = !!(activeGroupId && groupMembers.length &&
            groupMembers.every(function (m) { return selectedObjects.indexOf(m) >= 0; }) &&
            selectedObjects.every(function (o) { return groupMembers.indexOf(o) >= 0; }));
        const originals = isGroupCopy ? groupMembers.slice() : selectedObjects.slice();

        try {
            const newIds = [];
            for (let i = 0; i < originals.length; i++) {
                const obj = originals[i];
                const body = { offset_x: 0, offset_z: 0 };
                // 传 mesh 实际世界变换，避免数据库位置滞后（拖动保存延迟）导致副本回到旧位置
                if (obj && obj.mesh) {
                    const pos = new THREE.Vector3();
                    const quat = new THREE.Quaternion();
                    const scl = new THREE.Vector3();
                    obj.mesh.getWorldPosition(pos);
                    obj.mesh.getWorldQuaternion(quat);
                    obj.mesh.getWorldScale(scl);
                    const euler = new THREE.Euler().setFromQuaternion(quat, 'XYZ');
                    body.position_x = pos.x;
                    body.position_y = pos.y;
                    body.position_z = pos.z;
                    body.rotation_x = euler.x;
                    body.rotation_y = euler.y;
                    body.rotation_z = euler.z;
                    body.scale_x = scl.x;
                    body.scale_y = scl.y;
                    body.scale_z = scl.z;
                }
                const resp = await fetch(API_BASE + '/objects/' + obj.id + '/copy', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
                const data = await resp.json();
                if (!data.success) throw new Error(data.error || 'copy failed');
                newIds.push(data.object.id);
            }
            // 重载场景（内部会 cleanupEditorGroup 拆除旧组）
            await loadWorldObjects();

            // 选中副本
            const copies = newIds.map(function (id) {
                return worldObjects.find(function (o) { return o.id === id; });
            }).filter(Boolean);
            if (copies.length) {
                selectedObjects = copies.slice();
                copies.forEach(function (obj) {
                    if (obj.mesh) highlightObject(obj.mesh, true);
                });
                updateSelection();
                // 副本原位复制后 gizmo 直接附着，复制完即可拖动到目标位置
                syncTransformAnchor();
            }
            // 整组复制 → 副本自动成组（走后端落库，列表里立刻出现新组）
            if (isGroupCopy && copies.length >= 2) {
                selectedObjects = copies.slice();
                copies.forEach(function (obj) { if (obj.mesh) highlightObject(obj.mesh, true); });
                if (window.WorldObjectGroups) window.WorldObjectGroups.createFromSelection();
            }
            showNotify(weTp('copy.copied', { count: originals.length }, '✅ 已复制 ' + originals.length + ' 个对象'), 'success');
            updateObjectList();
        } catch (error) {
            console.error('复制失败:', error);
            showNotify(weTp('copy.copyFailed', { error: error.message }, '❌ 复制失败: ' + error.message), 'error');
        }
    }

    // ===== 组感知删除 =====
    async function deleteSelectedGroupAware() {
        // 组模式下：删除组内任一对象 = 删除整组
        const inGroup = selectedObjects.filter(function (o) {
            return activeGroupId && groupMembers.indexOf(o) >= 0;
        });
        if (inGroup.length > 0 && groupMembers.length > 0) {
            const count = groupMembers.length;
            if (!confirm(weTp('group.deleteConfirm', { count: count }, '确定要删除组内 ' + count + ' 个对象吗？'))) return;
            const groupIdToRelease = activeGroupId;
            try {
                for (let i = 0; i < groupMembers.length; i++) {
                    // 【2026-11-15】出生点是系统对象，跳过：后端并无这条记录（只会 404），
                    // 但本地移除会让玩家当场失去落点。
                    if (groupMembers[i].id === 'spawn_point') continue;
                    const resp = await fetch(API_BASE + '/objects/' + groupMembers[i].id, { method: 'DELETE' });
                    const data = await resp.json();
                    if (!data.success) throw new Error(data.error || 'delete failed');
                }
                // 移除本地引用与场景对象
                groupMembers.forEach(function (obj) {
                    if (obj.id === 'spawn_point') return;   // 出生点保留在场景与世界列表里
                    const idx = worldObjects.indexOf(obj);
                    if (idx >= 0) worldObjects.splice(idx, 1);
                    if (obj.mesh) {
                        if (obj.mesh.parent) obj.mesh.parent.remove(obj.mesh);
                        disposeObject3D(obj.mesh, obj.type === 'uploaded_model');
                    }
                });
                // 组里成员全删了 → 组记录也要删掉，否则列表留下空组
                if (groupIdToRelease) {
                    try {
                        await fetch(API_BASE + '/object-groups/' + groupIdToRelease, { method: 'DELETE' });
                    } catch (e) { /* 组已不存在也无所谓 */ }
                    if (window.WorldObjectGroups) {
                        window.WorldObjectGroups.state.groups =
                            window.WorldObjectGroups.state.groups.filter(function (g) { return g.id !== groupIdToRelease; });
                        const c = window.WorldObjectGroups.containerOf(groupIdToRelease);
                        if (c && c.parent) c.parent.remove(c);
                        window.WorldObjectGroups.state.containers.delete(groupIdToRelease);
                    }
                }
                activeGroupId = null;
                groupMembers = [];
                selectedObjects = [];
                transformControls.detach();
                const btn = document.getElementById('ctb-group');
                if (btn) btn.classList.remove('active');
                updateSelection();
                updateStats();
                updateObjectList();
                syncGroupPanelUI();
                showNotify(weTp('group.deleted', { count: count }, '🗑️ 已删除 ' + count + ' 个对象'), 'success');
            } catch (error) {
                console.error('删除失败:', error);
                showNotify(weTp('group.deleteFailed', { error: error.message }, '❌ 删除失败: ' + error.message), 'error');
            }
            return;
        }
        // 普通删除 → 原逻辑
        await deleteSelected();
    }

    // ===== 清理（loadWorldObjects 重建前调用） =====
    function cleanupEditorGroup() {
        destroyTransformAnchor(); // 世界重载前清掉多选锚点
        // 持久化编组：所有组容器由 worldObjectGroups.js 持有，成员归还场景后统一 dispose
        if (window.WorldObjectGroups) {
            window.WorldObjectGroups.cleanupAll();
        }
        activeGroupId = null;
        groupMembers = [];
        transformControls.detach();
        const btn = document.getElementById('ctb-group');
        if (btn) btn.classList.remove('active');
        syncGroupPanelUI();
    }

    // ===== 多选整体变换锚点（框选多个 → 点移动/旋转/缩放 → gizmo 整体变换） =====
    let transformAnchor = null;     // 虚拟锚点（选中对象包围盒中心）
    let anchorMembers = [];         // 锚点变换涉及的成员
    let anchorStart = null;         // 锚点初始变换
    let memberStart = {};           // 成员初始本地变换

    /* ---- 未加载成员的变换兜底（2026-11-18）----
     * 组常见上千个对象，流式加载只把相机附近的拉进来（loadDistance 200m），
     * 其余 obj.mesh 为空。原实现直接 `const mesh = obj.mesh; mesh.getWorldPosition()`
     * 会抛 TypeError，导致「拖组」或「切组落库」直接失败；锚点也会因为只统计
     * 少量已加载对象而飞到远处。这里统一用数据库位置字段兜底。 */
    function _pnum(v, d) {
        return (typeof v === 'number' && isFinite(v)) ? v : (typeof d === 'number' ? d : 0);
    }
    function objVec3(obj) {
        const d = (obj && obj.data) || {};
        return new THREE.Vector3(
            _pnum(obj && obj.position_x, d.position_x),
            _pnum(obj && obj.position_y, d.position_y),
            _pnum(obj && obj.position_z, d.position_z)
        );
    }
    function objQuat(obj) {
        const d = (obj && obj.data) || {};
        const e = new THREE.Euler(
            _pnum(obj && obj.rotation_x, d.rotation_x),
            _pnum(obj && obj.rotation_y, d.rotation_y),
            _pnum(obj && obj.rotation_z, d.rotation_z), 'XYZ');
        return new THREE.Quaternion().setFromEuler(e);
    }
    function objScl(obj) {
        const d = (obj && obj.data) || {};
        return new THREE.Vector3(
            _pnum(obj && obj.scale_x, _pnum(d.scale_x, 1)),
            _pnum(obj && obj.scale_y, _pnum(d.scale_y, 1)),
            _pnum(obj && obj.scale_z, _pnum(d.scale_z, 1))
        );
    }
    const transformEuler = new THREE.Euler();
    function setObjTransform(obj, pos, quat, scl) {
        const e = obj.mesh?.rotation.order === 'XYZ' ? obj.mesh.rotation : transformEuler.setFromQuaternion(quat, 'XYZ');
        const d = obj.data || (obj.data = {});
        obj.position_x = d.position_x = pos.x;
        obj.position_y = d.position_y = pos.y;
        obj.position_z = d.position_z = pos.z;
        obj.rotation_x = d.rotation_x = e.x;
        obj.rotation_y = d.rotation_y = e.y;
        obj.rotation_z = d.rotation_z = e.z;
        obj.scale_x = d.scale_x = scl.x;
        obj.scale_y = d.scale_y = scl.y;
        obj.scale_z = d.scale_z = scl.z;
    }

    function createTransformAnchor() {
        if (selectedObjects.length < 2) { destroyTransformAnchor(); return; }
        // 组容器恒等，优先使用当前网格坐标。未加载的成员沿用持久化坐标。
        // 编组中心和面板保持一致，避免首次拖动后旋转轴突然移到另一高度。
        const finalCenter = selectionCenter(selectedObjects, !!activeGroupId);
        if (!finalCenter) { destroyTransformAnchor(); return; }

        if (!transformAnchor) {
            transformAnchor = new THREE.Object3D();
            scene.add(transformAnchor);
        }
        transformAnchor.position.copy(finalCenter);
        transformAnchor.quaternion.set(0, 0, 0, 1);
        transformAnchor.scale.set(1, 1, 1);

        anchorMembers = selectedObjects.slice();
        anchorStart = {
            pos: transformAnchor.position.clone(),
            quat: transformAnchor.quaternion.clone(),
            scl: transformAnchor.scale.clone()
        };
        memberStart = {};
        anchorMembers.forEach(function (obj) {
            if (!obj) return;
            const mesh = obj.mesh;
            // 未加载成员也要记初始变换，否则整体拖动时它留在原地、组就散了
            memberStart[obj.id] = mesh
                ? { pos: mesh.position.clone(), quat: mesh.quaternion.clone(), scl: mesh.scale.clone(), noMesh: false }
                : { pos: objVec3(obj), quat: objQuat(obj), scl: objScl(obj), noMesh: true };
        });

        transformControls.attach(transformAnchor);
        if (editMode === 'rotate') transformControls.setMode('rotate');
        else if (editMode === 'scale') transformControls.setMode('scale');
        else transformControls.setMode('translate');
    }

    function destroyTransformAnchor() {
        if (!transformAnchor) return;
        if (transformControls && transformControls.object === transformAnchor) {
            transformControls.detach();
        }
        transformAnchor.removeFromParent();
        transformAnchor = null;
        anchorMembers = [];
        anchorStart = null;
        memberStart = {};
    }

    // gizmo 拖动中：把锚点增量变换应用到所有成员（绕中心旋转/缩放 + 平移）
    function onAnchorObjectChange() {
        if (!transformAnchor || !anchorStart || !anchorMembers.length) return;
        const dPos = new THREE.Vector3().subVectors(transformAnchor.position, anchorStart.pos);
        const dQuat = new THREE.Quaternion().multiplyQuaternions(transformAnchor.quaternion, anchorStart.quat.clone().invert());
        const dScl = new THREE.Vector3(
            transformAnchor.scale.x / anchorStart.scl.x,
            transformAnchor.scale.y / anchorStart.scl.y,
            transformAnchor.scale.z / anchorStart.scl.z
        );
        // 三个中间量只在本次拖动回调里复用，成员的持久值均通过 copy 或数字字段写入。
        const rel = new THREE.Vector3(), newQuat = new THREE.Quaternion(), finalScl = new THREE.Vector3();
        anchorMembers.forEach(function (obj) {
            const s = memberStart[obj.id];
            if (!s) return;
            rel.subVectors(s.pos, anchorStart.pos);
            rel.multiply(dScl);
            rel.applyQuaternion(dQuat);
            const newPos = rel.add(anchorStart.pos).add(dPos);
            newQuat.multiplyQuaternions(dQuat, s.quat);
            const mesh = obj.mesh;
            finalScl.copy(s.scl).multiply(dScl);
            if (mesh) {
                mesh.position.copy(newPos);
                mesh.quaternion.copy(newQuat);
                mesh.scale.copy(finalScl);
            }
            // 【2026-11-18 修】无论有没有 mesh 都同步回对象数据。
            // 原先只动 mesh、不更新 obj.position_x/z，拖完以后再点这个组，
            // createTransformAnchor 用「位置中心」算出来的还是拖动前的坐标，
            // gizmo 就留在原地、跟模型差出两百多米。
            setObjTransform(obj, newPos, newQuat, finalScl);
        });
        if (transformControls?.object === transformAnchor) transformControls.update?.();
    }

    // 根据 编辑模式 + 选择状态 同步锚点（select=移动，rotate/scale 同理）
    function syncTransformAnchor() {
        if (typeof editMode === 'undefined') {
            destroyTransformAnchor();
            return;
        }
        if (selectedObjects.length >= 2 && transformControls) {
            createTransformAnchor();
        } else {
            destroyTransformAnchor();
        }
    }

    // 包装全局函数：选择/模式/世界重载变化后保持锚点同步
    function wrapGlobalFunctions() {
        if (typeof window.updateSelection === 'function' && !window.updateSelection.__groupWrapped) {
            const orig = window.updateSelection;
            const wrapper = function () {
                orig.apply(null, arguments);
                syncTransformAnchor();
            };
            wrapper.__groupWrapped = true;
            window.updateSelection = wrapper;
        }
        if (typeof window.setEditMode === 'function' && !window.setEditMode.__groupWrapped) {
            const orig = window.setEditMode;
            const wrapper = function (mode) {
                orig.apply(null, arguments);
                syncTransformAnchor();
            };
            wrapper.__groupWrapped = true;
            window.setEditMode = wrapper;
        }
        if (typeof window.loadWorldObjects === 'function' && !window.loadWorldObjects.__groupWrapped) {
            const orig = window.loadWorldObjects;
            const wrapper = async function () {
                await flushPendingBake(true);
                destroyTransformAnchor();
                return orig.apply(null, arguments);
            };
            wrapper.__groupWrapped = true;
            window.loadWorldObjects = wrapper;
        }
    }

    // ===== 方向键整体移动 =====
    function onGroupKeyDown(e) {
        const key = e.key;
        if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
        // 焦点在输入框/下拉框/文本域时忽略（避免干扰搜索、表单输入）
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
        if (transformControls && transformControls.dragging) return; // gizmo 拖动中不响应
        if (!selectedObjects.length && !activeGroupId) return;
        e.preventDefault(); // 阻止方向键滚动页面

        const delta = getScreenMoveDelta(key, e.shiftKey ? 2 : 0.5);
        if (!delta) return;

        if (selectedObjects.length > 1) {
            // 普通多选与编组同样平移。只移动锚点，沿用原始快照计算一次变换。
            if (!transformAnchor) return;
            transformAnchor.position.add(delta);
            onAnchorObjectChange();
        } else {
            const obj = selectedObjects[0];
            if (!obj?.mesh) return;
            obj.mesh.position.add(delta);
            setObjTransform(obj, obj.mesh.position, obj.mesh.quaternion, obj.mesh.scale);
            updateTransformFieldsOnly(obj);
        }
        bakeGroupAndSave(true);
        refreshGroupPanelValues();
    }

    // 屏幕方向键 → 世界坐标位移（跟随相机视角，始终"屏幕上下左右"）
    function getScreenMoveDelta(key, step) {
        const dir = new THREE.Vector3();
        camera.getWorldDirection(dir);
        const forward = new THREE.Vector3(dir.x, 0, dir.z); // 相机朝向投影到地面
        if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1); // 垂直俯视兜底
        forward.normalize();
        const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
        const delta = new THREE.Vector3();
        if (key === 'ArrowUp') delta.addScaledVector(forward, step);
        else if (key === 'ArrowDown') delta.addScaledVector(forward, -step);
        else if (key === 'ArrowRight') delta.addScaledVector(right, step);
        else if (key === 'ArrowLeft') delta.addScaledVector(right, -step);
        return delta;
    }

    // ===== 组变换数值面板（整体移动/旋转/缩放，无需拖拽） =====
    function injectGroupPanel() {
        if (document.getElementById('group-transform-panel')) return;
        const content = document.getElementById('right-props-content');
        if (!content) return;
        const div = document.createElement('div');
        div.id = 'group-transform-panel';
        div.style.display = 'none';
        div.style.border = '1px solid rgba(102,126,234,0.35)';
        div.style.borderRadius = '8px';
        div.style.padding = '10px';
        div.style.margin = '8px';
        div.style.background = 'rgba(102,126,234,0.08)';
        div.innerHTML =
            ('<div style="font-weight:bold;color:#38ef7d;margin-bottom:8px;">📦 ' + adminLabel("编组变换（整体）", "Group transform") + '</div>') +
            '<div class="right-prop-group">' +
            ('  <div class="right-prop-label">' + adminLabel("位置 (X, Y, Z)", "Position (X, Y, Z)") + '</div>') +
            '  <div class="right-prop-row">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-x" placeholder="X">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-y" placeholder="Y">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-z" placeholder="Z">' +
            '  </div>' +
            '</div>' +
            '<div class="right-prop-group">' +
            ('  <div class="right-prop-label">' + adminLabel("相对旋转 (X, Y, Z) °", "Relative rotation (X, Y, Z) °") + '</div>') +
            '  <div class="right-prop-row">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-rx" placeholder="X°">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-ry" placeholder="Y°">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-rz" placeholder="Z°">' +
            '  </div>' +
            '</div>' +
            '<div class="right-prop-group">' +
            ('  <div class="right-prop-label">' + adminLabel("缩放倍数 (X, Y, Z)", "Scale (X, Y, Z)") + '</div>') +
            '  <div class="right-prop-row">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-sx" placeholder="X" min="0.01">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-sy" placeholder="Y" min="0.01">' +
            '    <input type="number" step="0.01" class="right-prop-input" id="group-prop-sz" placeholder="Z" min="0.01">' +
            '  </div>' +
            '</div>' +
            '<button class="right-prop-apply-btn" onclick="applyGroupTransform()" ' +
            'style="width:100%;margin-top:6px;padding:10px;background:linear-gradient(135deg,#667eea,#764ba2);font-size:13px;font-weight:bold;">' +
            ('✅ ' + adminText("应用组变换（移动/旋转/缩放）", "Apply group transform") + '</button>') +
            ('<div style="margin-top:6px;color:#bbb;font-size:11px;">' + adminLabel("方向键微调，Shift 加速。缩放时按住 Shift 可沿单轴缩放。", "Nudge with arrows. Hold Shift to accelerate or scale a single axis.") + '</div>');
        content.insertBefore(div, content.firstChild);
    }

    // 组面板与普通属性面板的显隐切换 + 数值填充
    // 面板形态统一交给 world_editor.html 的 setRightPropsMode / refreshRightPanelForSelection 管，
    // 避免两处各写一套 display 逻辑互相覆盖（属性面板收起后组面板也会被一起藏起来）。
    function syncGroupPanelUI() {
        const panel = document.getElementById('group-transform-panel');
        if (!panel) return;
        if (activeGroupId) {
            panel.style.display = 'block';
            if (typeof window.setRightPropsMode === 'function') {
                window.setRightPropsMode('group');
            } else {
                const empty = document.getElementById('right-props-empty');
                const form = document.getElementById('right-props-form');
                if (empty) empty.style.display = 'none';
                if (form) form.style.display = 'none';
            }
            refreshGroupPanelValues();
        } else {
            panel.style.display = 'none';
            if (typeof window.refreshRightPanelForSelection === 'function') {
                window.refreshRightPanelForSelection();
            } else {
                const empty = document.getElementById('right-props-empty');
                const form = document.getElementById('right-props-form');
                if (selectedObjects.length === 1 && typeof updateRightPropsPanel === 'function') {
                    if (empty) empty.style.display = 'none';
                    if (form) form.style.display = 'block';
                    updateRightPropsPanel(selectedObjects[0]);
                } else {
                    if (empty) empty.style.display = 'block';
                    if (form) form.style.display = 'none';
                }
            }
        }
    }

    function selectionCenter(members, isGroup) {
        const mean = new THREE.Vector3();
        const box = isGroup ? null : new THREE.Box3();
        const part = isGroup ? null : new THREE.Box3();
        let count = 0;
        for (const obj of members) {
            if (!obj) continue;
            const p = obj.mesh ? obj.mesh.position : objVec3(obj);
            if (Number.isFinite(p.lengthSq())) { mean.add(p); count++; }
            if (!box || !obj.mesh) continue;
            try {
                part.setFromObject(obj.mesh);
                if (!part.isEmpty() && Number.isFinite(part.min.lengthSq() + part.max.lengthSq())) box.union(part);
            } catch (e) { /* 个别无效几何不影响其他成员 */ }
        }
        if (count) mean.divideScalar(count);
        if (box && !box.isEmpty()) {
            const center = box.getCenter(new THREE.Vector3());
            // 普通多选仍用外接盒中心，保留对极端偏轴模型的兜底。
            if (count < 2 || center.distanceTo(mean) <= 80) return center;
        }
        return count ? mean : null;
    }

    function groupAnchorCenter() {
        return transformAnchor ? transformAnchor.position.clone() : selectionCenter(groupMembers, true);
    }

    function refreshGroupPanelValues() {
        if (!activeGroupId) return;
        const c = groupAnchorCenter();
        if (c) {
            setGroupInput('group-prop-x', c.x);
            setGroupInput('group-prop-y', c.y);
            setGroupInput('group-prop-z', c.z);
        }
        // 旋转/缩放按「相对增量」处理：每次应用后归零/归一，避免与绝对值输入语义打架
        setGroupInput('group-prop-rx', 0);
        setGroupInput('group-prop-ry', 0);
        setGroupInput('group-prop-rz', 0);
        setGroupInput('group-prop-sx', 1);
        setGroupInput('group-prop-sy', 1);
        setGroupInput('group-prop-sz', 1);
    }
    function setGroupInput(id, v) {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = (+v).toFixed(2);
        el.dataset.displayValue = el.value;
    }

    // 应用组变换：位置为绝对锚点，旋转和缩放为相对增量
    function applyGroupTransform() {
        if (!activeGroupId || !groupMembers.length) {
            showNotify(weT('group.noGroup', '⚠️ 当前没有编组'), 'info');
            return;
        }
        const center = groupAnchorCenter();
        if (!center) {
            showNotify(('❌ ' + adminText("无法计算编组中心（成员几何体异常）", "Cannot calculate group center. Check member geometry.")), 'error');
            return;
        }
        const num = function (id, dft) {
            const el = document.getElementById(id);
            // 未改过的坐标沿用完整精度，避免只填角度时按显示的小数位移动整组。
            if (el && el.value === el.dataset.displayValue) return dft;
            const v = parseFloat(el ? el.value : '');
            return isFinite(v) ? v : dft;
        };

        const target = new THREE.Vector3(
            num('group-prop-x', center.x),
            num('group-prop-y', center.y),
            num('group-prop-z', center.z)
        );
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(
            THREE.MathUtils.degToRad(num('group-prop-rx', 0)),
            THREE.MathUtils.degToRad(num('group-prop-ry', 0)),
            THREE.MathUtils.degToRad(num('group-prop-rz', 0)),
            'XYZ'
        ));
        const scl = new THREE.Vector3(
            Math.max(0.01, num('group-prop-sx', 1)),
            Math.max(0.01, num('group-prop-sy', 1)),
            Math.max(0.01, num('group-prop-sz', 1))
        );

        groupMembers.forEach(function (obj) {
            const mesh = obj && obj.mesh;
            if (!mesh) return;
            const rel = new THREE.Vector3().subVectors(mesh.position, center);
            rel.multiply(scl);
            rel.applyQuaternion(q);
            mesh.position.copy(target).add(rel);
            mesh.quaternion.premultiply(q);
            mesh.scale.set(mesh.scale.x * scl.x, mesh.scale.y * scl.y, mesh.scale.z * scl.z);
            setObjTransform(obj, mesh.position, mesh.quaternion, mesh.scale);
        });

        syncTransformAnchor();      // 重建锚点与起始快照，避免下次拖动跳变
        bakeGroupAndSave();
        refreshGroupPanelValues();
    }

    // ===== capture 阶段 click 拦截 =====
    function onCapturedClick(e) {
        // 1. 框选拖拽结束后的 click 抑制
        if (performance.now() < _suppressClickUntil) {
            e.stopImmediatePropagation();
            _suppressClickUntil = 0;
            return;
        }
        // 2. 组模式下点击组成员 → 保持整组选择
        if (activeGroupId && !e.ctrlKey && !e.metaKey &&
            e.target === renderer.domElement) {
            const hit = pickEditorObject(e.clientX, e.clientY);
            if (hit && groupMembers.indexOf(hit) >= 0) {
                e.stopImmediatePropagation();
                // 组模式保证全体成员已选中，只有额外加选了其他对象才需恢复选择。
                if (selectedObjects.length !== groupMembers.length) selectGroupAsWhole();
            }
        }
    }

    // ===== 工具函数 =====
    function weT(key, fallback) {
        return typeof window.weT === 'function' ? window.weT(key, fallback) : fallback;
    }
    function weTp(key, params, fallback) {
        return typeof window.weTp === 'function' ? window.weTp(key, params, fallback) : fallback;
    }
    function showNotify(message, type) {
        if (typeof window.showNotification === 'function') {
            window.showNotification(message, type);
        } else {
            console.log('[编组]', message);
        }
    }

    function injectMarqueeStyle() {
        const style = document.createElement('style');
        style.textContent = '#marquee-selector{position:absolute;border:1.5px dashed #667eea;background:rgba(102,126,234,0.15);pointer-events:none;z-index:200;box-sizing:border-box;}';
        document.head.appendChild(style);
    }
})();
