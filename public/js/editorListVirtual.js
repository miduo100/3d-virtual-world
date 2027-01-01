/**
 * editorListVirtual.js — 世界编辑器对象列表虚拟化（v2.0.0）
 * ------------------------------------------------------------------
 * 背景（2026-10-19 会话3 / P2-1）：
 *   world_editor.html 的左右两个对象列表把 4317 个世界对象各自渲染成一行
 *   （左 4317 行 ≈ 43k DOM 节点、右 4317 行 ≈ 43k），合计 8.6 万节点，
 *   占整页 88,762 节点的 97%。全量 innerHTML 重建 304ms，
 *   而任何列表 DOM 变更都会触发全页样式重算（会话1 实测 16ms/次）。
 *
 * 做法：固定行高的滚动窗口——只渲染视口内约 50 行，上下用占位高度撑开滚动条。
 *   · 行 HTML 由页面传入的 renderRow 生成（**标记与 onclick 语义完全沿用原实现**，
 *     因此点击/多选/锁定徽标/删除/定位等行为零变化）
 *   · 选中变化只改可见对象的 class，编组行按需更新三态和“编辑中”标记
 *   · 滚动时复用重叠行。数据重建（即使等长）调用 setItems，纯选择变化只调用 setSelected
 *
 * 用法：
 *   const vl = EditorListVirtual.create({
 *     container: el,                      // 滚动容器（内部会被清空重建）
 *     renderRow: (item, isSelected) => '<div class="...">...</div>',
 *     idOf: (item) => item.id,            // 可选，默认 item.id
 *     overscan: 6,                        // 视口外上下各多渲染几行
 *     fallbackPitch: 66                   // 行距测量失败时的兜底（px）
 *   });
 *   vl.setItems(list); vl.setSelected(selArr); vl.render();
 *   vl.setFilter(fn); vl.scrollToId(id); vl.invalidate(); vl.stats();
 *
 * 诊断：window.EditorListVirtual.stats() 汇总所有实例。
 */
