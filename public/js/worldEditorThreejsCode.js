/**
 * 济宁米多信息科技有限公司 版权所有
 * 世界编辑器 - Three.js 代码库面板
 * 在 world_editor.html 左侧展示 /api/threejs-blocks 列表，支持点击/拖拽加入场景
 */
(function () {
    'use strict';

    const placing = new Set();

    function getDropPositionInFrontOfCamera() {
        if (typeof camera !== 'undefined' && camera && camera.getWorldDirection) {
            const cameraDirection = new THREE.Vector3();
            camera.getWorldDirection(cameraDirection);
            return camera.position.clone().add(cameraDirection.multiplyScalar(20));
        }
        return new THREE.Vector3(0, 0, 0);
    }

    async function addThreejsCodeBlockToScene(id, name) {
        const key = String(id);
        if (placing.has(key)) return false;
        placing.add(key);
        try {
            if (typeof showNotification === 'function') showNotification(adminText("正在加载 Three.js 代码块...", "Loading Three.js block…"), 'info');

            const res = await fetch('/api/threejs-blocks/' + encodeURIComponent(id));
            const data = await res.json();
            if (!data.success || !data.block) throw new Error(data.error || adminText("获取代码块失败", "Could not load block"));

            const code = data.block.code || '';
            if (!code.trim()) throw new Error(adminText("代码块内容为空", "Empty block"));

            if (typeof ThreeJSCodeRunner === 'undefined') throw new Error(adminText("ThreeJSCodeRunner 未加载", "ThreeJSCodeRunner unavailable"));
            const runner = ThreeJSCodeRunner.runThreeJSCode(code, { mode: 'world', THREE: window.THREE });
            let scale = 1;
            try {
                if (!await ThreeJSCodeRunner.waitForContent(runner)) {
                    throw new Error(adminText('没有生成可见模型。请先运行预览并检查资源文件。', 'No visible model. Preview and check the required files.'));
                }
                // 新放置的对象按主世界同样的初始尺度显示，避免缩微模型或城市大小的样例超出视野。
                const size = new THREE.Box3().setFromObject(runner.object).getSize(new THREE.Vector3());
                const extent = Math.max(size.x, size.y, size.z);
                const min = window.ThreeJSIssueRegistry?.getConfig().thresholds.minObjectDim || 0.5;
                if (Number.isFinite(extent) && extent > 0) scale = extent < min ? 1 / extent : extent > 50 ? 50 / extent : 1;
            } finally { runner.dispose?.(); }

            const position = getDropPositionInFrontOfCamera();

            const response = await fetch('/api/world/objects', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + (localStorage.getItem('adminToken') || '')
                },
                body: JSON.stringify({
                    type: 'threejs_code',
                    name: data.block.name || name,
                    threejs_code: code,
                    position_x: position.x,
                    position_y: position.y,
                    position_z: position.z,
                    rotation_x: 0,
                    rotation_y: 0,
                    rotation_z: 0,
                    scale_x: scale,
                    scale_y: scale,
                    scale_z: scale
                })
            });

            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.details || err.error || adminText("添加失败", "Could not add"));
            }

            const result = await response.json();

            if (typeof loadWorldObjects === 'function') await loadWorldObjects();
            if (result && result.id) {
                setTimeout(() => {
                    if (typeof focusObject === 'function') focusObject(result.id);
                    const newObj = (typeof worldObjects !== 'undefined' ? worldObjects : []).find(o => o.id === result.id);
                    if (newObj && typeof selectObject === 'function') selectObject(newObj, false);
                    if (typeof updateRightObjectList === 'function') updateRightObjectList();
                }, 300);
            }

            if (typeof showNotification === 'function') showNotification(('✅ ' + adminText("Three.js 代码块已添加到场景", "Three.js block added")), 'success');
            return true;
        } catch (error) {
            console.error('添加 Three.js 代码块失败:', error);
            if (typeof showNotification === 'function') showNotification((adminText("添加失败:", "Could not add:") + ' ') + error.message, 'error');
            return false;
        } finally { placing.delete(key); }
    }

    let threejsDragData = null;

    function onThreejsCodeDragStart(event, id, name) {
        threejsDragData = { id, name };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', 'threejs-code:' + id + ':' + name);
        event.target.classList.add('dragging');
        console.log('开始拖拽 Three.js 代码块:', name);
    }

    function onThreejsCodeDragEnd(event) {
        if (event && event.target) event.target.classList.remove('dragging');
        threejsDragData = null;
    }

    function createFallbackBox() {
        const geometry = new THREE.BoxGeometry(2, 2, 2);
        const material = new THREE.MeshBasicMaterial({ color: 0xff00ff, wireframe: true });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.isErrorPlaceholder = true;
        return mesh;
    }

    function createMeshFromThreejsCode(obj) {
        if (!obj || !obj.threejs_code) {
            console.warn('createMeshFromThreejsCode: 无代码内容');
            return createFallbackBox();
        }
        if (typeof ThreeJSCodeRunner === 'undefined') {
            console.warn('ThreeJSCodeRunner 未加载');
            return createFallbackBox();
        }

        const runner = ThreeJSCodeRunner.runThreeJSCode(obj.threejs_code, { mode: 'world', THREE: window.THREE });
        if (runner.error) {
            console.error('Three.js 代码运行失败:', runner.error);
            return createFallbackBox();
        }

        const group = runner.object;
        if (!group) {
            console.warn('Three.js 代码未返回对象');
            return createFallbackBox();
        }

        group.position.set(obj.position_x || 0, obj.position_y || 0, obj.position_z || 0);
        group.rotation.set(obj.rotation_x || 0, obj.rotation_y || 0, obj.rotation_z || 0);
        group.scale.set(obj.scale_x || 1, obj.scale_y || 1, obj.scale_z || 1);

        if (typeof runner.onFrame === 'function') {
            group.userData.onFrame = runner.onFrame;
        }

        return group;
    }

    window.addThreejsCodeBlockToScene = addThreejsCodeBlockToScene;
    window.onThreejsCodeDragStart = onThreejsCodeDragStart;
    window.onThreejsCodeDragEnd = onThreejsCodeDragEnd;
    window.createMeshFromThreejsCode = createMeshFromThreejsCode;
    window.getThreejsDragData = function () { return threejsDragData; };
})();
