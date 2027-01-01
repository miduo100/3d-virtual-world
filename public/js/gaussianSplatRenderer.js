/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 3D 高斯泼溅 (3D Gaussian Splatting) - Three.js Points
 *
 * 保留重要度顺序，远景按屏幕占用选取等距采样的索引段，不重新上传顶点。
 * 圆形点精灵的直径取投影椭圆的长轴。沿用静态透明混合，不逐帧排序。
 */
(function () {
    'use strict';

    var VERT = `
        attribute vec3 aColor;
        attribute vec3 aScale;
        attribute vec4 aRotation;
        attribute float aOpacity;
        uniform float uPointSize;
        uniform float uPixelRatio;
        uniform vec2 uFocal;
        uniform float uCoverage;
        varying vec3 vColor;
        varying float vOpacity;
        #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
            uniform float logDepthBufFC;
        #endif

        mat3 quatToMat3(vec4 q) {
            float s = 2.0 / max(dot(q, q), 1e-12);
            float x = q.x, y = q.y, z = q.z, w = q.w;
            return mat3(
                1.0 - s*(y*y + z*z), s*(x*y + z*w), s*(x*z - y*w),
                s*(x*y - z*w), 1.0 - s*(x*x + z*z), s*(y*z + x*w),
                s*(x*z + y*w), s*(y*z - x*w), 1.0 - s*(x*x + y*y)
            );
        }

        void main() {
            vec4 cam = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * cam;
            // 透视相机前方 z 为负，齐次 w = -z。正交相机 w 为 1。
            float depth = gl_Position.w;
            if (aOpacity < 0.003 || depth <= 0.0 || any(greaterThan(abs(gl_Position.xyz), vec3(depth)))) {
                gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                gl_PointSize = 1.0;
                return;
            }
            bool perspective = projectionMatrix[2][3] == -1.0;
            #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
                // Points 的片元深度恒定。在顶点一次换算到 Three 对数深度，保留提前深度测试。
                if (perspective) gl_Position.z = (log2(1.0 + depth) * logDepthBufFC - 1.0) * depth;
            #endif

            // 只计算投影雅可比的两行，直接求屏幕协方差的三个独立元素。
            mat3 axes = mat3(modelViewMatrix) * quatToMat3(aRotation);
            vec2 slope = perspective ? cam.xy / depth : vec2(0.0);
            vec3 x = (vec3(1.0, 0.0, slope.x) * axes) * aScale * (uFocal.x / depth);
            vec3 y = (vec3(0.0, 1.0, slope.y) * axes) * aScale * (uFocal.y / depth);
            float xx = dot(x,x), yy = dot(y,y), xy = dot(x,y);
            float major = 0.5 * (xx + yy) + length(vec2(0.5 * (xx - yy), xy));
            gl_PointSize = clamp(2.5 * sqrt(major) * uCoverage, 1.0, uPointSize) * uPixelRatio;
            #ifdef SURFACE_PREVIEW
                vColor = pow(max(aColor, vec3(0.0)), vec3(1.7 / 2.2));
            #else
                vColor = pow(max(aColor, vec3(0.0)), vec3(1.0 / 2.2));
            #endif
            vOpacity = aOpacity;
        }
    `;

    var FRAG = `
        varying vec3 vColor;
        varying float vOpacity;
        void main() {
            vec2 d = gl_PointCoord - vec2(0.5);
            float alpha = exp(-dot(d,d) * 8.0) * vOpacity;
            #ifdef SURFACE_PREVIEW
                if (alpha < 0.08) discard;
                alpha = min(1.0, alpha * 2.85);
            #else
                if (alpha < 0.003) discard;
            #endif
            gl_FragColor = vec4(vColor, alpha);
        }
    `;

    // 每级取上一级隔一个点的子集，避免只画高分前缀时局部结构整片消失。
    // 一次建立静态索引（总长度约 2N），切换级别只改 drawRange。
    function makeLevels(geometry, count) {
        var levels = [];
        var length = 0;
        for (var step = 1; ; step *= 2) {
            var n = Math.ceil(count / step);
            levels.push({ start: length, count: n });
            length += n;
            if (n <= 1024) break;
        }
        if (levels.length > 1) {
            var indices = count <= 65535 ? new Uint16Array(length) : new Uint32Array(length);
            var offset = 0;
            for (var stride = 1; offset < length; stride *= 2) {
                for (var i = 0; i < count; i += stride) indices[offset++] = i;
            }
            geometry.setIndex(new THREE.BufferAttribute(indices, 1));
        }
        return levels;
    }

    // 带三角面的普通 PLY 用实体网格渲染。文件没有颜色时用浅灰双面材质，
    // 微量自发光保证缺少光源的预览也能看清物体轮廓。
    function createMeshNode(data) {
        var geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
        geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
        geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), data.boundingSphere.radius);
        var material = new THREE.MeshLambertMaterial({
            color: 0xcbd1d9, emissive: 0x444950, side: THREE.DoubleSide
        });
        var mesh = new THREE.Mesh(geometry, material);
        mesh.userData.gsMesh = true;
        var levels = data.levels || [{ start: 0, count: data.indices.length }];
        var level = 0;
        geometry.setDrawRange(0, levels[0].count);
        var worldPos = new THREE.Vector3(), cameraPos = new THREE.Vector3(), size = new THREE.Vector2();
        function update(camera, renderer) {
            if (!camera || !camera.position || !mesh.parent) return;
            mesh.updateWorldMatrix(true, false);
            worldPos.setFromMatrixPosition(mesh.matrixWorld);
            var dist = worldPos.distanceTo(camera.parent ? camera.getWorldPosition(cameraPos) : camera.position);
            mesh.visible = dist <= 250;
            if (!mesh.visible || levels.length === 1 || !renderer || !renderer.getSize || !camera.projectionMatrix) return;

            // 仅在屏幕上的物体较小时启用简化网格。切换留出余量，避免在边界来回闪动。
            renderer.getSize(size);
            var projection = camera.projectionMatrix.elements;
            var radius = geometry.boundingSphere.radius * mesh.matrixWorld.getMaxScaleOnAxis();
            var depth = camera.isOrthographicCamera ? 1 : Math.sqrt(Math.max(0, dist * dist - radius * radius));
            var diameter = depth > 0 ? radius * Math.max(size.x * projection[0], size.y * projection[5]) / depth : Infinity;
            var target = diameter < (level > 0 ? 156 : 136) ? 1 : 0;
            if (levels.length > 2 && diameter < (level > 1 ? 68 : 58)) target = 2;
            if (target !== level) {
                level = target;
                geometry.setDrawRange(levels[level].start, levels[level].count);
            }
        }
        return {
            object3D: mesh,
            update: update,
            setProgressCallback: function (fn) { if (fn) fn(1); },
            dispose: function () { geometry.dispose(); material.dispose(); }
        };
    }

    function createSplatNode(data, options) {
        if (data.kind === 'mesh') return createMeshNode(data);
        var opts = options || {};
        var maxPointSize = opts.maxPointSize || 32;
        var totalCount = data.count;
        var initialCount = Math.max(1, Math.min(opts.initialCount || 50000, totalCount));
        // 渐进节奏: 默认约 1.5s 全量(60fps≈90帧), 用户可覆盖
        var incrementPerFrame = opts.incrementPerFrame ||
            Math.max(2000, Math.ceil((totalCount - initialCount) / 90));

        var geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geometry.setAttribute('aColor', new THREE.BufferAttribute(data.colors, 3));
        geometry.setAttribute('aScale', new THREE.BufferAttribute(data.scales, 3));
        geometry.setAttribute('aRotation', new THREE.BufferAttribute(data.rotations, 4));
        geometry.setAttribute('aOpacity', new THREE.BufferAttribute(data.opacities, 1));
        if (data.boundingSphere) {
            var bs = data.boundingSphere;
            // loader 已将点云中心化到本地原点。
            geometry.boundingSphere = new THREE.Sphere(
                new THREE.Vector3(0, 0, 0), bs.radius);
        }

        var material = new THREE.ShaderMaterial({
            precision: 'highp',
            vertexShader: VERT,
            fragmentShader: FRAG,
            transparent: true,
            // 体素合并后的表面点写深度，防止背面透过墙面。普通高斯保持透明混合。
            defines: data.surface ? { SURFACE_PREVIEW: 1 } : {},
            depthWrite: !!data.surface,
            uniforms: {
                uPointSize: { value: maxPointSize },
                uPixelRatio: { value: 1.0 },
                uFocal: { value: new THREE.Vector2(1, 1) },
                uCoverage: { value: 1.0 }
            }
        });

        var points = new THREE.Points(geometry, material);
        points.frustumCulled = true;

        var levels = makeLevels(geometry, totalCount);
        var level = 0;
        // 文件抽稀的补偿有上限，避免极大文件中的细节点统一膨胀。
        var baseCoverage = Math.min(4, Math.sqrt((data.sourceCount || totalCount) / totalCount));
        var drawCount = data.surface ? totalCount : Math.min(initialCount, totalCount);
        geometry.setDrawRange(0, drawCount);

        var progressCb = null;
        var lastPct = -1;
        var size = new THREE.Vector2();
        var worldPos = new THREE.Vector3();
        var cameraPos = new THREE.Vector3();

        // 距离 LOD: 相机到 splat 的距离决定每帧实际绘制的点预算。
        // 近处按占屏大小分配，60~120 限 1.5 万，120~250 限 5 千，>250 隐藏。
        // 与"渐进上屏"共用 drawRange: 上屏进度只由 drawCount 驱动, 此处仅封顶。
        var LOD_NEAR = 60, LOD_MID = 120, LOD_FAR = 250;
        var LOD_MID_CAP = 15000, LOD_FAR_CAP = 5000;

        function setProgressCallback(fn) {
            progressCb = fn;
            if (progressCb) progressCb(drawCount / totalCount);
        }

        function update(camera, renderer) {
            // 1) 渐进上屏: 后台持续增长到 totalCount, 不受 LOD 影响
            if (drawCount < totalCount) {
                drawCount = Math.min(totalCount, drawCount + incrementPerFrame);
                if (progressCb) {
                    var pct = drawCount / totalCount;
                    if (pct - lastPct >= 0.01 || pct >= 1) {
                        lastPct = pct;
                        progressCb(pct);
                    }
                }
            }
            // 投影矩阵已包含宽高比和 zoom。焦距与预算用 CSS 像素，输出点径只换算一次 DPR。
            var focal = material.uniforms.uFocal.value;
            var projection = camera && camera.projectionMatrix;
            if (renderer && renderer.getSize && projection) {
                renderer.getSize(size);
                focal.set(0.5 * size.x * projection.elements[0], 0.5 * size.y * projection.elements[5]);
                material.uniforms.uPixelRatio.value = renderer.getPixelRatio ? renderer.getPixelRatio() : 1;
            }

            var limit = totalCount;
            var diameter = Infinity;
            if (camera && camera.position && points.parent) {
                points.updateWorldMatrix(true, false);
                worldPos.setFromMatrixPosition(points.matrixWorld);
                var dist = worldPos.distanceTo(camera.parent ? camera.getWorldPosition(cameraPos) : camera.position);
                points.visible = dist <= LOD_FAR;
                if (!points.visible) return;
                if (dist > LOD_MID) limit = LOD_FAR_CAP;
                else if (dist > LOD_NEAR) limit = LOD_MID_CAP;

                // 相同距离下小摆件比大场景少画点。相机在包围球内时不按占屏面积抽稀。
                if (projection && renderer && renderer.getSize && geometry.boundingSphere) {
                    var radius = geometry.boundingSphere.radius * points.matrixWorld.getMaxScaleOnAxis();
                    if (radius > 0 && (camera.isOrthographicCamera || dist > radius)) {
                        var depth = camera.isOrthographicCamera ? 1 : Math.sqrt(dist * dist - radius * radius);
                        diameter = 2 * radius * Math.max(focal.x, focal.y) / depth;
                    }
                }
            }
            // 切换阈值留出余量，避免镜头轻微抖动时在两级间反复切换。
            var budget = Math.max(1024, 1.2 * diameter * diameter);
            while (level > 0 && levels[level - 1].count <= Math.min(limit, budget / 1.1)) level--;
            budget = Math.min(limit, budget);
            while (level + 1 < levels.length && levels[level].count > budget) level++;
            var selected = levels[level];
            // 限制同一区域透明点的重叠。画面占比低时，每点最大直径随平均点间距收缩。
            var spacing = diameter / Math.sqrt(selected.count);
            material.uniforms.uPointSize.value = Math.min(maxPointSize, Math.max(3, spacing * 4.5));
            // 二维覆盖率随点径平方变化。远景每少一半点，直径相应增加 √2，避免突然变淡。
            material.uniforms.uCoverage.value = baseCoverage * Math.sqrt(totalCount / selected.count);
            geometry.setDrawRange(selected.start, Math.min(drawCount, selected.count));
        }

        function dispose() {
            progressCb = null;
            geometry.dispose();
            material.dispose();
        }

        return {
            object3D: points,
            update: update,
            dispose: dispose,
            setProgressCallback: setProgressCallback
        };
    }

    var api = { createSplatNode: createSplatNode };
    if (typeof window !== 'undefined') window.GaussianSplatRenderer = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
