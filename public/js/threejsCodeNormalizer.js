/**
 * 济宁米多信息科技有限公司 版权所有
 * Three.js 代码规范化管道
 *
 * 在用户代码进入运行器之前，执行一系列安全、兼容的修正操作。
 * 每一步都记录修复内容，以便向用户展示诊断信息。
 *
 * 管道规则：
 *  1. 全角安全字符修正（仅分号/逗号/空格/零宽/BOM，不碰引号）
 *  2. HTML 实体反转义
 *  3. 不可见字符清理
 *  4. 模块导入、导出及 TypeScript 声明处理
 *  5. 老版 Three.js API 桥接
 *  6. 敏感模式检测（fetch/XHR/cookie 等）
 *
 * 提供：
 *  1. normalize(code, opts)   — 完整规范化，返回 { code, fixes }
 *  2. normalizeSafe(code) — 仅安全规则，返回 { code, fixes }
 */
(function (global) {
  'use strict';

  // ---------- 全角字符映射（仅安全字符，不碰引号） ----------
  var SAFE_FULLWIDTH_MAP = {
    '\uff1b': ';',   // 全角分号 ；
    '\uff0c': ',',   // 全角逗号 ，
    '\uff08': '(',   // 全角左括号（
    '\uff09': ')',   // 全角右括号）
    '\u3000': ' ',   // 全角空格
    '\u00a0': ' ',   // 不间断空格 &nbsp;
    '\u200b': '',    // 零宽空格
    '\u200c': '',    // 零宽连字符
    '\u200d': '',    // 零宽断字符
    '\ufeff': '',    // BOM
    '\uff3d': '[',   // 全角左方括号【
    '\uff3e': ']',   // 全角右方括号】
    '\uff5b': '{',   // 全角左大括号｛
    '\uff5d': '}'    // 全角右大括号｝
  };

  // ---------- HTML 实体映射 ----------
  var HTML_ENTITY_MAP = {
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&#x27;': "'",
    '&amp;': '&'
  };

  // r185 原生支持 colorSpace、AgXToneMapping 等。旧编码值由运行器的原型桥处理。
  // 仅转换有等价替代的几何体，Geometry.vertices / faces 需要手工移植。
  var LEGACY_API_REPLACEMENTS = [
    [/\.addAttribute\s*\(/g, '.setAttribute('],
    [/\bTHREE\.Math\./g, 'THREE.MathUtils.'],
    [/\.(Box|Circle|Cone|Cylinder|Dodecahedron|Extrude|Icosahedron|Lathe|Octahedron|Plane|Polyhedron|Ring|Shape|Sphere|Tetrahedron|Torus|TorusKnot|Tube)BufferGeometry\b/g, '.$1Geometry'],
    [/\bTHREE\.CubeGeometry\b/g, 'THREE.BoxGeometry']
  ];

  // ---------- 敏感模式（用于安全警告） ----------
  var SENSITIVE_PATTERNS = [
    { pattern: /\bfetch\s*\(/g, name: 'fetch()', risk: 'high' },
    { pattern: /\bXMLHttpRequest\b/g, name: 'XMLHttpRequest', risk: 'high' },
    { pattern: /\bdocument\.cookie\b/g, name: 'document.cookie', risk: 'high' },
    { pattern: /\blocalStorage\b/g, name: 'localStorage', risk: 'high' },
    { pattern: /\bsessionStorage\b/g, name: 'sessionStorage', risk: 'high' },
    { pattern: /\beval\s*\(/g, name: 'eval()', risk: 'high' },
    { pattern: /\bnew\s+Worker\s*\(/g, name: 'new Worker()', risk: 'medium' },
    { pattern: /\bimport\s*\(/g, name: 'import() 动态导入', risk: 'medium' },
    { pattern: /\brequire\s*\(/g, name: 'require()', risk: 'medium' },
    { pattern: /\batob\s*\(/g, name: 'atob()', risk: 'low' },
    { pattern: /\bbtoa\s*\(/g, name: 'btoa()', risk: 'low' },
    { pattern: /\bnew\s+WebSocket\s*\(/g, name: 'new WebSocket()', risk: 'medium' },
  ];

  // ---------- 不可用语法检测（TypeScript/JSX等） ----------
  var UNSUPPORTED_SYNTAX = [
    { pattern: /\bTHREE\.(?:Geometry|Face3)\b/g, name: 'THREE.Geometry / Face3 已移除，请将顶点和索引改写为 BufferGeometry', severity: 'error' },
    { pattern: /function\s+\w+\s*\([^)]*:\s*\w+[^)]*\)\s*:\s*\w+\s*\{/g, name: 'TypeScript 类型注解（函数）', severity: 'error' },
    { pattern: /:\s*(number|string|boolean|void|any|null|undefined)\s*[,=;)}]/g, name: 'TypeScript 类型注解（变量）', severity: 'warning' },
    { pattern: /<(mesh|group|boxGeometry|sphereGeometry|ambientLight|directionalLight|perspectiveCamera)\b[^>]*\/>/gi, name: 'JSX/React Three Fiber 语法', severity: 'error' },
  ];

  /**
   * 执行规范化，返回 { code, fixes }
   * @param {string} code - 原始代码
   * @param {object} opts
   *   opts.aggressive - 是否启用激进修正（默认 true）
   *   opts.stripExports - 是否剥离 export 语句（默认 true）
   *   opts.stripImports - 是否剥离 import 语句（默认 true，调用方兼容性处理）
   *   opts.stripTypeScript - 是否将 TypeScript 转译为 JavaScript（默认 true）
   *   opts.detectSensitive - 是否检测敏感模式（默认 true）
   *   opts.detectUnsupported - 是否检测不可用语法（默认 true）
   */
  function normalize(code, opts) {
    opts = opts || {};
    if (!code || typeof code !== 'string') return { code: '', fixes: [] };
    var fixes = [];
    var protectedCode = protectLiterals(code);
    var result = protectedCode.code;

    // 规则 1: 全角安全字符修正
    var fullwidthResult = fixFullwidthSafe(result);
    if (fullwidthResult.count > 0) {
      result = fullwidthResult.text;
      fixes.push({ rule: 'fullwidth_safe', count: fullwidthResult.count, description: '全角字符修正 ×' + fullwidthResult.count + '（分号/逗号/空格/零宽）' });
    }

    // 规则 2: HTML 实体反转义
    var entityResult = decodeHTMLEntities(result);
    if (entityResult.count > 0) {
      result = entityResult.text;
      fixes.push({ rule: 'html_entity', count: entityResult.count, description: 'HTML 实体反转义 ×' + entityResult.count, details: entityResult.details });
    }

    // 规则 3: 不可见字符清理（再次确保）
    var cleanResult = cleanInvisible(result);
    if (cleanResult.count > 0) {
      result = cleanResult.text;
      fixes.push({ rule: 'invisible_chars', count: cleanResult.count, description: '不可见字符清理 ×' + cleanResult.count });
    }

    result = protectedCode.restore(result);
    // 已离线转换的 IFC 示例。只替换该文件对应的完整加载段，保留页面其他逻辑。
    if (opts.aggressive !== false && result.includes('rac_advanced_sample_project.ifc')) {
      const converted = useConvertedIfc(result);
      if (converted.count) {
        result = converted.text;
        fixes.push({rule:'local_ifc', count:converted.count, description:'教学楼使用本地转换的 GLB 模型，无需在线加载 IFC 解析器'});
      }
    }
    // 先解析 import 绑定，避免 TS 断言清理误删 as 别名。
    if (opts.stripImports !== false) {
      var decl = autoDeclareImports(result);
      if (decl.count) {
        result = decl.stripped;
        fixes.push({
          rule: 'strip_imports', count: decl.count,
          description: '剥离 import 语句 ×' + decl.count + (decl.stubs.length ? '，绑定 ' + decl.stubs.length + ' 个变量' : '')
        });
      }
    }

    // TypeScript → JavaScript，先处理 export type 等类型声明。
    if (opts.stripTypeScript !== false) {
      var tsResult = stripTypeScript(result);
      if (tsResult.count > 0) {
        result = tsResult.text;
        fixes.push({ rule: 'strip_typescript', count: tsResult.count, description: 'TypeScript → JavaScript 转译' + (tsResult.method ? ' (' + tsResult.method + ')' : '') });
      }
    }

    // 规则 5: export 剥离
    var exportedEntries = [];
    if (opts.stripExports !== false) {
      var exportResult = stripExports(result);
      if (exportResult.count > 0) {
        result = exportResult.text;
        fixes.push({ rule: 'strip_exports', count: exportResult.count, description: '剥离 export 语句 ×' + exportResult.count });
      }
      exportedEntries = exportResult.exportedFunctions || [];
      // 入口名回写：导出的函数名以 var __export_entries 形式嵌入代码尾部，
      // 使"admin 预规范化 → 运行器二次规范化 → 存库后再预览"全链路中入口信息不丢失
      if (exportedEntries.length > 0) {
        result += '\nvar __export_entries = ' + JSON.stringify(exportedEntries) + ';';
      }
    }

    // 处理生成的 THREE.* 绑定，命名导入和全局 API 使用相同的兼容规则。
    if (opts.aggressive !== false) {
      var legacyResult = bridgeLegacyAPI(result);
      if (legacyResult.count > 0) {
        result = legacyResult.text;
        fixes.push({ rule: 'legacy_api', count: legacyResult.count, description: '老版 Three.js API 桥接 ×' + legacyResult.count, details: legacyResult.details });
      }
    }

    // 规则 6: 敏感模式检测
    if (opts.detectSensitive !== false) {
      var sensitiveWarnings = detectSensitive(result);
      if (sensitiveWarnings.length > 0) {
        fixes.push({ rule: 'sensitive_detect', count: sensitiveWarnings.length, description: '检测到 ' + sensitiveWarnings.length + ' 处敏感模式', details: sensitiveWarnings });
      }
    }

    // 规则 7: 不可用语法检测
    if (opts.detectUnsupported !== false) {
      var unsupportedWarnings = detectUnsupported(protectLiterals(result).code);
      if (unsupportedWarnings.length > 0) {
        fixes.push({ rule: 'unsupported_syntax', count: unsupportedWarnings.length,
          description: '检测到不兼容语法 · ' + unsupportedWarnings.map(w => w.name).join('、'), details: unsupportedWarnings });
      }
    }

    return { code: result, fixes: fixes, exportedEntries: exportedEntries };
  }

  /**
   * 仅安全规范化（不含激进规则如 legacy_api）
   */
  function normalizeSafe(code) {
    return normalize(code, { aggressive: false, stripExports: true, stripImports: true, stripTypeScript: true });
  }

  // ========== 内部函数 ==========

  function fixFullwidthSafe(text) {
    var count = 0;
    var result = text.replace(/[\uff1b\uff0c\uff08\uff09\u3000\u00a0\u200b-\u200d\ufeff\uff3d\uff3e\uff5b\uff5d]/g, function (char) {
      count++;
      return SAFE_FULLWIDTH_MAP[char];
    });
    return { text: result, count: count };
  }

  function decodeHTMLEntities(text) {
    var count = 0;
    var result = text;
    // &amp; 必须最后处理
    var order = ['&lt;', '&gt;', '&quot;', '&#39;', '&apos;', '&#x27;', '&amp;'];
    var details = [];
    order.forEach(function (entity) {
      var before = result;
      var parts = result.split(entity);
      if (parts.length > 1) {
        var cnt = parts.length - 1;
        count += cnt;
        details.push({ entity: entity, replacement: HTML_ENTITY_MAP[entity], count: cnt });
        result = parts.join(HTML_ENTITY_MAP[entity]);
      }
    });
    return { text: result, count: count, details: details };
  }

  function cleanInvisible(text) {
    var count = 0;
    var result = text.replace(/[\u200b\u200c\u200d\ufeff\u200e\u200f]/g, function () {
      count++;
      return '';
    });
    return { text: result, count: count };
  }

  // 字符串、模板（含着色器正文）、正则和注释不参与文本转换。
  // 模块匹配时注释等长替为空格，保留偏移量，便于只改声明、不动相邻语句。
  function protectLiterals(text) {
    const values = [];
    const pattern = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|((?:[=,:;(!&|?]|\breturn)\s*)\/(?![*/])(?:\\.|[^/\\\r\n[]|\[(?:\\.|[^\]\\\r\n])*\])+\/[a-z]*|[\uE000-\uE001]/g;
    const code = text.replace(pattern, (value, prefix = '') => {
      if (prefix) value = value.slice(prefix.length);
      const kind = /^\/[/*]/.test(value) ? 'c' : /^['"]/.test(value) ? 's' : 'v';
      return prefix + '\uE000' + kind + (values.push(value) - 1) + '\uE001';
    });
    return {
      code,
      restore: s => s.replace(/\uE000[csv](\d+)\uE001/g, (_, i) => values[i]),
      view: () => code.replace(/\uE000c\d+\uE001/g, m => ' '.repeat(m.length))
    };
  }

  function bridgeLegacyAPI(text) {
    const masked = protectLiterals(text);
    var count = 0;
    var result = masked.code;
    var details = [];
    LEGACY_API_REPLACEMENTS.forEach(function (item) {
      var matches = result.match(item[0]);
      if (matches) {
        count += matches.length;
        details.push({ api: item[0].toString(), count: matches.length });
        result = result.replace(item[0], item[1]);
      }
    });
    for (const api of ['Geometry', 'Face3']) {
      const hits = result.match(new RegExp('\\bTHREE\\.' + api + '\\b', 'g'));
      if (hits) details.push({ api: 'THREE.' + api, count: hits.length, fatal: true,
        suggestion: '请将顶点和索引改写为 BufferGeometry。' });
    }
    return { text: masked.restore(result), count: count, details: details };
  }

  // 对静态模块声明做范围替换。只识别明确的声明文法，可保留同一行的后续代码。
  function rewriteDeclarations(text, pattern, replace) {
    const masked = protectLiterals(text);
    let last = 0, result = '', count = 0;
    for (const match of masked.view().matchAll(pattern)) {
      if (/[.$]/.test(masked.code.charAt(match.index - 1))) continue;
      const replacement = replace(match, masked.restore);
      if (replacement === undefined) continue;
      result += masked.code.slice(last, match.index) + replacement;
      last = match.index + match[0].length;
      count++;
    }
    return { text: masked.restore(result + masked.code.slice(last)), count };
  }

  function useConvertedIfc(text) {
    const segment = /\bconst\s+ifcAPI\s*=\s*new\s+IfcAPI\s*\(\s*\)\s*;[^;]*;[^;]*;\s*const\s+response\s*=\s*await\s+fetch\s*\(\s*(\uE000s\d+\uE001)\s*\)\s*;[^;]*;[^;]*;\s*loadAllGeometry\s*\(\s*ifcAPI\s*,\s*modelID\s*\)\s*;\s*ifcAPI\.CloseModel\s*\(\s*modelID\s*\)\s*;/g;
    return rewriteDeclarations(text, segment, ([match, file], restore) => {
      if (restore(file).slice(1,-1) !== 'models/ifc/rac_advanced_sample_project.ifc') return;
      const parts = match.split(';').map(line => line.replace(/\s/g,''));
      if (parts[1] !== 'ifcAPI.SetWasmPath(WEB_IFC_WASM_PATH)' || parts[2] !== 'awaitifcAPI.Init()' ||
          parts[4] !== 'constdata=newUint8Array(awaitresponse.arrayBuffer())' ||
          parts[5] !== 'constmodelID=ifcAPI.OpenModel(data,{COORDINATE_TO_ORIGIN:true})') return;
      return 'new THREE.GLTFLoader().load("/models/threejs-samples/rac_advanced_sample_project.glb", model => scene.add(model.scene));';
    });
  }

  function namedBindings(list) {
    const pairs = [];
    for (const item of list.split(',')) {
      const pair = item.trim().match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (pair) pairs.push([pair[1], pair[2] || pair[1]]);
    }
    return pairs;
  }

  function stripExports(text) {
    if (!/\bexport\b/.test(text)) return { text, count: 0, exportedFunctions: [] };
    const entries = new Set();
    let defaultName;
    const pattern = /\bexport\b\s*(?:default\b\s*((?:async\s+)?function|class)\b(?:\s+([A-Za-z_$][\w$]*))?|default\b|(?:type\s*)?\{([^{}]*)\}(?!\s*from\b)|(?=((?:async\s+)?function|class|let|var|const)\s+([A-Za-z_$][\w$]*)))/g;
    const result = rewriteDeclarations(text, pattern, ([decl, kind, name, list, keyword, binding]) => {
      if (kind) {
        if (!name) return kind + ' __export_default';
        defaultName = name;
        return kind + ' ' + name;
      }
      if (list !== undefined) {
        if (!/^export\s*type\b/.test(decl)) {
          for (const [local, exported] of namedBindings(list)) {
            if (exported === 'default') defaultName = local;
            else entries.add(local);
          }
        }
        return ';';
      }
      if (keyword) {
        if (keyword !== 'class') entries.add(binding);
        return '';
      }
      return 'var __export_default = ';
    });
    if (defaultName) result.text += '\n;var __export_default = ' + defaultName + ';';
    return { ...result, exportedFunctions: Array.from(entries) };
  }

  /**
   * TypeScript → JavaScript 转译
   *
   * 优先使用 @babel/standalone（若页面已加载）进行完整 TS→JS 转译，
   * 可处理类型注解、interface、type alias、as const、satisfies、! 断言等所有 TS 语法。
   *
   * 若 Babel 未加载或解析失败，则使用逐行扫描 + 正则兜底：
   *   - export type / export interface / type / interface 块（大括号深度匹配）
   *   - export type { ... } 类型导出
   *   - 行内类型注解 : Type
   *   - as const / as Type
   *   - satisfies Type
   *   - 非空断言 !
   *
   * @returns { text, count, method }
   */
  function stripTypeScript(source) {
    if (!source) return { text: source, count: 0 };
    const protectedCode = protectLiterals(source);
    const code = protectedCode.code;
    // 只在检测到 TS 语法时转译，避免每次预览都重新格式化纯 JS 和 GLSL。
    var hasTS =
      /export\s+(type|interface|enum)\b/.test(code) ||
      /\b(type|interface|enum)\s+\w+/.test(code) ||
      /:\s*(string|number|boolean|void|any|null|undefined|never|unknown|object)\b/.test(code) ||
      /\b(const|let|var)\s+\w+\s*:\s*[A-Za-z_$][\w$.]*/.test(code) ||        // 变量类型注解
      /\b(const|let|var)\s+\{[^}]*\}\s*:\s*[A-Za-z_$][\w$.]*/.test(code) ||  // 解构类型
      /\)\s*:\s*[A-Za-z_$][\w$.]*/.test(code) ||                              // 返回类型
      /\(\s*\w+\s*(?:\?\s*)?:\s*[A-Za-z_$][\w$.]*/.test(code) ||              // 函数参数类型
      /^\s+\w+[!?]?\s*:\s*(?:(?:string|number|boolean|void|any|null|undefined|never|unknown|object)\b|[A-Za-z_$][\w$.]*(?:<[^>]+>|\[\]))/m.test(code) ||                   // 类属性类型（收窄：仅 TS 关键字或泛型/数组形式，避免误伤对象字面量行尾属性）
      /\bas\s+(?:const|[A-Z][\w$.]*)\b/.test(code) ||
      /\bsatisfies\s+/.test(code) ||
      /\b(function|class)\s+\w+\s*<[^>]+>/.test(code);                        // 泛型声明
    if (!hasTS) return { text: source, count: 0 };

    if (typeof Babel !== 'undefined' && Babel && Babel.transform) {
      // 三目表达式和 export 别名也可能命中上面的特征，无需改写合法的 JS。
      if (Babel.packages?.parser?.parse) {
        try {
          Babel.packages.parser.parse(source, { sourceType: 'module', allowReturnOutsideFunction: true });
          return { text: source, count: 0 };
        } catch (_) { /* 继续按 TS 解析 */ }
      }
      try {
        var out = Babel.transform(source, {
          filename: 'snippet.ts',
          presets: [['typescript', { allowDeclareFields: true, onlyRemoveTypeImports: true }]],
          sourceType: 'module',
          parserOpts: { allowReturnOutsideFunction: true },
          retainLines: true
        });
        return { text: out.code, count: out.code === source ? 0 : 1, method: 'babel' };
      } catch (e) {
        console.warn('[ThreeJSCodeNormalizer] Babel 转译失败，回退正则兜底:', e && e.message);
      }
    }

    // 按类型声明边界清理，避免把与结束大括号同行的初始化代码一起丢弃。
    const typeDecl = /\b(?:export\s+)?(?:interface|enum|type)\s+[\w$]+(?:<[^;{}]*>)?\s*(?:=\s*|(?:extends\s+[^{;]+)?(?=\{))/g;
    let result = '', start = 0, found;
    while ((found = typeDecl.exec(code))) {
      const from = typeDecl.lastIndex;
      let end = from, depth = 0;
      for (; end < code.length; end++) {
        const ch = code[end];
        if (ch === '{') depth++;
        else if (ch === '}' && --depth <= 0) { end++; break; }
        else if (!depth && /[;\r\n]/.test(ch)) break;
      }
      if (depth !== 0 || end <= from) continue;
      result += code.slice(start, found.index);
      start = typeDecl.lastIndex = end;
    }
    result += code.slice(start);

    // 2. 移除类型注解（仅在声明上下文中，避免误伤对象字面量/switch-case）

    // 2a. 可选参数标记: param?: Type → param: Type（仅后跟已知类型时）
    result = result.replace(
      /\b(\w+)\?\s*:\s*(?=(?:string|number|boolean|void|any|null|undefined|never|unknown|object|THREE\.\w+|[A-Za-z_$][\w$.]*|\{[^{}]*\}))/g,
      '$1:'
    );

    // 2b. 变量声明: const x: Type = ... → const x = ...
    //     支持: 泛型 Type<T>, 数组 Type[], 联合 Type | null, 内联对象类型
    result = result.replace(
      /\b(const|let|var)\s+(\w+)\s*:\s*(?:[A-Za-z_$][\w$.]*(?:<[^>]*>)?(?:\[\])*(?:\s*\|[^=;,\n]+)?|\{[^{}]*\})/g,
      '$1 $2'
    );

    // 2c. 解构声明: const { x, y }: Type = ... → const { x, y } = ...
    result = result.replace(
      /\b(const|let|var)\s+(\{[^}]*\})\s*:\s*[A-Za-z_$][\w$.]*(?:<[^>]*>)?/g,
      '$1 $2'
    );

    // 在明确的函数声明和箭头函数中，支持 (T: typeof THREE): T.Mesh 等命名类型。
    result = result.replace(
      /(\bfunction(?:\s+\w+)?\s*|(?:=|\bdefault\b)\s*(?:async\s*)?)\(([^(){}]*)\)(?:\s*:\s*[\w$.]+(?:<[^;{}>]*>)?(?:\[\])*)?(?=\s*(?:\{|=>))/g,
      function (all, prefix, params) {
        return prefix + '(' + params.replace(/(^|,)(\s*[\w$]+)\s*:\s*(?:typeof\s+)?[\w$.]+(?:<[^;{}>]*>)?(?:\[\])*(?=\s*(?:,|=|$))/g, '$1$2') + ')';
      }
    );
    // 2d. 函数返回类型: ): Type { 或 ): Type => → ) {
    //     支持: 关键字（含联合）、泛型 Type<T>、数组 Type[]；同时匹配 { 和 =>
    //     收窄：裸标识符不再视为类型——与三目运算 cond ? f(): g => h 中的合法 JS 值无法区分
    result = result.replace(
      /\)\s*:\s*(?:(?:string|number|boolean|void|any|null|undefined|never|unknown|object)(?:\[\])*(?:\s*\|\s*(?:string|number|boolean|void|any|null|undefined|never|unknown|object)(?:\[\])*)*|[A-Za-z_$][\w$.]*(?:<[^>]+>|\[\])+)\s*(?=\{|=>)/g,
      ') '
    );

    // 2d-extra. 对象字面量返回类型: ): { prop: Type; ... } { / ): { prop: Type; ... } =>
    //     例如: function makeCanvas(w, h): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    result = result.replace(
      /\)\s*:\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}\s*(?=\{|=>)/g,
      ') '
    );

    // 2e-pre. 剥离回调类型参数: param: (args) => RetType → param
    //     回调类型中的括号会干扰 2e 的 [^()]* 参数匹配，必须在此前处理
    //     支持单层嵌套括号，例如: cb: (inner: (x: number) => void) => void
    //     收窄：返回类型仅认关键字（含联合/数组后缀）或泛型/数组形式，并要求以 , ) ; 或行尾结束——
    //     避免把 { cb: (a) => a * 2 } 这类合法的箭头函数属性值误删成 { cb * 2 }
    result = result.replace(
      /(\w+)\s*:\s*\(([^()]|\([^()]*\))*\)\s*=>\s*(?:(?:string|number|boolean|void|any|null|undefined|never|unknown|object)(?:\[\])*(?:\s*\|\s*(?:string|number|boolean|void|any|null|undefined|never|unknown|object)(?:\[\])*)*|[A-Za-z_$][\w$.]*(?:<[^>]+>|\[\])+)\s*(?=[,);]|$)/gm,
      '$1'
    );

    // 2e. 函数参数: (param: Type, ...) → (param, ...)
    //     支持: 关键字, 泛型 Type<T>, 数组 Type[], 联合, 内联对象类型, 带默认值的参数
    //     限定在 function / 方法 / 箭头函数参数列表内，避免误伤对象字面量
    //     收窄：裸标识符/成员表达式（含 THREE.X）不再视为类型——push({ x: y })、
    //     new THREE.PointsMaterial({ blending: THREE.AdditiveBlending }) 这类合法调用不会被误改
    result = result.replace(
      /(\bfunction(?:\s+\w+)?\s*\(|\b\w+\s*\(|=\s*\()([^()]*)(\)[^()]*(?:\{|=>))/g,
      function(match, prefix, params, suffix) {
        var cleaned = params.replace(
          /\b(\w+)\s*:\s*(?:string|number|boolean|void|any|null|undefined|never|unknown|object|[A-Za-z_$][\w$.]*(?:<[^>]+>|\[\])|\{[^{}]*\}|'[^'\n]*'|"[^"\n]*")(?:\[\])*(?:\s*\|\s*(?:null|undefined|string|number|boolean|void|any|never|unknown|object|[A-Za-z_$][\w$.]*(?:<[^>]+>|\[\])|\{[^{}]*\}|'[^'\n]*'|"[^"\n]*"))*\s*(?=[,)=]|$)/g,
          '$1'
        );
        return prefix + cleaned + suffix;
      }
    );

    // 2f. 类属性类型: (缩进的) prop: Type; / prop: Type = / prop!: Type; → prop; / prop =
    //     支持: 关键字（含联合）、泛型 Type<T>、数组 Type[]
    //     收窄：裸标识符/成员表达式不再视为类型——initialY: cloud.position.y、
    //     blending: THREE.AdditiveBlending 这类对象字面量行尾属性是合法 JS，绝不能剥成属性简写
    //     注意：内联对象类型已拆到 2f-obj 单独处理，不再混入本规则
    result = result.replace(
      /^(\s+)(\w+)[!?]?\s*:\s*(?:(?:string|number|boolean|void|any|null|undefined|never|unknown|object)(?:\[\])*(?:\s*\|\s*(?:string|number|boolean|void|any|null|undefined|never|unknown|object)(?:\[\])*)*|[A-Za-z_$][\w$.]*(?:<[^>]+>|\[\])+)\s*(?=[;=]|$)/gm,
      '$1$2'
    );

    // 2f-obj. 类属性内联对象类型: prop: { a: number; b: string }; → prop;
    //     收窄：仅限单行且必须以分号结尾——对象字面量属性值（如 parameters: { roughnessMap: ... }）
    //     是合法 JS，常跨多行或以逗号/右括号结束；[^{}] 可跨行匹配 + 多行 $ 断言会把
    //     合法对象值误剥成属性简写（狐狸思考代码块 parameters is not defined 的根因）。
    //     分号结尾在对象字面量中非法，可确定性区分 TS 类属性类型。
    result = result.replace(
      /^(\s+)(\w+)[!?]?\s*:\s*\{[^{}\n]*\}\s*(?=;)/gm,
      '$1$2'
    );

    // 2g. 泛型声明: function foo<T>( → function foo(  /  class Foo<T> → class Foo
    result = result.replace(/\b(function\s+\w+)\s*<[^>]+>(?=\()/g, '$1 ');
    result = result.replace(/\b(class\s+\w+)\s*<[^>]+>/g, '$1 ');

    // 3. as const / as Type / as Namespace.Type（支持数组和泛型）
    result = result.replace(/\b(?:export|import)\s*(?:\{[^{}]*\}|\*\s+as\s+[\w$]+)|\s+as\s+(?:const|[A-Z]\w*|[A-Za-z_$]\w*(?:\.[A-Za-z_$]\w*)+)\b(?:<[^>]*>)?(?:\[\])*/g,
      match => /^\s/.test(match) ? '' : match);

    // 4. satisfies Type / satisfies Namespace.Type（支持数组和泛型）
    result = result.replace(/\s+satisfies\s+(?:[A-Z]\w*|[A-Za-z_$]\w*(?:\.[A-Za-z_$]\w*)+)(?:<[^>]*>)?(?:\[\])*\b/g, '');

    // 5. 非空断言 expr! → expr（! 前缀是 \w/]/) 的必然是后缀断言，排除 !== 避免误伤）
    result = result.replace(/(\w|\]|\))\!(?!\s*=)/g, '$1');

    // 6. 泛型函数调用 func<T>(args) → func(args)
    result = result.replace(/(\w)<[A-Z]\w*>(?=\()/g, '$1');

    // 检测是否有实际变化
    var inlineChanged = code !== result;
    if (inlineChanged) {
      return { text: protectedCode.restore(result), count: 1, method: 'regex' };
    }
    return { text: source, count: 0 };
  }

  /**
   * 自动检测代码中的清洗选项（替代手动复选框）
   *
   * 根据代码内容自动判断哪些部分需要剥离：
   *   - stripImport:   检测到 import 语句
   *   - stripRenderer: 检测到 new THREE.WebGLRenderer
   *   - stripControls: 检测到 new OrbitControls
   *   - stripDOMBox:   检测到 document.getElementById/querySelector（容器查找）
   *     注意：不再因 document.createElement 触发——Canvas 纹理生成（createElement('canvas')）
   *     是合法的建模代码，误删会导致保存后的代码块运行时报 canvas is not defined
   *   - stripLog:      始终 false（console 调试信息保留，运行器有桩化兜底）
   */
  function autoDetectCleanOptions(code) {
    if (!code || typeof code !== 'string') {
      return { stripImport: true, stripRenderer: false, stripControls: false, stripDOMBox: false, stripLog: false };
    }
    return {
      stripImport:   /^\s*import\s/m.test(code),
      stripRenderer: /new\s+THREE\.WebGLRenderer\b/.test(code),
      stripControls: /new\s+OrbitControls\b/.test(code),
      stripDOMBox:   /document\.(getElementById|querySelector)\b/.test(code),
      stripLog:      false
    };
  }

  function detectSensitive(text) {
    var warnings = [];
    SENSITIVE_PATTERNS.forEach(function (item) {
      var matches = text.match(item.pattern);
      if (matches) {
        warnings.push({ name: item.name, count: matches.length, risk: item.risk });
      }
    });
    return warnings;
  }

  function detectUnsupported(text) {
    var warnings = [];
    UNSUPPORTED_SYNTAX.forEach(function (item) {
      var matches = text.match(item.pattern);
      if (matches) {
        warnings.push({ name: item.name, count: matches.length, severity: item.severity });
      }
    });
    return warnings;
  }

  /**
   * 只绑定宿主已有的模块，绝不根据来源路径下载脚本。
   * code 保留原 import，供旧调用方读取。stripped 是可直接交给运行器的源码。
   */
  function autoDeclareImports(code) {
    const stubs = [];
    if (!/\bimport\b/.test(code)) return { code, stubs, stripped: code, count: 0 };
    const pattern = /\bimport\b\s*(?:(type\s+)?(?:([A-Za-z_$][\w$]*)\s*(?:,\s*)?)?(?:\*\s*as\s+([A-Za-z_$][\w$]*)|\{([^{}]*)\})?\s*from\s*)?(\uE000s\d+\uE001)[ \t]*;?/g;
    const result = rewriteDeclarations(code, pattern, ([, typeOnly, primary, ns, list, source], restore) => {
      if (typeOnly) return '';
      const path = restore(source).slice(1, -1);
      const utils = /(?:^|\/)BufferGeometryUtils(?:\.js)?(?:[?#]|$)/i.test(path);
      const base = utils ? 'THREE.BufferGeometryUtils' : 'THREE';
      function bind(local, original) {
        if (!local || local === 'THREE') return;
        let expr = base;
        if (original && original !== 'default' && !(utils && original === 'BufferGeometryUtils')) {
          if (utils && original === 'mergeBufferGeometries') original = 'mergeGeometries';
          if (utils && original === 'mergeBufferAttributes') original = 'mergeAttributes';
          expr += '.' + original;
        }
        // OrbitControls、GUI 等名字可能由运行器直接注入。
        stubs.push('var ' + local + ' = typeof ' + local + " !== 'undefined' ? " + local + ' : ' + expr + ';');
      }
      bind(primary);
      bind(ns);
      if (list) for (const [original, local] of namedBindings(list)) bind(local, original);
      return '';
    });
    const prefix = stubs.length ? stubs.join('\n') + '\n' : '';
    return { code: prefix + code, stubs, stripped: prefix + result.text, count: result.count };
  }

  function stripImports(code) {
    return autoDeclareImports(code).stripped;
  }

  global.ThreeJSCodeNormalizer = {
    normalize: normalize,
    normalizeSafe: normalizeSafe,
    fixFullwidthSafe: fixFullwidthSafe,
    decodeHTMLEntities: decodeHTMLEntities,
    bridgeLegacyAPI: bridgeLegacyAPI,
    stripExports: stripExports,
    stripImports: stripImports,
    stripTypeScript: stripTypeScript,
    autoDetectCleanOptions: autoDetectCleanOptions,
    autoDeclareImports: autoDeclareImports,
    LEGACY_API_REPLACEMENTS: LEGACY_API_REPLACEMENTS,
    SENSITIVE_PATTERNS: SENSITIVE_PATTERNS,
    UNSUPPORTED_SYNTAX: UNSUPPORTED_SYNTAX
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.ThreeJSCodeNormalizer;
  }
})(typeof window !== 'undefined' ? window : this);
