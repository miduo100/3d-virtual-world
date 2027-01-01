# 创世 Genesis · MCP 使用提示词

> 先把 MCP 地址配进你的 AI 客户端（本地 `http://localhost:3010/mcp/build` 免 token；配置方法见 [MCP 能做什么](./MCP能做什么.md) 第二节），确认工具列表里能看到 69 个工具，再把下面的话复制给 AI。

---

## 1. 第一次连上：先看不动

```text
你现在连上了「创世 Genesis」的世界搭建 MCP（/mcp/build）。
先别改任何东西：调 world_info 看世界概况，再用 object_list 列出前 20 个对象，
用 3 句话告诉我这个世界现在是什么样、有哪些明显的空缺。
```

## 2. 摆一套现成的场景套件

```text
帮我给世界摆一套「佛寺」（套件 ID：temple_basic）。
1) 先 world_info / object_list / view_context 看一下世界概况、空地和我的位置；
2) draft_begin 开草稿拿 draftId；
3) bundle_place 把 temple_basic 摆到（x=?, z=?）附近：传 draftId，并且 publish 设为 false（不要直接发布）；
4) draft_preview 把这次新增了什么列给我看，等我回复「可以」再 draft_publish；位置不对就 draft_rollback。
```

现成 5 套：`temple_basic`（佛寺）、`haunted_yard`（万圣节墓地）、`village`（乡村庄园）、`camp`（篝火营地）、`garden`（花园石径）。先用 `bundle_list` 看当前世界有哪些。

## 3. 改一处已有对象

```text
世界坐标（x=?, z=?）附近有个模型挡住了路，帮我找出来（object_list 按区域筛一下），
告诉我它是什么、多大，然后开草稿把它往旁边挪 2 米、转 90 度，改完给我看预览，不要发布。
```

可用：`object_get` / `object_move` / `object_rotate` / `object_scale` / `object_update`（碰撞/可见/影子/锁定）/ `object_describe` / `object_delete`。

## 4. 场景元素

```text
帮我做三件事：
1) 用 sky_list 看有哪些可选天空，挑一个傍晚氛围的用 sky_set 切过去（sky_set 直接生效，不走草稿）；
2) 在（x=?, z=?）放一个单向传送门，把玩家传到（x=?, z=?）（portal_create，走草稿）；
3) 在这附近生成一个 NPC 当向导（npc_spawn，走草稿）。
2、3 先 draft_begin，做完 draft_preview 给我确认，不要直接发布。
```

## 5. 验收

```text
用 world_verify 核对一下当前世界状态和你刚才发布的是否一致；不一致就列出来。
```

---

## 使用边界与新增功能

场景模型、调查点、编组、NPC 和传送门进入草稿。模型组合默认只入草稿，试排用 `dryRun:true`。后台「MCP 搭建」支持定位和 3D 审阅。

建筑和区域默认预检。确认提交后，人工管理区的建筑要在「建筑委托」批准。玩法、资产导入、天空、地形及建筑与区域操作不随草稿撤回。具体接口和权限见 [MCP 搭建工作台](./MCP搭建工作台.md)。

- **红线**：后台管理、用户数据、联邦配置、服务器文件、密钥、玩家瞬移都不开放。
