/**
 * smoke_scene_rewards_ui.js — 场景奖励 UI 冒烟（Playwright headless）
 * 验证：后台规则面板可打开且有发放说明；外壳页收到作品申请 → 领取条 → 点「领取」→ 入背包。
 * 用法：先起服务（端口 3010），再 node scripts/smoke_scene_rewards_ui.js
 */
'use strict';
require('dotenv').config();

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright');
const { query } = require('../src/database/db');
const { generateAdminToken } = require('../src/middleware/adminAuth');
const { issueSceneToken } = require('../src/middleware/sceneAuth');

const BASE = process.env.MCP_BUILD_BASE || 'http://localhost:3002';
const TS = Date.now();
const TAG = 'smk_rw_' + TS;
const SLUG = 'smk-rw-' + TS;
const APP_ID = 'scn_smk' + String(TS).slice(-5);
const USER_ID = crypto.randomUUID();
const SCENE_DIR = path.join(__dirname, '..', 'public', 'scenes', SLUG);
const SHOT_DIR = path.join(__dirname, '..', 'uploads', '_smoke_shots');

let PASS = 0, FAIL = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { PASS++; console.log(`  ✅ ${name}`); }
  else { FAIL++; fails.push({ name, detail }); console.log(`  ❌ ${name}${detail ? ' —— ' + detail : ''}`); }
}

