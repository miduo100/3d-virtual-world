# 创世 @VERSION@ 老站升级

适用于 2026-12-21 完整发行版及其后续补丁。新站请使用完整安装包。更早版本、改过数据库结构或深度定制过程序的站点需先在副本验证。

1. 停止服务，完整备份站点文件、.env、用户上传目录及 PostgreSQL 数据库，并确认可以恢复。保留旧程序和数据库的同一时间点副本。
2. 将 genesis-update 压缩包解压到原项目根目录，合并同名目录并替换同名程序文件，切勿删除原目录。自定义过的页面需先合并。包内没有 .env、用户上传、完整初始化模板或 node_modules。原发行版已含所需依赖，缺少依赖时执行 `npm ci --omit=dev`。
3. 在根目录核对 .env 中的 DB_HOST、DB_PORT、DB_NAME、DB_USER、DB_PASSWORD。请使用拥有原表且能在 public 中建表的站点账号，克隆数据库后也要核对权限。运行 `node scripts/release-upgrade.js 实际库名`，将最后的参数换成 DB_NAME。脚本在事务中更新结构，失败请保持停服、检查报错，切勿运行全量建库 SQL 或重新走安装向导。
4. 启动原来的 Node 项目，检查日志、管理员登录、旧账号、场景、宠物和 NPC。旧 NPC 中没有发布状态的普通记录会转为草稿，请在后台复核再发布。传送门仅补充多语言字段，默认不回填文案。三维代码库部分第三方示例需要自备获授权的素材。
5. 如需回退，停止服务，同时恢复升级前的站点备份与数据库备份，再启动原版本。

## 联邦传送与 MCP 管理中心

请让家园和发奖站分别升级并重启所有 Node 实例，保留原世界身份和原有加密密钥。清理页面缓存，重新从家园登录。`/api/federation/info` 中 `world.travelVersion` 为 2 说明支持新版传送。新版家园奖励还要看 `world.homeRewards.version` 为 1，且 `immediate`、`localCopy`、`retry` 都为 `true`。以前的版本没有此字段时，不能据此判定是否支持。若刚升级的站点缺少字段，请检查是否更新了所有实例、启动迁移和补发服务是否成功。

用测试账号从家园 A 到发奖站 F 打怪领取测试券。玩家留在 F 时另开窗口登录 A，核对新券只增加一张，F 保留同一张券。验收细节和旧版限制见[联邦家园奖励协议](docs/联邦家园奖励协议.md)。

落地时按本站握手记录选址。双方均支持新版传送时，HTTP 与 HTTPS 可双向访问并同步家园背包。涉及 HTTP 时使用一次性传送码和最长 30 分钟的临时会话，多次跳转不延长时限。

对方仍使用 2026-12-21 旧版时，玩家确认后可携带账号和角色模型。家园已配置 HTTPS 地址时，直接登录后传送并同意授权，旧站可在 30 分钟内查看脱敏清单。未修复的原版只存当地。在同一标签页从该站直接传回家园原入口，可补收当地已有的外站券。旧站网址会包含邮箱和临时凭证，HTTP 可能被截获，建议双方尽早启用 HTTPS 并更新程序。HTTPS 反向代理需向 Node 正确传递原始协议。

让 AI 客户端重新连接，检查 MCP 管理中心的批量翻译与宠物审核。站点原有数据和译文保留，缺少的译文由管理员确认后再保存。升级不会发布本地预览中的译文。

## English

For the 2026-12-21 release, stop the service and back up files, .env and PostgreSQL. Merge the update ZIP into the site without deleting existing directories. Confirm the database settings in .env, then run `node scripts/release-upgrade.js DB_NAME` with the actual database name. Restart only after success. Check existing content and review unpublished NPCs. To roll back, restore both backups together.

Update both ends. Check `world.homeRewards` in `/api/federation/info` separately from `travelVersion`. Older versions may omit this field. Claim a test voucher and check the original home inventory before returning. The [home reward protocol](docs/联邦家园奖励协议.md) explains local retention and the limits of older worlds.
