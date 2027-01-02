# 创世 @VERSION@ 直接安装

本包适用于新站。已有站点请下载 genesis-update 同版本包，按《升级说明》操作。

1. 准备 Node.js 22.12+ 或 24、PostgreSQL 17 或更高版本（验收使用 18）。创建 UTF-8 空数据库，让专用数据库账号拥有建表权限。首次安装前限制端口只允许管理员访问。
2. 解压到站点根目录，确保运行账号有写权限。Linux x64 glibc 已含生产依赖，无需安装。其他平台请在目标环境用 `npm ci --omit=dev` 更换依赖。
3. 在宝塔添加 Node 项目，启动文件选 `src/server.js`，默认端口 3002，关闭自动安装依赖，设置进程自动重启。也可在根目录执行 `node src/server.js`。
4. 打开 `http://服务器地址:3002/install`，填写数据库、世界名称、地址和管理员账号。选择完整安装。向导会执行 `database/00_init_all.sql` 并生成 .env 和独立的世界身份。手工启动时请在向导退出后再执行一次启动命令。
5. 访问首页、`/admin_login.html`、`/api/custom-npc/active`，确认管理员可登录、启动日志没有数据库错误。备份 .env 和数据库，配置 HTTPS 和 WebSocket 反向代理后再开放访问。只代理 Node 服务，不要将项目根目录作为静态目录公开。

向导会自动建表，通常无需手工导入。单独分发的 `db_export.sql` 与包内 `database/00_init_all.sql` 内容一致。如需预先建表，请只选一份导入空库，再在安装向导中输入库名确认，选择「复用并完成」。已有站点请使用升级包。第三方 API 密钥由站长自行配置。

网址仅供本地使用时可以填 127.0.0.1，接入其他世界时需要可达的公网地址。可选的作品体检依赖 Playwright 和 Chromium，未内置。三维代码库只附带有明确授权说明的狐狸与城市示例模型，部分示例需自行提供素材。

## 跨世界奖励默认回到注册家园

玩家从 A 经多站到 F，F 发券后立即向 A 投递，并在 F 保留原券。家园离线时由 F 自动重试。启动后打开各站的 `/api/federation/info`，核对 `world.homeRewards.version` 为 1 且 `immediate`、`localCopy`、`retry` 均为 `true`。传送版本只说明能否传送。旧站没有声明时，需要按[联邦家园奖励协议](docs/联邦家园奖励协议.md)核验。

用测试账号在 F 领取一张测试券。保持玩家停留在 F，另开窗口直接登录 A，刷新「我的物品」确认只新增一张。不要用回程后的结果代替这一步。

## English

For a new installation, create an empty UTF-8 PostgreSQL 17+ database and restrict access to the installer. Start `node src/server.js` from the extracted directory and open `/install` on port 3002. Complete the wizard and restart Node if necessary. Back up .env and the database. Linux x64 glibc dependencies are included. On other platforms run `npm ci --omit=dev` before starting. Never serve the project root as static files.

The wizard initializes the database. The separate db_export.sql matches database/00_init_all.sql. If you already imported one of these into a new database, finish setup in the wizard using its reuse option. Existing worlds need the update package. Configure your own third-party API keys.

New worlds send visiting players’ rewards to their original home, keep the original voucher and retry interrupted deliveries. Check `world.homeRewards` on each world's `/api/federation/info`. Test by signing in at home in another window before the player travels back. See the [home reward protocol](docs/联邦家园奖励协议.md) for compatibility.
