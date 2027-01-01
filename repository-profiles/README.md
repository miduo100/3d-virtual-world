# 创世 · AI 搭建专题分发试点

日常发布入口仍是 Gitee 的 `miduoxinxijeji/miduo`。镜像更新 GitHub 的 `miduo100/3d-virtual-world` 后，主仓库的工作流读取 `master` 上已经提交的文件，只向 **私有的 `miduo100/ai-world-builder`** 的 `main` 分支发布。独立客户端和其他专题不在试点范围。

## 先做这两项检查

1. 在 [ai-world-builder 设置](https://github.com/miduo100/ai-world-builder/settings) 中检查可见性。若显示 Public，仓库所有者可在 General 页面底部的 Danger Zone 选择 Change visibility → Make private。若希望保留公开状态，应保持分发关闭。试点脚本遇到公开目标会停止。[GitHub 可见性说明](https://docs.github.com/zh/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)
2. 试点仓库首次发布前请留空，保留默认分支名 `main`。先审核主仓库已提交的配置、数据库初始化数据及素材授权，特别是曾经进入历史的 `.env`。如有真实凭据，请先轮换。专题过滤无法清除主仓库历史。[敏感数据处理](https://docs.github.com/zh/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)

## 本地验证与第一次上线

1. 使用 Git 和 Python 3.10 以上版本，从主项目根目录运行以下命令。第一条仅使用临时目录和本地 Git 仓库。第二条从当前 HEAD 取程序文件，搭配工作区的专题介绍和图片。两者都不向网络推送。

   ```text
   python -B repository-profiles/test_builder.py
   python -B repository-profiles/sync_builder.py --local-profile
   ```

2. 只提交本次确认的文件，即 `.github/workflows/ai-world-builder.yml`、本目录的分发程序、测试、说明、`ai-world-builder/` 下的两份自述、三张示例图、隐藏文件 `.gitignore`，以及 `examples/agent-client/loop-addressing.mjs` 的一行注释校正。先检查实际提交范围，避免把其他开发中的修改一起提交。提交后运行 `python -B repository-profiles/sync_builder.py` 验证完整提交的文件选择。按原流程推到 Gitee，等待镜像到达 GitHub。
3. 进入[主仓库 Actions](https://github.com/miduo100/3d-virtual-world/actions)，选择 **Genesis builder pilot**，在 master 上点 **Run workflow**。首次保持发布复选框关闭。核对文件数、生成的 Git 目录树 ID 和测试结果。若没有看到工作流，请先核对镜像日志、主分支文件与 Actions 设置。[手动运行说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
4. 预演通过、确认试点目标为私有且已审核后，由管理员配置跨仓库写入。可以创建有有效期的[细粒度令牌](https://github.com/settings/personal-access-tokens/new)，仓库选择 **Only select repositories**，只选 `miduo100/ai-world-builder`，仅给 Contents 读写及系统要求的元数据读取权限。把令牌直接保存在[主仓库 Actions Secrets](https://github.com/miduo100/3d-virtual-world/settings/secrets/actions)，名称 `BUILDER_REPO_TOKEN`。不要把令牌发给别人、写到源码或保存在普通变量中。只让可信管理员控制主仓库工作流与 Gitee 镜像来源。[令牌说明](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) · [Actions 密钥说明](https://docs.github.com/zh/actions/security-for-github-actions/security-guides/using-secrets-in-github-actions)
5. 再次手动运行，确认版本后勾选发布。检查新仓库的中英文自述、三张图、安装向导和访问权限。使用隔离测试机与全新的空数据库验收安装，确认后台和主世界能打开。依赖已上传模型或动画的资源需要另行导入。
6. 试点通过后，在[主仓库 Actions Variables](https://github.com/miduo100/3d-virtual-world/settings/variables/actions) 设置 `BUILDER_AUTO_SYNC=true`，今后主仓库 master 的推送会启动分发。删除此变量或改成 `false` 可停止后续自动触发。如正在发布，需要另在 Actions 中取消正在运行的任务。[变量说明](https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/store-information-in-variables)

## 日常维护

- 程序改动按照 3010 测试、再同步 3002 的流程开发。专题介绍在 `repository-profiles/ai-world-builder/` 维护。直接在目标仓库提交的独立修改会中止后续分发，先人工核对差异。不要强推解决冲突。
- 每次分发只选取指定源码、内置前端资源、安装向导所需 SQL、许可和专题资料，生成独立历史。排除实际环境配置、整库导出、用户上传目录、依赖目录和工作流。文件选择规则不能替代对允许发布的代码、配置内容与素材版权的审核。
- 如果目标不再是私有仓库、出现非预期分支或标签、存在独立提交、移除超过 20 个文件，流程会停止。确认变更后再决定如何处理。重复的目录树不会生成新提交。
- 不需要修改现有 Gitee 镜像目标。首次分发到公开仓库或扩展至其他仓库需要单独设计和审核。
