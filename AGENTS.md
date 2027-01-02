# AGENTS.md — 给在本仓库工作的 AI 的必读约定

本文件由 Cursor / Claude Code / GitHub Copilot / Windsurf 等 AI 编程工具自动加载。
在本仓库生成、修改或审查任何「AI 作品 / 3D 场景」代码前，先读 `docs/创世作品接入规范.md`，尤其是 §3（SDK 契约）与 §3.9（奖励）。

## 奖励接入红线（完整条款见 docs/创世作品接入规范.md §3.9）

平台统一采用「地面奖励点」两段式发奖，任何作品都不得违反：

1. **位置**：管理员用大白话指定（如「喷泉右边那棵大树下」）；没指定就先问用户，不要自行假设。坐标由作品自查源码里对应物体确定，所有奖励点集中写成常量 `REWARD_POINTS = { '<ruleKey>': { x, y, z, radius } }`，方便一句话挪位置。
2. **交互（两段式，支持无鼠标 / 手机）**：推荐引 `/sdk/genesis-pickup.js` 调 `GenesisPickup.start({ THREE, scene, getPlayerPos, points: REWARD_POINTS })`（已含发光标记/距离判定/两段式按键领取/已领隐藏/游客提示）。走近 `<= radius` 显示提示，**第一次按 E / 点「领取」调 `Genesis.reward.request(ruleKey)` 申请，第二次按 E / 点「领取」调 `Genesis.reward.claim(ruleKey)` 确认入包**（PointerLock 锁鼠标或手机无鼠标时也能全程按键/点击完成）；启动时读 `Genesis.context.claimedRewardKeys` 隐藏已领宝箱。
3. **状态配合**：返回 `ALREADY_CLAIMED` → 对该玩家隐藏标记（别人仍可见）；游客走近提示「请登录后领取」并 try/catch 吞掉 403；不在加载时或 `setInterval` 里刷调用；`Genesis.standalone` 时不调用。
4. **两段式边界**：作品只传 `ruleKey`，不写奖池/券码/数量/用户 ID；**不得画「确认领取/入包」UI，不得自己写背包**——确认与入包一律由平台外壳页完成。
5. **每人一次**：由服务端按 `(app_id, user_id, rule_key)` 独立计数保证，A 领过 B 还能领。
6. **打包**：下载来的现成作品改完也要按规范重打 zip——index.html 在根目录、资源相对路径、非源码包、不含 node_modules/.git/src/package.json。

## 跨世界物品归属

在其他世界获得的物品归注册家园。新增或修改发奖入口时，先读[联邦家园奖励协议](./docs/联邦家园奖励协议.md)。从 A 连续传送到 F，F 领取后立即投递 A，保留当地原券和可重试的待发记录。中转站不入账。只允许保留一份时优先家园。验收时玩家必须仍在 F，另开窗口核对 A 已到账一次。旧站补收单独测试。

## 相关文件

- 权威规范：`docs/创世作品接入规范.md`（§3 SDK、§3.9 奖励、§4 网关契约、§5 安全隔离）
- 打包提示词（给从零生成作品的 AI）：`public/prompts/scene-pack.txt`（§6.6 奖励、§7 自检）
- 后台「复制给 AI 的提示词」：`public/js/adminScenesGames.js` 的 `buildRewardPrompt()`
- SDK：`public/sdk/genesis-sdk.js`

## 术语

项目定位是 AI 生成的 3D 场景与互动作品，对外文档/提示词/注释统一用「作品」「3D 场景」「互动作品」，不用「游戏」二字。保留不动的技术标识：`kind='game'` / `kind='scene'`、`/play/<slug>`、`scene_apps` 等 scene_* 表、`window.Genesis`、`sceneToken`、CSS/JS 标识符。