(function () {
    'use strict';
    if (window.EditorListVirtual) return;

    var instances = [];

    function create(opts) {
        opts = opts || {};
        var container = opts.container;
        if (!container) throw new Error('[EditorListVirtual] 缺少 container');
        var idOf = opts.idOf || function (it) { return it.id; };
        var renderRow = opts.renderRow;
        var overscan = opts.overscan == null ? 6 : opts.overscan;
        var fallbackPitch = opts.fallbackPitch || 60;
        if (typeof renderRow !== 'function') throw new Error('[EditorListVirtual] 缺少 renderRow');

        // ---- DOM 骨架：spacer（撑高滚动条）+ window（视口内行） ----
        var spacer = document.createElement('div');
        spacer.className = 'vl-spacer';
        spacer.style.position = 'relative';
        spacer.style.width = '100%';
        spacer.style.overflowAnchor = 'none'; // 增删前排节点时不让浏览器自动补偿滚动位置
        var win = document.createElement('div');
        win.className = 'vl-window';
        win.style.position = 'absolute';
        win.style.left = '0';
        win.style.right = '0';
        win.style.top = '0';
        spacer.appendChild(win);
        container.innerHTML = '';
        container.appendChild(spacer);

        var items = [];        // 原始数据
        var visible = [];      // 过滤后的数据
        var filterFn = null;
        var indexById = null;  // 按需建立，直到下次数据变更
        var pendingIndex = -1; // 隐藏时的定位请求，展开后执行
        var sel = new Set();
        var selectionDirty = false;
        var groupHtml = new Map(); // 只保留当前窗口的组行原始 HTML
        var pitch = fallbackPitch;
        var pitchExact = false;
        var rowsReady = false;
        var start = 0, end = 0;
        var raf = null;
        var destroyed = false;
        var stats = { renders: 0, fullRenders: 0, rowsWritten: 0, selOnly: 0, incrementalRenders: 0 };

        // 行距实测：渲染一行量一次（不确定时用兜底并稍后重试）
        function calibrate() {
            if (pitchExact || !visible.length) return;
            win.innerHTML = renderRow(visible[0], false);
            rowsReady = false;
            var row = win.firstElementChild;
            if (!row) return;
            var h = row.getBoundingClientRect().height;
            var mb = parseFloat(getComputedStyle(row).marginBottom) || 0;
            if (h > 4) { pitch = Math.round((h + mb) * 100) / 100; pitchExact = true; }
        }

        function rowsHtml(from, to) {
            var html = '';
            for (var i = from; i < to; i++) {
                var it = visible[i];
                var row = renderRow(it, sel.has(String(idOf(it)))).trim();
                if (it.__isGroup) groupHtml.set(i, row);
                html += row;
            }
            stats.rowsWritten += to - from;
            return html;
        }

        function syncSelection() {
            var rows = win.children;
            for (var i = start; i < end; i++) {
                var it = visible[i];
                var el = rows[i - start];
                if (it.__isGroup) {
                    var html = renderRow(it, false).trim();
                    if (html !== groupHtml.get(i)) {
                        el.outerHTML = html;
                        groupHtml.set(i, html);
                        stats.rowsWritten++;
                    }
                    continue;
                }
                if (it.__isGroupMore) continue;
                var on = sel.has(String(idOf(it)));
                el.classList.toggle('selected', on);
                var check = el.querySelector('.right-object-check');
                if (check) check.classList.toggle('checked', on);
            }
        }

        // [start,end) 与新窗口相交时只补两端，保留中间节点和鼠标交互状态。
        function moveWindow(from, to) {
            if (!rowsReady || from >= end || to <= start) {
                groupHtml.clear();
                win.innerHTML = rowsHtml(from, to);
                stats.fullRenders++;
                rowsReady = true;
            } else {
                while (start < from) {
                    groupHtml.delete(start++);
                    win.firstElementChild.remove();
                }
                while (end > to) {
                    groupHtml.delete(--end);
                    win.lastElementChild.remove();
                }
                if (selectionDirty) syncSelection();
                if (from < start) win.insertAdjacentHTML('afterbegin', rowsHtml(from, start));
                if (to > end) win.insertAdjacentHTML('beforeend', rowsHtml(end, to));
                stats.incrementalRenders++;
            }
            start = from;
            end = to;
            win.style.transform = 'translateY(' + (start * pitch) + 'px)';
        }

        function render(force) {
            if (destroyed) return;
            if (force) invalidate();
            // 左栏只有 max-height，首屏撑高前 clientHeight 可能为零。用内容宽度识别隐藏面板。
            if (!spacer.clientWidth) return;
            stats.renders++;
            calibrate();
            var n = visible.length;
            if (!rowsReady) spacer.style.height = (n * pitch) + 'px';
            var pad = parseFloat(getComputedStyle(container).paddingTop) || 0;
            var viewH = container.clientHeight;
            var scrollTop = container.scrollTop;
            if (pendingIndex >= 0 && viewH > 0) {
                // 只比较实际视口，预渲染区域里的行可能还在屏幕外。远跳直接定位到目标窗口。
                var top = pad + pendingIndex * pitch;
                if (top < scrollTop || top + pitch > scrollTop + viewH) {
                    container.scrollTop = Math.max(0, top + (pitch - viewH) / 2);
                    scrollTop = container.scrollTop;
                }
                pendingIndex = -1;
            }
            var first = Math.floor(Math.max(0, scrollTop - pad) / pitch);
            var count = Math.ceil(viewH / pitch) + overscan * 2 + 1;
            var from = Math.max(0, Math.min(first - overscan, n - count));
            var to = Math.min(n, from + count);
            if (!rowsReady || from !== start || to !== end) {
                moveWindow(from, to);
            } else if (selectionDirty) {
                syncSelection();
                stats.selOnly++;
            }
            selectionDirty = false;
        }

        function invalidate() { rowsReady = false; }

        function scheduleRender() {
            if (destroyed || raf !== null) return;
            raf = requestAnimationFrame(function () {
                raf = null;
                render(false);
            });
        }
        container.addEventListener('scroll', scheduleRender, { passive: true });

        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleRender) : null;
        if (observer) observer.observe(container);
        else window.addEventListener('resize', scheduleRender);

        function rebuildVisible() {
            visible = filterFn ? items.filter(filterFn) : items;
            indexById = null;
            pendingIndex = -1;
            invalidate();
        }

        var api = {
            setItems: function (arr, sameSource) {
                // 连续输入时，前几位经常命中同一组对象。仅在同一轮数据中复用，
                // 改名、锁定、替换对象等仍无条件重建，不能只比较长度。
                if (sameSource && arr.length === items.length &&
                    arr.every(function (row, i) { return row === items[i]; })) return;
                items = arr || [];
                rebuildVisible();
            },
            setFilter: function (fn) {
                filterFn = typeof fn === 'function' ? fn : null;
                rebuildVisible();
                container.scrollTop = 0;
                render(false);
            },
            setSelected: function (arr) {
                sel = new Set();
                if (arr) for (var i = 0; i < arr.length; i++) sel.add(String(idOf(arr[i])));
                pendingIndex = -1;
                selectionDirty = true;
            },
            invalidate: invalidate,
            render: render,
            scrollToId: function (id) {
                if (!indexById) {
                    indexById = new Map();
                    for (var i = 0; i < visible.length; i++) indexById.set(String(idOf(visible[i])), i);
                }
                var idx = indexById.get(String(id));
                if (idx === undefined) return false;
                pendingIndex = idx;
                render(false);
                return true;
            },
            stats: function () {
                return {
                    total: visible.length, start: start, end: end, rendered: end - start,
                    pitch: pitch, pitchExact: pitchExact,
                    renders: stats.renders, fullRenders: stats.fullRenders,
                    selOnly: stats.selOnly, rowsWritten: stats.rowsWritten,
                    incrementalRenders: stats.incrementalRenders
                };
            },
            _destroy: function () {
                destroyed = true;
                container.removeEventListener('scroll', scheduleRender);
                if (observer) observer.disconnect();
                else window.removeEventListener('resize', scheduleRender);
                if (raf !== null) cancelAnimationFrame(raf);
                var k = instances.indexOf(api);
                if (k >= 0) instances.splice(k, 1);
            }
        };
        instances.push(api);
        return api;
    }

    window.EditorListVirtual = {
        create: create,
        stats: function () {
            return instances.map(function (v) { return v.stats(); });
        }
    };
    console.log('[EditorListVirtual] 已加载（对象列表虚拟化）');
})();
