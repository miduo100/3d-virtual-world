/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 世界资源加载器，支持高斯 PLY、三角网格 PLY 和压缩 SPZ。
 *
 * 特性:
 * - URL 优先在同源 Worker 中下载、解析与排序，进度回传给页面
 * - SH 球谐颜色展开(DC 项 + 一阶增强), opacity logit→sigmoid, scale log→exp
 * - 重要度排序(score = opacity × 实际尺度向量长度) 降序, 渐进加载先出关键点
 * - 可选 maxPoints 等距抽稀; 计算 boundingSphere 供视锥剔除
 *
 * 挂载: window.GaussianSplatLoader (浏览器) / module.exports (Node, 便于验证)
 * 仅 r128 兼容 API; 输入支持 URL 或 ArrayBuffer。
 */
(function () {
    'use strict';

    var C0 = 0.28209479177387814; // SH DC 基函数 Y00
    var C1 = 0.4886025119029199;  // 一阶 SH 基函数归一化 sqrt(3/(4π))

    function typeSize(type) {
        switch (type) {
            case 'char': case 'int8': case 'uchar': case 'uint8': return 1;
            case 'short': case 'int16': case 'ushort': case 'uint16': return 2;
            case 'int': case 'int32': case 'uint': case 'uint32': return 4;
            case 'float': case 'float32': return 4;
            case 'double': case 'float64': return 8;
            default: return 0;
        }
    }

    // 输入纯头部字节(Uint8Array) → { count, stride, offsets }
    function parseHeader(headerBytes) {
        var text = new TextDecoder('latin1').decode(headerBytes);
        var lines = text.split(/\r?\n/);
        if (!lines.length || lines[0].trim() !== 'ply') {
            throw new Error('不是合法的 PLY 文件');
        }
        var count = 0, stride = 0, formatOk = false, inVertex = false;
        var props = [], types = Object.create(null);
        var faceCount = 0, inFace = false, indexType = null, meshLayout = true;
        for (var i = 1; i < lines.length; i++) {
            var line = lines[i].trim();
            if (!line) continue;
            if (line === 'format binary_little_endian 1.0') { formatOk = true; continue; }
            if (line.indexOf('format ') === 0) throw new Error('仅支持 binary_little_endian 1.0');
            if (line.indexOf('comment') === 0 || line.indexOf('obj_info') === 0) continue;
            if (line.indexOf('element ') === 0) {
                var ep = line.split(/\s+/);
                inVertex = (ep[1] === 'vertex');
                inFace = (ep[1] === 'face');
                if (inFace) {
                    if (!count || faceCount) meshLayout = false;
                    faceCount = Number(ep[2]);
                } else if (!inVertex || count) meshLayout = false;
                if (inVertex) count = parseInt(ep[2], 10);
                continue;
            }
            if (inVertex && line.indexOf('property ') === 0) {
                var pp = line.split(/\s+/);
                if (pp[1] === 'list') throw new Error('不支持 PLY 顶点列表属性');
                var sz = typeSize(pp[1]);
                if (!sz) throw new Error('不支持的属性类型: ' + pp[1]);
                props.push({ name: pp[2], offset: stride, size: sz });
                types[pp[2]] = pp[1];
                stride += sz;
            } else if (inFace && line.indexOf('property ') === 0) {
                var face = /^property\s+list\s+(?:uchar|uint8)\s+(\w+)\s+vertex_(?:indices|index)$/.exec(line);
                if (!face || indexType) meshLayout = false;
                else indexType = face[1];
            }
        }
        if (!formatOk) throw new Error('缺少 format binary_little_endian 1.0');
        if (!Number.isSafeInteger(count) || count <= 0) throw new Error('未找到 vertex 元素');

        var offsets = Object.create(null);
        for (var j = 0; j < props.length; j++) offsets[props[j].name] = props[j].offset;

        if (faceCount && offsets.opacity === undefined) {
            if (!meshLayout || !indexType || !types.x || !types.y || !types.z) throw new Error('不支持的 PLY 网格结构');
            return { count: count, stride: stride, offsets: offsets, types: types,
                faceCount: faceCount, indexType: indexType };
        }

        var required = ['x', 'y', 'z', 'opacity',
            'scale_0', 'scale_1', 'scale_2',
            'rot_0', 'rot_1', 'rot_2', 'rot_3',
            'f_dc_0', 'f_dc_1', 'f_dc_2'];
        for (var k = 0; k < required.length; k++) {
            if (offsets[required[k]] === undefined) {
                throw new Error('PLY 缺少 3DGS 属性: ' + required[k]);
            }
        }
        return { count: count, stride: stride, offsets: offsets };
    }

    // 从字节流中定位 end_header → { headerBytes, dataLeft }
    function locateHeader(bytes) {
        var probeLen = Math.min(bytes.length, 262144);
        var text = new TextDecoder('latin1').decode(bytes.subarray(0, probeLen));
        // 只消耗头部末尾的一个换行。第一条顶点的首字节也可能是 0x0a/0x0d。
        var match = /\nend_header\r?\n/.exec(text);
        if (!match) return null;
        var end = match.index + match[0].length;
        return { headerBytes: bytes.subarray(0, end), dataLeft: bytes.subarray(end) };
    }

    // 流式读取头部(兼容任意分块大小)
    async function readHeaderStream(reader) {
        var buf = new Uint8Array(0);
        while (true) {
            var r = await reader.read();
            if (r.done) throw new Error('文件在头部结束前被截断');
            var nb = new Uint8Array(buf.length + r.value.length);
            nb.set(buf); nb.set(r.value, buf.length);
            buf = nb;
            var head = locateHeader(buf);
            if (head) return head;
            if (buf.length > 262144) throw new Error('PLY 头部异常过大');
        }
    }

    // 下载剩余数据, 返回去掉头部后的完整顶点数据
    async function readDataStream(reader, first, headerLen, totalBytes, onDownload) {
        // 本地静态文件通常有确切的 Content-Length，边读边写入目标区，避免同时保留两份原文件。
        var out = totalBytes >= headerLen + first.length ? new Uint8Array(totalBytes - headerLen) : null;
        if (out) out.set(first);
        var chunks = out ? null : [first];
        var loaded = headerLen + first.length;
        for (;;) {
            if (onDownload && totalBytes > 0 && loaded < totalBytes) onDownload(loaded / totalBytes);
            var r = await reader.read();
            if (r.done) break;
            if (out) out.set(r.value, loaded - headerLen);
            else chunks.push(r.value);
            loaded += r.value.length;
        }
        if (onDownload) onDownload(1);
        if (out) return out.subarray(0, loaded - headerLen);
        out = new Uint8Array(loaded - headerLen);
        var off = 0;
        for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
        return out;
    }

    // 非负分数的浮点位模式与数值同序。先用两趟稳定基数排序排高 32 位，
    // 仅高位相同且乱序的区间需要比较完整分数，避免对百万点执行数千万次 JS 比较。
    function sortByScore(order, scores) {
        function compare(a, b) { return scores[b] - scores[a]; }
        if (order.length < 65536) return order.sort(compare);
        var words = new Uint32Array(scores.buffer);
        var high = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 1 : 0;
        var bins = new Uint32Array(65536);
        var scratch = new Uint32Array(order.length);
        for (var shift = 0; shift < 32; shift += 16) {
            bins.fill(0);
            for (var i = high; i < words.length; i += 2) bins[(words[i] >>> shift) & 65535]++;
            if (bins[(words[high] >>> shift) & 65535] === order.length) continue;
            var start = 0;
            for (var j = 65535; j >= 0; j--) {
                var count = bins[j];
                bins[j] = start;
                start += count;
            }
            for (var k = 0; k < order.length; k++) {
                var index = order[k];
                scratch[bins[(words[index * 2 + high] >>> shift) & 65535]++] = index;
            }
            var swap = order; order = scratch; scratch = swap;
        }
        var first = 0, ordered = true;
        for (var p = 1; p <= order.length; p++) {
            var prev = order[p - 1], next = order[p];
            if (p < order.length && words[prev * 2 + high] === words[next * 2 + high]) {
                if (scores[prev] < scores[next]) ordered = false;
            } else {
                if (!ordered) order.subarray(first, p).sort(compare);
                first = p;
                ordered = true;
            }
        }
        return order;
    }

    // Open3D 的普通网格 PLY 没有高斯属性。保留完整拓扑，在 Worker 中计算面积加权顶点法线。
    function parseMesh(data, info, onParse) {
        var count = info.count, faces = info.faceCount, stride = info.stride;
        var offset = count * stride;
        var indexBytes = { uint: 4, uint32: 4, int: 4, int32: 4, ushort: 2, uint16: 2 }[info.indexType];
        if ((indexBytes !== 2 && indexBytes !== 4) || !Number.isSafeInteger(faces) || faces < 1) throw new Error('不支持的 PLY 面索引格式');
        if (offset + faces * (1 + 3 * indexBytes) > data.byteLength) throw new Error('PLY 网格数据被截断');
        var view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        function reader(axis) {
            var off = info.offsets[axis], type = info.types[axis];
            if (type === 'double' || type === 'float64') return function (b) { return view.getFloat64(b + off, true); };
            if (type === 'float' || type === 'float32') return function (b) { return view.getFloat32(b + off, true); };
            throw new Error('不支持的 PLY 坐标类型: ' + axis);
        }
        var readX = reader('x'), readY = reader('y'), readZ = reader('z');
        var minX = Infinity, minY = Infinity, minZ = Infinity;
        var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (var b = 0; b < offset; b += stride) {
            var x = readX(b), y = readY(b), z = readZ(b);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error('PLY 存在无效坐标');
            minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
            maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
        }
        if (onParse) onParse(0.15);
        // double 坐标先居中，再转为 Float32，避免大坐标下细节被舍入。
        var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
        var positions = new Float32Array(count * 3);
        var radius2 = 0;
        for (var i = 0; i < count; i++) {
            var p = 3 * i, base = i * stride;
            positions[p] = readX(base) - cx;
            positions[p + 1] = readY(base) - cy;
            positions[p + 2] = readZ(base) - cz;
            radius2 = Math.max(radius2, positions[p] ** 2 + positions[p + 1] ** 2 + positions[p + 2] ** 2);
        }
        if (!Number.isFinite(radius2) || radius2 <= 0) throw new Error('PLY 网格尺寸无效');
        if (onParse) onParse(0.3);

        var indices = new Uint32Array(faces * 3);
        var normals = new Float32Array(count * 3);
        function addNormal(v, nx, ny, nz) {
            normals[v] += nx; normals[v + 1] += ny; normals[v + 2] += nz;
        }
        for (var f = 0; f < faces; f++) {
            if (view.getUint8(offset++) !== 3) throw new Error('当前仅支持三角形 PLY 网格');
            for (var j = 0; j < 3; j++) {
                var index = indexBytes === 4 ? view.getUint32(offset, true) : view.getUint16(offset, true);
                if (index >= count) throw new Error('PLY 面索引超出顶点范围');
                indices[f * 3 + j] = index;
                offset += indexBytes;
            }
            var a = indices[f * 3] * 3, u = indices[f * 3 + 1] * 3, v = indices[f * 3 + 2] * 3;
            var ux = positions[u] - positions[a], uy = positions[u + 1] - positions[a + 1], uz = positions[u + 2] - positions[a + 2];
            var vx = positions[v] - positions[a], vy = positions[v + 1] - positions[a + 1], vz = positions[v + 2] - positions[a + 2];
            var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            addNormal(a, nx, ny, nz);
            addNormal(u, nx, ny, nz);
            addNormal(v, nx, ny, nz);
        }
        for (var n = 0; n < normals.length; n += 3) {
            var len = Math.hypot(normals[n], normals[n + 1], normals[n + 2]);
            if (len > 0) {
                normals[n] /= len; normals[n + 1] /= len; normals[n + 2] /= len;
            }
        }
        if (onParse) onParse(0.75);

        // 远景把相邻顶点合并到同一个代表点，并对所有相邻面统一重映射，避免直接抽掉三角形造成孔洞。
        // 各级仍复用原顶点、法线，只追加索引段。小网格不创建额外层次。
        var levels = [{ start: 0, count: indices.length }];
        if (faces > 30000) {
            var extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
            var remap = new Uint32Array(count);
            var reduced = new Uint32Array(indices.length);
            for (var cells = 64; cells >= 32; cells /= 2) {
                var bins = new Uint32Array(cells ** 3);
                var scale = (cells - 1) / extent;
                for (var k = 0; k < count; k++) {
                    var ix = Math.round((positions[k * 3] + extent / 2) * scale);
                    var iy = Math.round((positions[k * 3 + 1] + extent / 2) * scale);
                    var iz = Math.round((positions[k * 3 + 2] + extent / 2) * scale);
                    var key = (iz * cells + iy) * cells + ix;
                    if (!bins[key]) bins[key] = k + 1;
                    remap[k] = bins[key] - 1;
                }
                var used = 0;
                for (var t = 0; t < faces * 3; t += 3) {
                    var i0 = remap[indices[t]], i1 = remap[indices[t + 1]], i2 = remap[indices[t + 2]];
                    if (i0 === i1 || i1 === i2 || i2 === i0) continue;
                    reduced[used++] = i0; reduced[used++] = i1; reduced[used++] = i2;
                }
                if (!used || used > levels[levels.length - 1].count * 0.75) continue;
                levels.push({ start: indices.length, count: used });
                var combined = new Uint32Array(indices.length + used);
                combined.set(indices);
                combined.set(reduced.subarray(0, used), indices.length);
                indices = combined;
            }
        }
        if (onParse) onParse(1);
        return {
            kind: 'mesh', count: count, sourceCount: count, positions: positions,
            indices: indices, normals: normals, levels: levels, minY: minY - cy,
            boundingSphere: { center: [0, 0, 0], radius: Math.sqrt(radius2) }
        };
    }

    function parseVertices(data, info, maxPoints, onParse) {
        if (info.faceCount) return parseMesh(data, info, onParse);
        var N = info.count, stride = info.stride, O = info.offsets;
        if (N * stride > data.byteLength) throw new Error('PLY 顶点数据被截断');
        var view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        // 第一遍只保留分数和索引，中心、贴地偏移始终按全量顶点计算。
        var scores = new Float64Array(N);
        var order = new Uint32Array(N);
        var minx = Infinity, miny = Infinity, minz = Infinity;
        var maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
        var BATCH = 32768;
        for (var n = 0; n < N; n++) {
            var base = n * stride;
            var x = view.getFloat32(base + O.x, true);
            var y = view.getFloat32(base + O.y, true);
            var z = view.getFloat32(base + O.z, true);
            if (x < minx) minx = x; if (x > maxx) maxx = x;
            if (y < miny) miny = y; if (y > maxy) maxy = y;
            if (z < minz) minz = z; if (z > maxz) maxz = z;
            var sx = Math.exp(view.getFloat32(base + O.scale_0, true));
            var sy = Math.exp(view.getFloat32(base + O.scale_1, true));
            var sz = Math.exp(view.getFloat32(base + O.scale_2, true));
            var opacity = 1 / (1 + Math.exp(-view.getFloat32(base + O.opacity, true)));
            scores[n] = opacity * Math.sqrt(sx * sx + sy * sy + sz * sz);
            order[n] = n;
            if (onParse && ((n + 1) % BATCH) === 0) onParse(0.5 * (n + 1) / N);
        }
        order = sortByScore(order, scores);
        if (onParse) onParse(0.8);

        // 第二遍仅解码保留点，按原排序名次等距抽稀，包含同分时的文件顺序。
        var M = maxPoints > 0 && maxPoints < N ? maxPoints : N;
        var step = N / M;
        var cx = (minx + maxx) / 2, cy = (miny + maxy) / 2, cz = (minz + maxz) / 2;
        var radius2 = 0;
        var positions = new Float32Array(M * 3);
        var colors = new Float32Array(M * 3);
        var scales = new Float32Array(M * 3);
        var rotations = new Float32Array(M * 4);
        var opacities = new Float32Array(M);

        // 高阶 SH(一阶增强) 可选: 需同时具备法线与 f_rest_0..8
        var hasSH = (O.nx !== undefined && O.ny !== undefined && O.nz !== undefined &&
            O.f_rest_0 !== undefined && O.f_rest_1 !== undefined && O.f_rest_2 !== undefined &&
            O.f_rest_3 !== undefined && O.f_rest_4 !== undefined && O.f_rest_5 !== undefined &&
            O.f_rest_6 !== undefined && O.f_rest_7 !== undefined && O.f_rest_8 !== undefined);
        for (var i = 0; i < M; i++) {
            var b = order[Math.floor(i * step)] * stride;
            var px = view.getFloat32(b + O.x, true) - cx;
            var py = view.getFloat32(b + O.y, true) - cy;
            var pz = view.getFloat32(b + O.z, true) - cz;
            positions[i * 3] = px; positions[i * 3 + 1] = py; positions[i * 3 + 2] = pz;
            var d2 = px * px + py * py + pz * pz;
            if (d2 > radius2) radius2 = d2;

            // 颜色: DC 项 + 一阶 SH(INRIA 符号: -sh1·y + sh2·z - sh3·x)
            var r = view.getFloat32(b + O.f_dc_0, true) * C0 + 0.5;
            var g = view.getFloat32(b + O.f_dc_1, true) * C0 + 0.5;
            var bl = view.getFloat32(b + O.f_dc_2, true) * C0 + 0.5;
            if (hasSH) {
                var dx = view.getFloat32(b + O.nx, true);
                var dy = view.getFloat32(b + O.ny, true);
                var dz = view.getFloat32(b + O.nz, true);
                var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
                if (len > 1e-6) {
                    dx /= len; dy /= len; dz /= len;
                    r += C1 * (-view.getFloat32(b + O.f_rest_0, true) * dy
                        + view.getFloat32(b + O.f_rest_1, true) * dz
                        - view.getFloat32(b + O.f_rest_2, true) * dx);
                    g += C1 * (-view.getFloat32(b + O.f_rest_3, true) * dy
                        + view.getFloat32(b + O.f_rest_4, true) * dz
                        - view.getFloat32(b + O.f_rest_5, true) * dx);
                    bl += C1 * (-view.getFloat32(b + O.f_rest_6, true) * dy
                        + view.getFloat32(b + O.f_rest_7, true) * dz
                        - view.getFloat32(b + O.f_rest_8, true) * dx);
                }
            }
            colors[i * 3] = r < 0 ? 0 : (r > 1 ? 1 : r);
            colors[i * 3 + 1] = g < 0 ? 0 : (g > 1 ? 1 : g);
            colors[i * 3 + 2] = bl < 0 ? 0 : (bl > 1 ? 1 : bl);

            // 尺度: log 空间 → 实际尺度
            var s0 = Math.exp(view.getFloat32(b + O.scale_0, true));
            var s1 = Math.exp(view.getFloat32(b + O.scale_1, true));
            var s2 = Math.exp(view.getFloat32(b + O.scale_2, true));
            scales[i * 3] = s0; scales[i * 3 + 1] = s1; scales[i * 3 + 2] = s2;

            // 四元数: PLY 存 (w,x,y,z) → 输出 (x,y,z,w)
            rotations[i * 4] = view.getFloat32(b + O.rot_1, true);
            rotations[i * 4 + 1] = view.getFloat32(b + O.rot_2, true);
            rotations[i * 4 + 2] = view.getFloat32(b + O.rot_3, true);
            rotations[i * 4 + 3] = view.getFloat32(b + O.rot_0, true);

            // 不透明度: logit → sigmoid
            var op = 1 / (1 + Math.exp(-view.getFloat32(b + O.opacity, true)));
            opacities[i] = op;

            if (onParse && ((i + 1) % BATCH) === 0 && i + 1 < M) onParse(0.8 + 0.2 * (i + 1) / M);
        }
        if (onParse) onParse(1);
        return {
            count: M, sourceCount: N,
            positions: positions, colors: colors, scales: scales,
            rotations: rotations, opacities: opacities,
            minY: isFinite(miny) ? miny - cy : 0,
            boundingSphere: { center: [0, 0, 0], radius: Math.sqrt(radius2) }
        };
    }

    // 每阶段最多约 25 次回调，避免每个网络块都触发 Worker 消息和进度贴图重绘。
    function limitProgress(callback) {
        var last = -1;
        return function (p) {
            if (p < 1 && p - last < 0.04) return;
            last = p;
            callback(p);
        };
    }

    // Niantic SPZ v2/v3: gzip 内分列存放定点坐标、透明度、DC 颜色、尺度、旋转和可选高阶 SH。
    // https://github.com/nianticlabs/spz 。按列流式取样，既不缓存整个解压文件，也不排序数百万个点。
    async function readSpz(stream, maxPoints, onParse) {
        if (typeof DecompressionStream === 'undefined') throw new Error('浏览器不支持 SPZ gzip 解压');
        var reader = stream.pipeThrough(new DecompressionStream('gzip')).getReader();
        var header = new Uint8Array(16), headerView = new DataView(header.buffer);
        var seen = 0, expected, count, target, samples, fields, packed, width, sample, start, dest, field = 0;
        function setup() {
            if (headerView.getUint32(0, true) !== 0x5053474e) throw new Error('无效的 SPZ 文件头');
            var version = headerView.getUint32(4, true);
            if (version !== 2 && version !== 3) throw new Error('仅支持 gzip SPZ v2/v3');
            count = headerView.getUint32(8, true);
            if (!count || count > 50000000 || header[12] > 4 || header[13] > 24) throw new Error('无效的 SPZ 参数');
            fields = [9, 1, 3, 3, version === 3 ? 4 : 3];
            width = 16 + fields[4];
            expected = 16 + count * (width + [0, 9, 24, 45, 72][header[12]]);
            // 每个区间保留四个候选点，优先选可见点，避免极低透明度的点浪费绘制预算。
            target = Math.min(count, maxPoints > 0 ? maxPoints : 50000);
            if (target > 2000000) throw new Error('SPZ 单次显示预算过大');
            samples = Math.min(count, target * 4);
            packed = new Uint8Array(samples * width);
            start = 16; dest = 0; sample = 0;
        }
        try {
            for (;;) {
                var part = await reader.read();
                if (part.done) break;
                var bytes = part.value, end = seen + bytes.length;
                if (seen < 16) {
                    header.set(bytes.subarray(0, 16 - seen), seen);
                    if (end >= 16) setup();
                }
                if (packed) {
                    if (end > expected) throw new Error('SPZ 数据超出声明长度');
                    // 每次只复制落入当前分块的字节，坐标和旋转均可跨块。
                    while (field < fields.length) {
                        var step = fields[field];
                        if (samples === count) {
                            var from = Math.max(seen, start), to = Math.min(end, start + count * step);
                            if (from < to) packed.set(bytes.subarray(from - seen, to - seen), dest + from - start);
                            if (end < start + count * step) break;
                        } else {
                            while (sample < samples) {
                                var offset = start + Math.floor((sample + 0.5) * count / samples) * step;
                                if (offset >= end) break;
                                for (var k = Math.max(0, seen - offset); k < step && offset + k < end; k++) {
                                    packed[dest + sample * step + k] = bytes[offset + k - seen];
                                }
                                if (offset + step > end) break;
                                sample++;
                            }
                            if (sample < samples) break;
                        }
                        start += count * step;
                        dest += samples * step;
                        field++;
                        sample = 0;
                    }
                    if (onParse) onParse(0.75 * end / expected);
                }
                seen = end;
            }
            if (!packed || seen !== expected || field !== fields.length) throw new Error('SPZ 数据被截断');
        } catch (err) {
            reader.cancel().catch(function () {});
            throw err;
        }
        var output = new Uint8Array(16 + target * width);
        headerView.setUint32(8, target, true);
        header[12] = 0; // 世界使用 DC 颜色
        header[14] &= 1;
        output.set(header);
        if (target === samples) output.set(packed, 16);
        else {
            for (var i = 0; i < target; i++) {
                var lo = Math.floor(i * samples / target), hi = Math.floor((i + 1) * samples / target);
                var best = lo, score = -1;
                for (var j = lo; j < hi; j++) {
                    var alpha = packed[samples * 9 + j];
                    var s = samples * 13 + j * 3;
                    var weight = alpha * (64 + Math.max(packed[s], packed[s + 1], packed[s + 2]));
                    if (weight > score) { score = weight; best = j; }
                }
                for (var f = 0, base = 0; f < fields.length; f++) {
                    var size = fields[f];
                    for (var p = 0; p < size; p++) {
                        output[16 + base * target + size * i + p] = packed[base * samples + size * best + p];
                    }
                    base += size;
                }
            }
        }
        return { bytes: output, sourceCount: count };
    }

    function decodeSpz(packed, onParse) {
        var bytes = packed.bytes, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        var n = view.getUint32(8, true), unit = Math.pow(2, -bytes[13]);
        var positions = new Float32Array(3 * n), scales = new Float32Array(3 * n);
        var colors = new Float32Array(3 * n), rotations = new Float32Array(4 * n), opacities = new Float32Array(n);
        var low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
        for (var i = 0; i < n; i++) {
            opacities[i] = bytes[16 + n * 9 + i] / 255;
            for (var axis = 0; axis < 3; axis++) {
                var index = 3 * i + axis;
                var x = (view.getInt32(16 + index * 3, true) << 8 >> 8) * unit;
                positions[index] = x;
                low[axis] = Math.min(low[axis], x);
                high[axis] = Math.max(high[axis], x);
                var dc = (bytes[16 + n * 10 + index] / 255 - 0.5) / 0.15;
                colors[index] = Math.max(0, Math.min(1, 0.5 + C0 * dc));
                scales[index] = Math.exp(bytes[16 + n * 13 + index] / 16 - 10);
            }
            var q = i * 4, offset = 16 + n * 16, sum = 0;
            var v3 = bytes[4] === 3;
            var word = v3 ? view.getUint32(offset + q, true) : 0;
            var largest = v3 ? word >>> 30 : 3;
            for (var a = 3; a >= 0; a--) {
                if (a === largest) continue;
                var value = v3 ? ((word & 512) ? -1 : 1) * (word & 511) * Math.SQRT1_2 / 511
                    : bytes[offset + i * 3 + a] / 127.5 - 1;
                word >>>= 10;
                rotations[q + a] = value;
                sum += value * value;
            }
            rotations[q + largest] = Math.sqrt(Math.max(0, 1 - sum));
        }
        var center = low.map(function (x, i) { return (x + high[i]) / 2; });
        var radius2 = 0;
        for (var k = 0; k < positions.length; k += 3) {
            var px = positions[k] -= center[0], py = positions[k + 1] -= center[1], pz = positions[k + 2] -= center[2];
            radius2 = Math.max(radius2, px * px + py * py + pz * pz);
        }
        if (onParse) onParse(1);
        return {
            kind: 'spz', count: n, sourceCount: packed.sourceCount,
            positions: positions, colors: colors, scales: scales, rotations: rotations, opacities: opacities,
            minY: low[1] - center[1], boundingSphere: { center: [0, 0, 0], radius: Math.sqrt(radius2) }
        };
    }

    // 只为指定的 Z-up 资源转换坐标，不能把已有 Y-up 资源和编辑器根节点一起转动。
    function orientZUp(data) {
        var minY = Infinity, p = data.positions, n = data.normals, q = data.rotations;
        for (var i = 0; i < data.count; i++) {
            var j = 3 * i, y = p[j + 1];
            p[j + 1] = p[j + 2]; p[j + 2] = -y;
            minY = Math.min(minY, p[j + 1]);
            if (n) {
                y = n[j + 1];
                n[j + 1] = n[j + 2]; n[j + 2] = -y;
            }
            if (q) {
                var k = i * 4, x = q[k], ry = q[k + 1], z = q[k + 2], w = q[k + 3];
                q[k] = (x - w) * Math.SQRT1_2;
                q[k + 1] = (ry + z) * Math.SQRT1_2;
                q[k + 2] = (z - ry) * Math.SQRT1_2;
                q[k + 3] = (w + x) * Math.SQRT1_2;
            }
        }
        data.minY = minY;
        return data;
    }

    async function downloadSpz(url, maxPoints, onDownload, onParse) {
        var res = await fetch(url);
        if (!res.ok) throw new Error('SPZ 下载失败: HTTP ' + res.status);
        var total = res.headers.get('Content-Encoding') ? 0 : Number(res.headers.get('Content-Length'));
        var loaded = 0;
        var stream = res.body.pipeThrough(new TransformStream({
            transform: function (chunk, controller) {
                loaded += chunk.byteLength;
                if (total > 0) onDownload(Math.min(1, loaded / total));
                controller.enqueue(chunk);
            },
            flush: function () { onDownload(1); }
        }));
        var packed = await readSpz(stream, maxPoints);
        return decodeSpz(packed, onParse);
    }

    async function loadUrl(url, maxPoints, onDownload, onParse, asset) {
        var result;
        if (/\.spz(?:[?#]|$)/i.test(url)) {
            var progress = limitProgress(onDownload);
            if (maxPoints === 50000 && asset && asset.sourceCount > maxPoints && asset.previewBytes > 0) {
                try {
                    var preview = new URL(url);
                    preview.pathname += '.world-' + asset.previewBytes + '.bin';
                    result = await downloadSpz(preview.href, maxPoints, progress, onParse);
                    if (result.count !== maxPoints) throw new Error('SPZ 预览点数不匹配');
                    result.sourceCount = asset.sourceCount;
                    if (asset.voxel > 0) result.surface = true;
                } catch (err) {
                    console.warn('[3DGS] 轻量文件不可用，回退至原始 SPZ', err.message);
                    result = null;
                }
            }
            if (!result) result = await downloadSpz(url, maxPoints, progress, onParse);
        } else {
            result = await downloadPly(url, maxPoints, onDownload, onParse);
        }
        return asset && asset.zUp ? orientZUp(result) : result;
    }

    // 上传文件名唯一。按部署目录读取一次资源设置，缺少清单时直接加载原件。
    var manifest;
    async function getAsset(url) {
        if (typeof document === 'undefined') return null;
        var parsed = new URL(url);
        if (parsed.origin !== location.origin || !parsed.pathname.startsWith('/scenes/3dgs/')) return null;
        if (!manifest) {
            manifest = fetch('/scenes/3dgs/world-previews.json', { cache: 'no-cache' })
                .then(function (r) { return r.ok ? r.json() : {}; })
                .catch(function () { return {}; });
        }
        var entries = await manifest;
        return entries && entries[parsed.pathname];
    }

    async function downloadPly(url, maxPoints, onDownload, onParse) {
        var res = await fetch(url);
        if (!res.ok) throw new Error('下载失败: HTTP ' + res.status);
        var total = res.headers.get('Content-Encoding') ? 0 : Number(res.headers.get('Content-Length'));
        var reader = res.body.getReader();
        try {
            var head = await readHeaderStream(reader);
            var info = parseHeader(head.headerBytes);
            var data = await readDataStream(reader, head.dataLeft, head.headerBytes.length, total, limitProgress(onDownload));
            return parseVertices(data, info, maxPoints, limitProgress(onParse));
        } catch (err) {
            reader.cancel().catch(function () {});
            throw err;
        }
    }

    // 用同一个脚本作专用 Worker。只转移抽稀结果，原始 PLY、分数和索引随线程退出释放。
    if (typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope) {
        self.onmessage = async function (event) {
            try {
                var result = await loadUrl(event.data.url, event.data.maxPoints,
                    function (p) { self.postMessage({ download: p }); },
                    function (p) { self.postMessage({ parse: p }); }, event.data.asset);
                var transfer = Object.values(result).filter(ArrayBuffer.isView).map(function (a) { return a.buffer; });
                self.postMessage({ result: result }, Array.from(new Set(transfer)));
            } catch (err) {
                self.postMessage({ error: err.message });
            }
        };
        return;
    }

    var workerScript = typeof document !== 'undefined' && document.currentScript && document.currentScript.src;
    async function runLoad(url, maxPoints, onDownload, onParse) {
        var asset = await getAsset(url);
        function local() { return loadUrl(url, maxPoints, onDownload, onParse, asset); }
        if (!workerScript || typeof Worker === 'undefined') return local();
        var worker;
        try { worker = new Worker(workerScript); }
        catch (err) { return local(); } // 浏览器策略禁止 Worker
        return new Promise(function (resolve, reject) {
            worker.onerror = function (event) {
                event.preventDefault();
                worker.terminate();
                resolve(local()); // Worker 脚本加载失败
            };
            worker.onmessage = function (event) {
                var msg = event.data;
                if (msg.download !== undefined) return onDownload(msg.download);
                if (msg.parse !== undefined) return onParse(msg.parse);
                worker.terminate();
                if (msg.error !== undefined) reject(new Error(msg.error));
                else resolve(msg.result);
            };
            worker.postMessage({ url: url, maxPoints: maxPoints, asset: asset });
        });
    }

    // 串行处理不同文件，避免同时解码多份大 PLY。相同 URL + 预算合并下载和排序。
    // 缓存最多 4 份、每份不超过 6 MiB 的结果，多个渲染节点共享只读数组。
    var queue = Promise.resolve();
    var pending = new Map();
    var cache = new Map();

    async function loadPLY(input, options) {
        var opts = options || {};
        var maxPoints = Math.floor(Number(opts.maxPoints)) || 0;
        if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
            var bytes = input instanceof ArrayBuffer ? new Uint8Array(input)
                : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
            if (bytes[0] === 31 && bytes[1] === 139) {
                if (opts.onDownload) opts.onDownload(1);
                var packed = await readSpz(new Response(bytes).body, maxPoints, opts.onParse && limitProgress(opts.onParse));
                return decodeSpz(packed, opts.onParse);
            }
            var head = locateHeader(bytes);
            if (!head) throw new Error('PLY 缺少 end_header');
            var info = parseHeader(head.headerBytes);
            if (opts.onDownload) opts.onDownload(1);
            return parseVertices(head.dataLeft, info, maxPoints, opts.onParse);
        }
        if (typeof input !== 'string') throw new Error('loadPLY 需要 URL 字符串或 ArrayBuffer');

        // 相对路径以页面为准，不能以 Worker 所在的 js 目录为准。
        var url = typeof document !== 'undefined' ? new URL(input, document.baseURI).href : input;
        var key = maxPoints + ':' + url;
        if (!opts.noCache && cache.has(key)) {
            if (opts.onDownload) opts.onDownload(1);
            if (opts.onParse) opts.onParse(1);
            return cache.get(key);
        }
        var existing = !opts.noCache && pending.get(key);
        if (existing) {
            existing.listeners.push(opts);
            if (existing.onDownload && opts.onDownload) opts.onDownload(existing.onDownload);
            if (existing.onParse && opts.onParse) opts.onParse(existing.onParse);
            return existing.promise;
        }

        var job = { listeners: [opts] };
        function notify(name, p) {
            job[name] = p;
            job.listeners.forEach(function (listener) {
                if (!listener[name]) return;
                try { listener[name](p); }
                catch (err) { console.warn('[3DGS] 进度回调异常', err); }
            });
        }
        job.promise = queue.then(function () {
            return runLoad(url, maxPoints,
                function (p) { notify('onDownload', p); },
                function (p) { notify('onParse', p); });
        }).then(function (result) {
            var bytes = Object.values(result).reduce(function (n, a) { return n + (ArrayBuffer.isView(a) ? a.byteLength : 0); }, 0);
            if (!opts.noCache && bytes <= 6 * 1024 * 1024) {
                cache.set(key, result);
                if (cache.size > 4) cache.delete(cache.keys().next().value);
            }
            return result;
        }).finally(function () {
            if (!opts.noCache) pending.delete(key);
        });
        if (!opts.noCache) pending.set(key, job);
        // 只在队列中等待，不能因上一个文件失败而中断后续加载或保留大型结果。
        queue = job.promise.then(function () {}, function () {});
        return job.promise;
    }

    var api = { loadPLY: loadPLY };
    if (typeof window !== 'undefined') window.GaussianSplatLoader = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = { loadPLY: loadPLY, readSpz: readSpz };
})();