async function main() {
  console.log(`\n=== 场景奖励 UI 冒烟 === BASE=${BASE} SLUG=${SLUG}\n`);

  // ---------- 准备：测试场景目录 + DB + 奖池/规则 ----------
  fs.mkdirSync(SCENE_DIR, { recursive: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(SCENE_DIR, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><script src="/sdk/genesis-sdk.js"></script></head>' +
    '<body style="background:#111;color:#eee;font-family:sans-serif">' +
    '<button id="trigger" style="position:fixed;top:40%;left:40%;padding:12px 20px;font-size:16px">触发奖励</button>' +
    '<div id="out" style="position:fixed;top:50%;left:40%"></div>' +
    '<script>document.getElementById("trigger").addEventListener("click", async function(){' +
    'try{await Genesis.ready;var r=await Genesis.reward.request("smoke-1");document.getElementById("out").textContent="requested:"+(r&&r.claimId?"ok":"no");}' +
    'catch(e){document.getElementById("out").textContent="err:"+e.message;}});</script></body></html>', 'utf8');

  await query(`INSERT INTO scene_apps (app_id, slug, name, auth_mode, enabled) VALUES ($1,$2,$3,'guestAllowed',TRUE)`, [APP_ID, SLUG, '冒烟测试作品']);
  await query(`INSERT INTO users (id, username, email, password_hash) VALUES ($1,$2,$3,'x')`, [USER_ID, TAG, TAG + '@test.local']);

  const adminToken = generateAdminToken({ id: 1, username: 'admin' });
  const h = (p, m, b) => fetch(BASE + p, {
    method: m || 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminToken },
    body: b ? JSON.stringify(b) : undefined,
  }).then((r) => r.json());
  const pool = await h('/api/inventory/pools', 'POST', { poolName: TAG + '_pool' });
  await h('/api/inventory/pools/' + pool.id + '/import', 'POST', { codes: [{ code: TAG + '-C1', rewardName: '冒烟测试券' }] });
  const ruleRes = await h('/api/admin/scenes/' + SLUG + '/rewards', 'POST', { ruleKey: 'smoke-1', title: '测试通关奖励', desc: '冒烟', poolId: pool.id, maxClaims: 1, ttlHours: 24, enabled: true });
  check('准备：规则创建成功', ruleRes.success === true, JSON.stringify(ruleRes));

  const browser = await chromium.launch({ headless: true });
  try {
    // ---------- A. 后台规则面板 ----------
    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctxA.addInitScript(([t]) => {
      try {
        localStorage.setItem('adminToken', t);
        localStorage.setItem('adminUser', JSON.stringify({ username: 'admin', full_name: '管理员' }));
      } catch (e) { /* ignore */ }
    }, [adminToken]);
    const pageA = await ctxA.newPage();
    await pageA.goto(BASE + '/admin.html', { waitUntil: 'domcontentloaded' });
    await pageA.waitForTimeout(1800);
    await pageA.evaluate(() => window.showPage && window.showPage('ai-scenes-games'));
    await pageA.waitForSelector('#ga-list table', { timeout: 10000 });
    const hasRewardCol = (await pageA.locator('#ga-list th', { hasText: '奖励' }).count()) > 0;
    const hasRewardBtn = (await pageA.locator(`button[data-act="rewards"][data-slug="${SLUG}"]`).count()) > 0;
    check('后台：列表出现「奖励」列与「🎁 奖励」按钮', hasRewardCol && hasRewardBtn, `col=${hasRewardCol} btn=${hasRewardBtn}`);

    await pageA.click(`button[data-act="rewards"][data-slug="${SLUG}"]`);
    await pageA.waitForSelector('#ga-reward-modal', { state: 'visible', timeout: 5000 });
    await pageA.waitForFunction(() => /smoke-1/.test((document.getElementById('ga-rw-list') || {}).textContent || ''), null, { timeout: 6000 });
    const modalText = await pageA.locator('#ga-reward-modal').innerText();
    check('后台：规则面板有发放方式说明（外壳页点领取才入包）', modalText.includes('外壳页点一次「领取」') && modalText.includes('玩家不点不会入包'));
    check('后台：规则列表显示 smoke-1 / 奖励名称 / 奖池', modalText.includes('smoke-1') && modalText.includes('测试通关奖励') && modalText.includes(TAG + '_pool'));
    await ctxA.grantPermissions(['clipboard-read', 'clipboard-write']);
    await pageA.click('#ga-rw-copy-prompt');
    await pageA.waitForTimeout(700);
    const clip = await pageA.evaluate(() => navigator.clipboard.readText());
    check('后台：复制给 AI 的提示词含 ruleKey + Genesis.reward.request + 安全约束',
      clip.includes("Genesis.reward.request('smoke-1')") && clip.includes('不要传奖池') && clip.includes('外壳页') && clip.includes('standalone'),
      clip.slice(0, 120));
    await pageA.screenshot({ path: path.join(SHOT_DIR, 'reward_admin_panel.png') });
    await ctxA.close();

    // ---------- B. 外壳页：作品触发 → 领取条 → 点领取 → 入背包 ----------
    const sceneToken = issueSceneToken({ userId: USER_ID, appId: APP_ID });
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctxB.addInitScript(([k, t]) => { try { localStorage.setItem(k, t); } catch (e) { /* ignore */ } }, ['gs_token_' + SLUG, sceneToken]);
    const pageB = await ctxB.newPage();
    await pageB.goto(BASE + '/play/' + SLUG, { waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('#hud', { state: 'visible', timeout: 12000 });
    const frame = pageB.frameLocator('#gameFrame');
    await frame.locator('#trigger').click();
    await pageB.waitForFunction(() => {
      const el = document.getElementById('rewardBar');
      return el && el.style.display !== 'none' && /测试通关奖励/.test(el.textContent);
    }, null, { timeout: 8000 });
    check('外壳页：作品触发后出现领取条「测试通关奖励 待领取」', true);
    await pageB.screenshot({ path: path.join(SHOT_DIR, 'reward_bar.png') });

    await pageB.click('#rewardBarClaim');
    await pageB.waitForFunction(() => /已领取/.test(document.body.innerText), null, { timeout: 8000 });
    check('外壳页：点「领取」后提示已放入背包', true);
    await pageB.waitForFunction(() => document.getElementById('rewardBar').style.display === 'none', null, { timeout: 5000 });

    const inv = await query(
      `SELECT COUNT(*)::int AS c FROM player_inventory pi JOIN reward_codes rc ON rc.id = pi.code_id
        WHERE pi.user_id = $1 AND rc.code = $2`, [USER_ID, TAG + '-C1']);
    check('数据库：券已写入 player_inventory（且只 1 张）', inv.rows[0].c === 1, 'c=' + inv.rows[0].c);

    // 刷新页面后 pending 已消费完 → 不再弹领取条
    await pageB.reload({ waitUntil: 'domcontentloaded' });
    await pageB.waitForSelector('#hud', { state: 'visible', timeout: 12000 });
    await pageB.waitForTimeout(1200);
    const barAfter = await pageB.evaluate(() => {
      const el = document.getElementById('rewardBar');
      return el ? el.style.display : 'none';
    });
    check('外壳页：刷新后领取条不再出现（pending 已消费）', barAfter === 'none', 'display=' + barAfter);
    await ctxB.close();
  } finally {
    await browser.close();
  }

  // ---------- 清理 ----------
  try { fs.rmSync(SCENE_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  await query('DELETE FROM reward_pools WHERE pool_name LIKE $1', [TAG + '%']);
  await query('DELETE FROM users WHERE id = $1', [USER_ID]);
  await query('DELETE FROM scene_apps WHERE slug = $1', [SLUG]);

  console.log(`\n=== UI 冒烟结果：${PASS}/${PASS + FAIL} PASS ===`);
  console.log('截图：uploads/_smoke_shots/reward_admin_panel.png、reward_bar.png');
  if (fails.length) for (const f of fails) console.log(`  ❌ ${f.name}${f.detail ? ' —— ' + f.detail : ''}`);
  process.exit(FAIL ? 1 : 0);
}

main().catch((e) => { console.error('UI 冒烟脚本异常:', e); process.exit(1); });
