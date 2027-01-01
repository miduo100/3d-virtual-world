/**
 * 济宁米多信息科技有限公司 版权所有
 * Three.js 代码输入适配器
 *
 * 目标：让低技术水平用户以任何方式提交 Three.js 代码都能被正确识别和预处理。
 * 支持输入形态：完整HTML文件、Markdown代码块、AI回复混杂文本、纯JS、URL链接
 *
 * 提供：
 *  1. detect(input)    — 输入形态识别，返回 { type, code, meta }
 *  2. extractFromHtml(html) — 从完整 HTML 提取内联 JS，保留被引用的着色器和数据
 *  3. runWithRescue(rawInput, options) — 容错救援链，逐级降级试运行
 */
(function (global) {
  'use strict';

  /**
   * 计算代码中可渲染对象数（Points/Line/Sprite/InstancedMesh/Group 等）
   * 用于救援链验证
   */
  function countRenderables(obj) {
    if (!obj) return 0;
    let count = 0;
    obj.traverse(function (child) {
      if (child.isMesh || child.isPoints || child.isLine ||
          child.isLineSegments || child.isLineLoop || child.isSprite ||
          (child.isInstancedMesh)) {
        count++;
      }
    });
    return count;
  }

  /**
   * 简单 hash 函数 (djb2)
   */
  function djb2(str) {
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash) + str.charCodeAt(i);
      hash = hash & hash; // Convert to 32bit integer
    }
    return (hash >>> 0).toString(16);
  }

  // 模板只在独立的空文档中解析，不挂到页面，不触发图片、iframe 或脚本加载。
  function readScripts(html, visit) {
    if (typeof DOMParser !== 'undefined') {
      const doc = new DOMParser().parseFromString('', 'text/html');
      const template = doc.createElement('template');
      template.innerHTML = html;
      template.content.querySelectorAll('script').forEach(s => {
        if (!s.closest('noscript')) visit(k => s.getAttribute(k), s.textContent);
      });
      return;
    }

    // Node 无 DOM。跳过注释和非脚本的原始文本区域，支持带引号和无引号的属性。
    const tags = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|template|noscript|iframe)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
    let tag;
    while ((tag = tags.exec(html))) {
      if (!tag[1]) continue;
      const close = new RegExp('</' + tag[1] + '\\s*>', 'ig');
      close.lastIndex = tags.lastIndex;
      const end = close.exec(html);
      if (!end) break;
      const body = html.slice(tags.lastIndex, end.index);
      tags.lastIndex = close.lastIndex;
      if (tag[1].toLowerCase() !== 'script') continue;
      const attrs = new Map();
      const attr = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let match;
      while ((match = attr.exec(tag[2]))) {
        const key = match[1].toLowerCase();
        if (!attrs.has(key)) attrs.set(key, match[2] ?? match[3] ?? match[4] ?? '');
      }
      visit(k => attrs.get(k) ?? null, body);
    }
  }

  // 这段函数会随代码一起保存。只为运行器的 document 桩补充文本查询，
  // 保留原有画布和容器查询。数据不作为 JS 语句或 HTML 运行。
  function installScriptText(doc, win, encoded) {
    if (!doc || doc.nodeType === 9) return;
    const nodes = new Map();
    for (const [id, type, text] of JSON.parse(decodeURIComponent(encoded))) {
      if (!nodes.has(id)) nodes.set(id, { id, type, text, textContent: text, innerText: text, innerHTML: text });
    }
    const byId = doc.getElementById.bind(doc);
    const query = doc.querySelector.bind(doc);
    doc.getElementById = id => nodes.get(id) || byId(id);
    doc.querySelector = selector => {
      const m = /^(?:script)?#([^\s]+)$/i.exec(selector);
      return (m && nodes.get(m[1])) || query(selector);
    };
    if (win && win.window !== win) win.document = doc;
  }

  function collect(parts, type) {
    const scripts = [], data = [], external = new Set();
    function visit(attr, body) {
      const mime = (attr('type') || '').split(';')[0].trim().toLowerCase();
      if (attr('nomodule') !== null || /^importmap(?:-shim)?$/.test(mime)) return;
      const src = attr('src');
      if (src !== null) {
        // 只展示文件名，不保留链接中的签名、账号或查询参数。
        try {
          const url = new URL(src, 'https://local.invalid/');
          const name = url.pathname.split('/').pop();
          if (/^https?:$/.test(url.protocol) && name) external.add(name.slice(-120));
        } catch (_) {}
        return;
      }
      if (!mime || /^(?:module(?:-shim)?|(?:text|application)\/(?:x-)?(?:java|ecma|type)script)$/.test(mime)) {
        if (body.trim()) scripts.push(body.trim());
      } else if (attr('id') && /shader|glsl|json|fragment|vertex|^text\/plain$/.test(mime)) {
        data.push([attr('id'), mime, body]);
      }
    }
    for (const part of parts) {
      if (part.html) readScripts(part.code, visit);
      else if (part.code) scripts.push(part.code);
    }
    const externalScripts = [...external];
    let code = scripts.join('\n;\n');
    if (code && data.length) {
      // 规范化会修正源码中的全角字符、HTML 实体及旧 API，不能连带改写原始数据。
      const encoded = encodeURIComponent(JSON.stringify(data)).replace(/\./g, '%2E');
      code = ';(' + installScriptText.toString() + ')(document, window, ' + JSON.stringify(encoded) + ');\n' + code;
    }
    let message = '已提取 ' + scripts.length + ' 段脚本' + (data.length ? '，保留 ' + data.length + ' 个着色器或数据块' : '');
    if (!code) message = externalScripts.length
      ? '页面只有外部脚本，请直接导入入口文件，或把它的代码放入内联 script 标签（' + externalScripts.slice(-4).join('、') + '）。'
      : '未找到可执行的内联脚本，请粘贴包含场景代码的 script 标签或 JS 源码。';
    return { type, code, meta: { message, scriptCount: scripts.length, dataCount: data.length, externalScripts } };
  }

  function extractFromHtml(html) {
    return html ? collect([{ html: true, code: html }], 'html').code : '';
  }

  /**
   * 检测用户输入形态
   * @param {string} input - 原始输入文本
   * @returns {{ type: string, code: string, meta: object }}
   *   type: 'html' | 'markdown' | 'mixed' | 'js' | 'url' | 'empty'
   */
  function detect(input) {
    let text = (input || '').trim();
    if (!text) return { type: 'empty', code: '', meta: { message: '输入为空' } };

    if (/^https?:\/\/\S+$/i.test(text)) {
      return { type: 'url', code: '', meta: { url: text, message: '检测到 URL 链接' } };
    }
    // 从网页复制时第一行常常是来源网址，后面才是源码。
    text = text.replace(/^https?:\/\/\S+[ \t]*\r?\n/i, '').trim();

    const page = /<!doctype\s+html|<(?:html|head|body)[\s>]/i;
    // 已是 JS 的内容里可能包含 HTML 字符串，不能把字符串当成另一段脚本。
    const markup = code => !/^(?:const|let|var|function|class|import|export)\b/.test(code) &&
      (page.test(code) || /<script[\s>]/i.test(code));
    // AI 回复常把 HTML 容器、着色器和入口 JS 写在不同围栏里。
    const fences = /^[ \t]*(```|~~~)[ \t]*([\w.-]*)[^\r\n]*\r?\n([\s\S]*?)^[ \t]*\1[ \t]*\r?$/gm;
    const parts = [];
    let fence;
    while ((fence = fences.exec(text))) {
      const lang = fence[2].toLowerCase();
      if (lang && !/^(?:m?js|javascript|three\.?js|typescript|ts|html?)$/.test(lang)) continue;
      const code = fence[3].trim();
      const html = /^html?$/.test(lang) || markup(code);
      parts.push({ html, code, lang });
    }
    if (parts.length) {
      const result = collect(parts, parts.some(p => p.html) ? 'html' : 'markdown');
      result.meta.fenceLang = parts[0].lang || 'plain';
      return result;
    }
    if (markup(text)) {
      const html = page.test(text) || /<(?:style|div|meta|canvas)[\s>]|<script[^>]*importmap/i.test(text);
      return collect([{ html: true, code: text }], html ? 'html' : 'mixed');
    }
    return { type: 'js', code: text, meta: { message: '检测为纯 JavaScript 代码' } };
  }

  /**
   * 容错救援链：逐级降级试运行，直到找到能产生有效对象的候选
   *
   * @param {string} rawInput  - 用户原始输入（HTML/MD/JS 任意形态）
   * @param {object} options   - 传递给 ThreeJSCodeRunner.runThreeJSCode 的选项
   *   必须包含: { THREE, container, mode }
   *   可选: normalizer - ThreeJSCodeNormalizer 实例
   * @returns {{ result: object|null, usedLabel: string, attempts: array, detection: object }}
   */
  function runWithRescue(rawInput, options) {
    options = options || {};
    const Runner = global.ThreeJSCodeRunner;
    if (!Runner) {
      return { result: null, usedLabel: 'none', attempts: [{ label: 'init', error: 'ThreeJSCodeRunner 未加载' }], detection: null };
    }

    const Normalizer = options.normalizer || global.ThreeJSCodeNormalizer;
    const detection = detect(rawInput);
    const attempts = [];

    // 清理预览容器
    function clearContainer() {
      const container = options.container;
      if (container && typeof container.innerHTML !== 'undefined') {
        container.innerHTML = '';
      }
    }

    // 收集候选代码列表
    const candidates = [];

    // 候选 1: 检测后的代码 + 完整规范化
    if (detection.code) {
      let normalized = detection.code;
      if (Normalizer && typeof Normalizer.normalize === 'function') {
        normalized = Normalizer.normalize(detection.code).code;
      }
      candidates.push({ label: '形态识别+规范化 (' + detection.type + ')', code: normalized });
    }

    // 候选 2: 仅安全检查规范化（不含激进规则）
    if (detection.code && Normalizer && typeof Normalizer.normalizeSafe === 'function') {
      const safeResult = Normalizer.normalizeSafe(detection.code);
      if (safeResult.code !== candidates[0].code) {
        candidates.push({ label: '仅安全规范化', code: safeResult.code });
      }
    }

    // 候选 3: 原始代码
    if (detection.code && candidates.length === 0) {
      candidates.push({ label: '原样 (' + detection.type + ')', code: detection.code });
    }

    // 逐个尝试
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      clearContainer();

      let resultObj;
      try {
        resultObj = Runner.runThreeJSCode(c.code, {
          mode: options.mode || 'world',
          THREE: options.THREE,
          container: options.container,
          renderer: options.renderer,
          camera: options.camera
        });
      } catch (e) {
        attempts.push({ label: c.label, error: '执行异常: ' + e.message });
        continue;
      }

      if (resultObj.error) {
        attempts.push({ label: c.label, error: resultObj.error.message || String(resultObj.error) });
        if (resultObj.dispose) resultObj.dispose();
        continue;
      }

      // 校验是否产生了有效对象
      const renderableCount = countRenderables(resultObj.object);
      if (renderableCount > 0) {
        return {
          result: resultObj,
          usedLabel: c.label,
          attempts: attempts,
          detection: detection
        };
      }

      // 对象为空但可能有 onFrame（如代码在 animate 里异步添加）
      if (resultObj.onFrame && typeof resultObj.onFrame === 'function') {
        try { resultObj.onFrame(); } catch (e) { /* ignore */ }
        const retryCount = countRenderables(resultObj.object);
        if (retryCount > 0) {
          return {
            result: resultObj,
            usedLabel: c.label + '（执行 onFrame 后检测到对象）',
            attempts: attempts,
            detection: detection
          };
        }
      }

      attempts.push({ label: c.label, error: '代码执行成功但未产生可渲染对象（0个Mesh/Points/Line）' });
      if (resultObj.dispose) resultObj.dispose();
    }

    return { result: null, usedLabel: 'none', attempts: attempts, detection: detection };
  }

  global.ThreeJSInputAdapter = {
    detect: detect,
    extractFromHtml: extractFromHtml,
    runWithRescue: runWithRescue,
    countRenderables: countRenderables,
    djb2: djb2
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.ThreeJSInputAdapter;
  }
})(typeof window !== 'undefined' ? window : this);
