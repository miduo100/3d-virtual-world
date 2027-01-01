# 数据库迁移

## 安装和升级

- **新站**使用空库，启动 `node src/server.js` 并通过 `/install` 安装。向导使用 `database/00_init_all.sql`。
- 如需手工初始化空库，只执行一次 `database/00_init_all.sql` 或源码根目录的 `db_export.sql`。二者是同一份模板。随后在没有 `.env` 的新站打开 `/install`，确认库名并点「复用并完成」，设置管理员、世界身份和站点密钥。需要第三方 API 时，在后台填写自己的密钥。
- **已有站点**先备份数据库、`.env` 和站点文件，在副本上验证对应版本的增量升级包。请勿导入全量模板，也不要复用安装向导。

## 启动时如何执行迁移

`src/database/db.js` 中的 `initializeDatabase()` 会读取 `database/init.sql`，然后按代码中的列表执行迁移。`init.sql` 用于启动时补齐基础结构，不是独立新装入口。列表之外的脚本可能按功能触发，或只供单独维护使用。不要按文件名排序批量执行本目录的 SQL。

启动过程会记录初始化错误和跳过的迁移。即使服务已监听端口，也应检查日志和实际功能，核对数据库账号的建表权限及表所有权。

## 维护迁移

- 使用 `CREATE TABLE IF NOT EXISTS`、`ALTER TABLE ... ADD COLUMN IF NOT EXISTS` 等可重复执行的写法。数据回填要明确范围，保留站点已有设置。
- 明确前置表和执行顺序，分别在新装空库与旧版副本验证结构和数据，重复执行后检查结果。
- `cleanup_duplicate_hunyuan.sql`、`migrate_old_config_to_ai_providers.sql`、`update_hunyuan_provider.sql`、`update_qwen_models.sql` 属于专项修复脚本，请先检查适用范围及执行条件。

## 更新安装模板

在完整源码目录中维护 `database/00_init_all.sql` 的手写部分和 `database/migrations/` 中的脚本。新增迁移要核对依赖、升级范围及 `scripts/sync_install_sql.py` 中的执行顺序。不要手改自动生成段或根目录的 `db_export.sql`。

```bash
python scripts/sync_install_sql.py --write
python scripts/sync_install_sql.py --check
```

生成和检查只处理文件，不连接数据库。提交前请核对两个 SQL 文件一致，并在独立的空库和旧站副本上验证。
