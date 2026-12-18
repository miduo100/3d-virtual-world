# 创世 Genesis · MCP 使用提示词

> 先把 MCP 地址配进你的 AI 客户端（本地 `http://localhost:3002/mcp/build` 免 token；配置方法见 [MCP 能做什么](./MCP能做什么.md) 第二节），确认工具列表里能看到约 48 个工具，再把下面的话复制给 AI。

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

## 写给 AI 的注意事项（会自动出现在 initialize.instructions 里，这里给人看）

- **写操作走草稿**：`draft_begin` → 摆/改/删/门/NPC/玩法只进草稿 → `draft_preview` → `draft_publish` 原子生效（在线玩家 1~2 秒内看到）→ 想撤 `draft_rollback`。天空（`sky_set`）、地形这类全局切换是直接生效的。
- **贴地、边界、出生点保护在服务端**，AI 不用自己算碰撞。
- **审批权不在 AI**：玩法类高风险动作会挂起，等管理员在后台批准（`approval_list` 可查）。
- **现在还不能做**：几何体/零件直接搭建、上传 GLB、上传游戏 zip、设音效、精细编辑地形、创建怪物、看模型缩略图（看画面靠 `view_screenshot` / `view_capture` 实时截图）。
- **红线**：后台管理、用户数据、联邦配置、服务器文件、密钥、玩家瞬移都不开放。
