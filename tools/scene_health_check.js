/**
 * scene_health_check.js — AI 场景适配（P2.5 管理台）：无头体检
 *
 * 用法：node tools/scene_health_check.js <slug>
 * 输出：stdout 一行 JSON → { hardPass:boolean, checks:[{name,pass,detail}], metrics:{} }
 *
 * 硬门槛（不过 = hardPass false，但只报告不拦上架）：
 *   ① manifest 合法（genesis.scene.json 存在且为对象）
 *   ② 能到 ready（加载层消失，45s 上限只是体检报告口径，平台本身不设超时）
 *   ③ 截图非黑白屏（sharp 采样颜色 ≥3 种）
 *   ④ 控制台 0 error
 * 告知项（metrics，只报告不拦）：首屏时长
 *
 * 依赖：playwright + sharp（都在项目 node_modules 里）。
 * 注意：authMode='required' 的场景无法无头进入，运行时体检跳过（只验 manifest/结构）。
 */
const { chromium } = require('playwright');
const sharp = require('sharp');

(async () => {
  const slug = process.argv[2];
  if (!slug || !/^[a-z0-9][a-z0-9-]{0,30}$/.test(slug)) {
    console.log(JSON.stringify({ hardPass: false, checks: [{ name: 'args', pass: false, detail: '缺少合法 slug 参数' }], metrics: {} }));
    process.exit(0);
  }
  // 体检永远测本机服务（localhost:PORT），不读 WORLD_URL —— 后者是生产对外域名，
  // 生产上体检应测本机 3002（Nginx 反代后直连也通），否则会打到公网并误报"场景不存在"。
  const base = 'http://localhost:' + (process.env.PORT || 3002);
  const checks = [];
  const metrics = {};
  let hardPass = true;
  const fail = (name, detail) => { checks.push({ name, pass: false, detail: String(detail || '').slice(0, 500) }); hardPass = false; };
  const pass = (name, detail) => checks.push({ name, pass: true, detail: String(detail || '') });

  function emit() { console.log(JSON.stringify({ hardPass, checks, metrics })); process.exit(0); }

  // ① manifest
  let scene = null;
  try {
    const pub = await fetch(`${base}/api/scene/public/${encodeURIComponent(slug)}`).then((r) => r.json());
    scene = pub && pub.scene;
    if (!scene) { fail('manifest', '场景不存在或未启用'); emit(); return; }
    if (!scene.manifest || typeof scene.manifest !== 'object') { fail('manifest', '缺少 genesis.scene.json（manifest 为空）'); }
    else pass('manifest', 'manifest 合法（genesis=' + (scene.manifest.genesis || '?') + '）');
  } catch (e) {
    fail('manifest', '读取场景公开配置失败：' + e.message);
    emit();
    return;
  }

  if (!scene.enabled) { fail('manifest', '场景已停用'); emit(); return; }

  // ② 浏览器运行时
  let browser = null;
  const consoleErrors = [];
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => consoleErrors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

    if (scene.authMode === 'required') {
      checks.push({ name: 'runtime', pass: true, detail: 'authMode=required，跳过运行时实测（只验 manifest/结构）' });
      await browser.close();
      emit();
      return;
    }

    const t0 = Date.now();
    let ready = false;
    try {
      await page.goto(`${base}/play/${encodeURIComponent(slug)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const guest = await page.$('#btnGuest');
      if (guest) { try { await guest.click({ timeout: 5000 }); } catch (e) { /* ignore */ } }
      try {
        await page.waitForFunction(() => {
          const o = document.getElementById('overlay');
          return o && getComputedStyle(o).display === 'none';
        }, null, { timeout: 45000 });
        ready = true;
      } catch (e) { ready = false; }
      metrics.firstScreenMs = Date.now() - t0;
      if (ready) pass('ready', '场景进入（加载层消失，' + metrics.firstScreenMs + 'ms）');
      else fail('ready', '45s 内未进入（未到 ready）。平台不设加载超时，此处仅为体检报告口径');
    } catch (e) {
      fail('runtime', '打开场景失败：' + e.message);
    }

    // ③ 截图非黑白屏
    if (ready) {
      try {
        const buf = await page.screenshot();
        const { data } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
        const colors = new Set();
        const step = Math.max(1, Math.floor(data.length / (4 * 20000)));
        for (let i = 0; i < data.length; i += 4 * step) {
          colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
        }
        if (colors.size >= 3) pass('screenshot', '画面 ' + colors.size + ' 种采样色（非纯黑白屏）');
        else fail('screenshot', '画面采样 ' + colors.size + ' 种色，疑似白屏/黑屏');
      } catch (e) { fail('screenshot', '截图分析失败：' + e.message); }
    }
  } catch (e) {
    fail('runtime', '浏览器启动失败：' + e.message);
  }

  // ④ 控制台 0 error
  if (consoleErrors.length) fail('console', consoleErrors.length + ' 个 error：' + consoleErrors.slice(0, 3).join(' | '));
  else pass('console', '控制台 0 error');

  if (browser) { try { await browser.close(); } catch (e) { /* ignore */ } }
  emit();
})().catch((e) => {
  console.log(JSON.stringify({ hardPass: false, checks: [{ name: 'fatal', pass: false, detail: String(e && e.message).slice(0, 500) }], metrics: {} }));
  process.exit(0);
});
