# 创世 Genesis — 可自部署的 3D 虚拟世界平台

> 🌐 [English](./README.md) | 简体中文

[![License](https://img.shields.io/badge/License-Subscription-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.12%2B-green.svg)](https://nodejs.org)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-≥17-blue.svg)](https://www.postgresql.org)
[![Three.js](https://img.shields.io/badge/Three.js-0.185-black.svg)](https://threejs.org)
[![MCP](https://img.shields.io/badge/MCP-%2Fmcp%20%2B%20%2Fmcp%2Fbuild-7F77DD.svg)](./docs/MCP能做什么.md)
[![在线演示](https://img.shields.io/badge/在线演示-miduo100.com-orange.svg)](https://miduo100.com/)

![演示视频](./Screenshot/shipin.gif)

> **AI 让每个人都能造世界。创世负责让造出来的世界活下来、有人来。**  
>
> 部署在自己服务器上的 3D 虚拟世界：浏览器打开就能逛（电脑 / 手机 / 平板 / XR）。  
> AI 生成的 3D 场景或互动作品，一个 zip 上传就上线 —— 自动获得账号、角色、云存档、排行榜、奖励与传送。  
> 内置 MCP 端点，AI Agent 也能直接走进世界。  
> **VWFP v2.1 协议** | Copyright © 2026 济宁米多信息科技有限公司

---

## 目录

- [项目简介](#项目简介)
- [核心技术特点](#核心技术特点)
- [我为什么要做这个？](#我为什么要做这个)
- [核心特性](#核心特性)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [项目结构](#项目结构)
- [部署方式](#部署方式)
- [联邦系统](#联邦系统)
- [管理后台](#管理后台)
- [许可证与订阅](#许可证与订阅)
- [常见问题](#常见问题)
- [相关文档](#相关文档)
- [现状与路线](#现状与路线)

---

## 项目简介

**一个跑在浏览器里的 3D 虚拟世界——部署在你自己的机器上，数据完全归你。**

你把它装在自己的电脑或服务器上，打开浏览器就能进入一个完整的 3D 世界：可以拖拽搭建场景、自定义角色、邀请朋友进来一起逛。不同人部署的世界之间还能互相传送，身份和资产跨世界跟随。
它不是托管在某个平台上的云服务，而是**你自己的独立节点**。不用注册任何平台账号，没有平台抽成；内容与数据由节点管理员自主管理；代码未加密，想怎么改就怎么改。

### 一张图看懂创世是什么

![创世架构一览：主世界大厅 + 托管的 AI 作品 + 统一底座 + 联邦互通](./Screenshot/overview_zh.svg)

- **主世界 · 3D 大厅** —— 玩家进来逛、聊天、碰面的 3D 世界（`/world`）。
- **托管的 AI 作品** —— 用 AI 生成的 3D 场景或互动作品，一个 zip 传进后台就挂进世界（`/play/<slug>`），一个实例可以挂很多个；主世界和各个作品之间用传送门互跳。
- **统一底座** —— 作品不用自己写后端：账号登录、角色身份、云存档、排行榜、在线人数、传送，由外壳页面 + `genesis-sdk.js`（`window.Genesis.*`）代办。
- **联邦互通** —— 和另一个创世实例握手后，作品里能带着角色与背包传到对方的世界。

### AI 生成的作品？一个 zip 就上线

1. 用 AI 生成一个 3D 场景或互动作品（一个静态 `index.html` 的 zip）
2. 后台上传 → 自动挂到 `/play/<slug>`
3. 账号 / 角色 / 云存档 / 排行榜 / 在线人数 / 奖励 / 传送 全部由外壳代办
4. 作品里只需调 `window.Genesis.*`，不用写后端

## 核心技术特点

- **独立世界** —— 数据 100% 归自己，不论是电脑还是服务器，都可以部署本世界。这个世界就是你的私有资产，放到服务器或者 IPv6 的电脑上即可对外公开，通过域名或者 IP 让其他用户访问。
- **资产私有化** —— 虚拟资产只存在您的电脑或者服务器上。
- **跨世界获取** —— 在其他世界获得的物品归属于当前用户注册的服务器（家园）。支持[联邦家园奖励协议](./docs/联邦家园奖励协议.md)的世界在领取时立即回传，保留当地原券，断网后自动重试。部分旧站只能在当地保存，需授权后回程补收。
- **跨世界传送** —— 跨世界传送时用户当前配置的角色样式、骨骼、动画、声音、模型样式等，在目标世界依然生效，在其他人眼里也是你配置的样式。
- **极致性能** —— 模型上传自动两级压缩（gltfpack 几何压缩 + sharp 纹理重压缩），体积平均降低 70%+、显存节省最高 75%，配合智能优先级加载队列与分级进度反馈，低配机器也能流畅逛世界。
- **AI 作品托管** —— 用 AI 生成一个 3D 场景或互动作品（一个静态 `index.html` 的 zip），后台上传即挂进世界：自动获得账号、角色、云存档、排行榜、在线人数和传送能力，作品侧不用写后端。详见 [创世作品接入规范](./docs/创世作品接入规范.md)。
- **MCP 搭建** —— 给 AI Agent 一个 MCP 端点：读世界对象、摆模型、写描述、建组合套装，改动先进草稿再发布，可整体回滚。详见 [MCP 能做什么](./docs/MCP能做什么.md)。

为了这个想法能更广阔的被使用，现在我公布防御性技术公开文档：[PATENT_DISCLOSURE.md](./PATENT_DISCLOSURE.md)

## 我为什么要做这个？

你是否察觉到，当下的互联网正身处层层束缚之中。AI之后程序不难编写，人人都具备开发软件的能力，可是否感觉处处束手束脚? 想详细看就看我的文章吧：

👉 [AI 让人人变成开发者，中心化牢笼再也压不住创造力——Web 2.0走到头了](./AI%20让人人变成开发者，中心化牢笼再也压不住创造力——Web%202.0走到头了.md)

### 适合谁用

| 用户群体 | 使用场景 |
|---------|---------|
| **个人** | 零成本拥有自己的 3D 虚拟空间存放图片视频和回忆等各种虚拟资产，如果能实现数字永生，这里可能会是你的…… |
| **中小企业** | 把店变成可逛可玩的 3D 虚拟旗舰店 |
| **大型企业** | 多地分公司联邦互联，数据安全自主可控 |
| **教育机构** | 把课本变成可以走进去的 3D 世界 |
| **景区/博物馆** | 永不闭馆、无限容量、全球可达的数字孪生景区 |
| **政府/公共组织** | 智慧城市的 3D 交互界面，市民看得见摸得着的数字政务 |
| **会展行业** | 零场地费的 365 天永不落幕的全球 virtual expo |
| **联邦多世界互联** | 多个独立部署的世界实例之间互联，玩家可跨世界旅行 |
| **AI 场景 / 作品作者 / vibe coder** | 用 AI 生成 3D 场景或互动作品，一个 zip 挂进世界：自动有账号、存档、排行榜和传送，不用自己搭后端 |
| **AI Agent 用户** | 让 Claude / Cursor / WorkBuddy 通过 MCP 走进世界逛一逛，或者帮你摆模型、写描述、搭场景 |

### 截图预览

| 用户首页（3D 世界） | 管理后台仪表盘 |
|:---:|:---:|
| ![世界首页](./Screenshot/current_app.png.jpg) | ![管理后台](./Screenshot/dashboard.jpg) |
| **传送** | **传送按钮** |
| ![传送](./Screenshot/teleport.jpg) | ![传送按钮](./Screenshot/teleport_button.jpg) |
| **世界布置后台** | **世界信息** |
| ![世界布置后台](./Screenshot/world_layout.jpg) | ![世界信息](./Screenshot/world_info.jpg) |
| **手机版首页** | **手机版世界** |
| ![手机版首页](./Screenshot/mobile_home.jpg) | ![手机版世界](./Screenshot/mobile_world.jpg) |

---

## 核心特性

### 3D 场景与渲染
- **Three.js 驱动**：完整的 3D 场景渲染引擎，支持动态光照、阴影和天空盒
- **自由搭建建筑**：几何体建筑（立方体/球体/圆柱等）和 GLB/GLTF 模型上传
- **实时多人同步**：WebSocket 驱动的角色位置、动画和场景变更广播
- **移动端适配**：虚拟摇杆 + 触屏操作
- **自动模型压缩**：上传 GLB 自动执行两级压缩——gltfpack 几何压缩（meshopt）+ 纹理重压缩（法线/遮挡无损、颜色贴图量化降分辨率），大模型体积平均降低 70%~90%，显存占用最高减少 75%
- **智能加载调度**：优先级加载队列（几何体/媒体 → 小模型 → 大模型）、大模型并发控制、基于距离的分阶段加载与自动卸载，世界秒开不卡顿
- **加载进度可视化**：顶部进度条 + 场景内 3D 进度浮标（已下载/总字节数），配合模拟进度兜底，任何网络条件下都有清晰反馈

### 多世界联邦系统
- **世界互联**：多个服务器组成联邦网络，实现跨世界传送和访问
- **对等架构**：各世界平等互联，无需中央协调节点
- **安全握手**：基于 RSA-2048 公钥交换 + JWT 签名验证的世界间认证机制
- **VWFP v2.1 协议**：自研跨虚拟世界联邦协议

### 角色与动画
- **角色自定义**：支持 Mixamo、ReadyPlayerMe、VRoid 等多平台骨骼
- **动画系统**：动作库管理、骨骼重定向（Retargeting）、武器挂载点
- **实时换装**：切换角色模板和外观
- **跨世界角色迁移**：角色配置在联邦世界间安全传递

### 世界生态
- **NPC 系统**：自定义 NPC 创建、对话和行为配置
- **怪物系统**：战斗怪物创建与管理，掉落物品
- **传送门**：世界内部和跨世界传送
- **商城与背包**：完整的虚拟物品交易和库存管理
- **技能系统**：语音触发技能、效果、范围、冷却
- **画廊系统**：3D 画廊展示

### 编辑器套件
- **统一编辑器**：几何体 + 模型库，二合一
- **世界编辑器**：对象摆放/移动/旋转/缩放/出生点设置
- **角色编辑器**：外观定制（发型/面部/服装/装备）`待优化`
- **动画编辑器**：骨骼关键帧录制/时间轴播放 `待优化`
- **Three.js 代码块**：直接编写 Three.js 代码生成 3D 对象

### AI 作品接入（托管 3D 场景与互动作品）
- **一个 zip 挂进世界**：后台上传构建好的静态网页成品（一个 `index.html` 即可），自动解压到 `public/scenes/<slug>/` 并插入 SDK 脚本；可一键设为首页（`/` 直接进该作品），也可随时切回创世主世界
- **作品不用写后端**：外壳页 `play.html` 用 sandbox iframe 承载作品，`genesis-sdk.js` 通过 `window.Genesis.*` 提供身份与能力；登录态只留在外壳，不交给作品 iframe
- **白得的能力**：`Genesis.context`（用户 / 角色）、`Genesis.save` / `saves`（云存档）、`Genesis.leaderboard`（排行）、`Genesis.shared`（共享数据）、`Genesis.presence`（在线人数）、`Genesis.teleport`（站内跳其他作品或回主世界，走联邦传到已握手世界）
- **边界**：规范里的 C 档实时同场（`Genesis.sync`）仍属规划，尚未进入 SDK
- **接入规范**：[创世作品接入规范](./docs/创世作品接入规范.md)

### AI Agent 与 MCP
- **两个 MCP 端点**：`/mcp` 给访客的 AI（9 个工具：观察、说话、走动、跟随、看动态、离场）；`/mcp/build` 给世界创建者的 AI（48 个工具：读对象、摆模型、挪/转/缩、写描述、场景套件、天空 / 地形、传送门、NPC、玩法、文生 3D 模型、验证截图）
- **草稿与回滚**：写操作先入草稿，预览后原子发布，建错可一键回滚；改完在线玩家 1~2 秒内看到变化；玩法类高风险动作自动挂起等人工审批；每次调用都有审计记录
- **安全边界**：服务器模式默认关闭 `mcp_build_enabled`；不开放后台、用户数据、联邦配置、密钥与文件系统
- **配套客户端**：`agent-virtual-world`（npm 包，独立仓库），一行配置接入 Claude Desktop / Cursor / Cline
- **能力清单与红线**：[MCP 能做什么](./docs/MCP能做什么.md)

---

## 技术栈

| 层级 | 技术 |
|------|------|
| **前端 3D** | Three.js 0.185, WebGL2 |
| **前端 UI** | 原生 HTML + CSS + JavaScript（世界页、管理后台、各编辑器）|
| **前端加载** | 浏览器原生 ES Module + importmap（无需打包）|
| **后端** | Express.js 4.18 (Node.js) |
| **数据库** | PostgreSQL ≥ 17 |
| **实时通信** | WebSocket (ws 8.14) |
| **认证** | JWT (用户 + 管理员双密钥) + bcryptjs 密码哈希 |
| **跨世界安全** | RSA-2048 非对称加密 + JWT RS256 签名 |
| **文件处理** | multer（上传）+ adm-zip（ZIP解压）+ gltfpack（几何压缩）+ sharp（纹理重压缩）|
| **AI 协议** | MCP（Model Context Protocol，手写 Streamable HTTP 实现、不加 SDK 依赖）—— `/mcp` 访客端点 + `/mcp/build` 搭建端点 |

---

## 快速开始

### 环境要求

| 软件 | 最低版本 | 推荐版本 |
|------|---------|---------|
| Node.js | 22.12 | 24.x |
| PostgreSQL | 17 | 18.1 |
| 端口 | 3002（应用 + WebSocket 共用）| - |

**初次安装**请先建一个 UTF-8 空库，并限制安装页仅管理员可访问。

1. 将源码复制到独立运行目录。只在这个新目录中移走仓库自带的示例 `.env`，执行 `npm ci --omit=dev`。Linux x64 glibc 版完整安装包已含依赖，可跳过这一步。
2. 执行 `node src/server.js`，本机打开 `http://127.0.0.1:3002/install`。测试数据库连接，填写世界名称、网址和管理员账号密码，点「开始安装」。向导自动建表，无需手工导入。
3. 向导退出后，如未自动重启，再执行一次启动命令。妥善保管生成的 `.env`，不要提交到 Git。使用第三方 AI 或云服务前，在管理后台配置自己的 API 密钥。

**已有世界**请先备份站点和数据库，再按增量升级包内的说明升级。不要重新导入新装模板或运行安装向导。

| 文档 | 说明 |
|------|------|
| [程序部署说明](./程序部署说明.md) | 完整部署步骤（中文） |
| [数据库导入](./数据库导入.md) | 数据库创建与数据导入（中文） |
| [Deployment Guide](./Deployment_Guide.md) | Complete deployment guide (English) |
| [Database Import](./Database_Import.md) | Database setup guide (English) |

### 访问入口

| 入口 | 地址 | 说明 |
|------|------|------|
| 用户首页 | `http://localhost:3002/` | 默认是 3D 主世界；后台「AI 作品接入」把某个作品设为首页（`active_scene`）后，`/` 直接打开该作品外壳 |
| 3D 主世界 | `http://localhost:3002/world` | 主世界直达，不受首页设置影响 |
| 托管作品直达 | `http://localhost:3002/play/<slug>` | 任一个已启用的 AI 作品（slug 见后台「AI 作品接入」） |
| 管理后台 | `http://localhost:3002/admin.html` | 含「AI 作品接入」「MCP 搭建」 |
| 管理员登录页 | `http://localhost:3002/admin_login.html` | 使用安装时设置的账号和密码 |
| MCP 端点 | `http://localhost:3002/mcp` / `http://localhost:3002/mcp/build` | 前者给访客 AI 逛世界，后者给创建者 AI 搭世界；见 [MCP 能做什么](./docs/MCP能做什么.md) |
| Agent 发现页 | `http://localhost:3002/agents/` | 给 AI Agent 看的入口说明页 |

---

## 项目结构

```
├── src/                              # 后端源码
│   ├── server.js                     # 主入口
│   ├── server_simple.js              # 简化入口
│   ├── federationSystem.js           # 联邦系统核心
│   ├── centralWorldConnector.js      # 联邦连接器
│   ├── routes/                       # API 路由（认证 / 世界 / 联邦 / 场景 / MCP 等）
│   │   ├── auth.js                   # 用户认证
│   │   ├── world.js                  # 世界场景管理
│   │   ├── federation.js             # 联邦通信
│   │   ├── portal.js                 # 传送门
│   │   ├── users.js                  # 用户管理
│   │   ├── shop.js / inventory.js    # 商城/背包
│   │   ├── npc.js / monster.js       # NPC/怪物
│   │   ├── aiSceneGenerator.js       # 场景生成
│   │   ├── aiProviders.js            # 服务商管理
│   │   ├── geometryBuilding.js       # 几何体建筑
│   │   ├── characterTemplates/       # 角色模板（12 文件）
│   │   ├── scene.js / sceneAdmin.js   # AI 作品接入：玩家侧 /api/scene/* 网关 + 后台上传/切换
│   │   ├── mcp.js                     # MCP 访客端点 /mcp（AI 逛世界）
│   │   ├── mcpBuild/                  # MCP 搭建端点 /mcp/build（16 个工具文件，48 个工具）
│   │   └── ...                       # 更多模块
│   ├── services/                     # 业务逻辑层
│   ├── middleware/                   # 中间件（限流、权限等）
│   ├── builder/                      # MCP 搭建写层：草稿/发布/回滚、审计、组合套装（bundles/）
│   ├── websocket/                    # WebSocket 处理
│   ├── database/                     # 数据库连接与迁移
│   └── utils/                        # 工具函数
├── public/                           # 前端资源
│   ├── index.html                    # 3D 世界主页
│   ├── admin.html                    # 管理后台（原生 HTML + JS）
│   ├── character_editor.html         # 角色编辑器
│   ├── world_editor.html             # 世界编辑器
│   ├── unified_editor.html           # 统一编辑器
│   ├── animation_puppeteer.html      # 动画编辑器
│   ├── play.html                     # AI 作品外壳页（sandbox iframe + sceneToken 代办身份）
│   ├── sdk/genesis-sdk.js            # 作品侧 SDK：window.Genesis.*（context / save / leaderboard / shared / teleport）
│   ├── agents/                       # AI Agent 发现页（/agents/）
│   ├── ai_scene_generator.html       # 场景生成器
│   ├── ai_motion_factory.html        # 动作工厂
│   ├── js/                           # 前端 JS
│   │   ├── world.js                  # 3D 场景主逻辑
│   │   ├── player.js                 # 玩家控制
│   │   ├── ui.js                     # UI 交互
│   │   ├── websocket.js              # 实时通信
│   │   ├── portalManager.js          # 传送门管理
│   │   └── ...                       # 更多模块
│   ├── models/                       # 3D 模型文件（GLB/OBJ）
│   ├── uploads/                      # 用户上传文件
│   └── i18n/                         # 国际化资源
├── database/                         # SQL 迁移脚本
├── docs/                             # 设计文档：AI 作品接入规范、MCP 能力说明、开发规划
├── examples/mcp-server/              # agent-virtual-world npm 包源码（独立发布的 MCP stdio 客户端）
├── db_export.sql                     # 新装模板，与 database/00_init_all.sql 相同
├── Dockerfile                        # Docker 构建配置
├── docker-compose.yml                # Docker Compose 编排
├── package.json                      # 项目依赖
├── EULA.md                           # 最终用户许可协议
├── LICENSE                           # 许可证
└── PATENT_DISCLOSURE.md              # 专利技术公开文档
```

---

## 部署方式

支持 Windows 直装、Docker 部署、宝塔面板等多种方式。

| 文档 | 说明 |
|------|------|
| [程序部署说明](./程序部署说明.md) | 完整部署步骤（环境配置 / 启动 / Nginx / 联邦系统） |
| [数据库导入](./数据库导入.md) | 数据库创建与数据导入指南 |

> 英文版请参阅 [Deployment Guide](./Deployment_Guide.md) 和 [Database Import](./Database_Import.md)。

### Nginx 反向代理配置（生产环境推荐）

```nginx
server {
    listen 80;
    server_name your-domain.com;

    client_max_body_size 200m;  # 3D 模型上传最大 200MB

    # 静态文件缓存
    location ~* \.(jpg|jpeg|png|gif|ico|css|js|svg|woff2?|glb|gltf)$ {
        root /var/www/virtual-world/public;
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # 主应用（含浏览器根路径 WebSocket：CONFIG.WS_URL 无路径，连 ws://host/）
    location / {
        proxy_pass http://localhost:3002;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        # 必需：告诉 Node 原始请求协议。缺这两行时 https 站点会把 AI Agent 发现端点
        # 广播成 http://（AI 客户端被 Mixed Content 拦截），且所有访客在限流里算同一个 IP。
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 300s;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }

    # WebSocket
    location /ws {
        proxy_pass http://localhost:3002;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 7d;
    }
}
```

### 验证反向代理（AI Agent 发现端点）

发现文档 `/.well-known/virtual-world-agent.json` 广播的协议必须与站点实际协议一致
（https 站点 → `https://` + `wss://`）。三步：

1. 按上面的配置，在 `location /` 内补两行、`location /ws` 内补四行
2. 重载 Nginx：
   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```
3. 验证（期望看到 `https://`，不是 `http://`）：
   ```bash
   curl -s "https://你的域名/.well-known/virtual-world-agent.json?t=$(date +%s)" | grep -o '"apiBase": "[^"]*"'
   curl -s "https://你的域名/.well-known/virtual-world-agent.json?t=$(date +%s)" | grep -o '"websocket": "[^"]*"'
   ```

> 该文档有 60 秒缓存（`Cache-Control: public, max-age=60`），改完等 1 分钟或像上面那样加
> `?t=` 绕过缓存。

---

## 联邦系统

联邦系统允许多个独立部署的虚拟世界实例互联，玩家可跨世界传送。

### 架构

各世界之间平等互联，通过双向信任握手建立联邦关系：

```
┌──────────┐    双向信任     ┌──────────┐
│  世界A    │◄──────────────►│  世界B    │
│ (World1) │                │ (World2) │
└────┬─────┘                └────┬─────┘
     │        双向信任             │
     └────────────────────────────┘
```

### 配置

**联邦参与世界的 `.env`：**
```env
WORLD_NAME=我的世界
WORLD_URL=https://my-world.your-domain.com
CENTRAL_WORLD_URL=https://miduo100.com
AUTO_CONNECT_CENTRAL=true
```

> - `WORLD_URL` 必须是**公网可访问**地址；`localhost`/内网地址会被自动跳过（本地测试可用 `FEDERATION_ALLOW_PRIVATE=1` 强制放行）。
> - `CENTRAL_WORLD_URL` 不配置时默认 `https://miduo100.com`；设为 `AUTO_CONNECT_CENTRAL=false` 即退出联邦（不自动建立信任）。
> - 中心世界自身无需自连，启动时会自动识别"中心世界与本世界同址"并跳过。

### 验证联邦连接

```bash
# 检查联邦状态
curl https://your-domain.com/api/federation/info

# 预期返回
{
  "success": true,
  "worldName": "我的世界",
  "connectedWorlds": [...]
}
```

---

## 管理后台

管理后台是原生 HTML + JS 构建的，提供完整的运营管理功能。

### 功能模块

| 模块 | 功能 |
|------|------|
| 控制台 | 用户数/建筑数/传送门数/传送次数 统计看板 |
| 用户管理 | 查看所有用户，修改角色权限，删除用户 |
| 传送门管理 | 创建/编辑/统计传送门 |
| 系统配置 | 敏感配置加密存储 / 热更新 |
| 联邦信任 | 审批/拒绝联邦连接请求 |
| 模型守卫 | 远程模型复杂度阈值 / 文件大小限制 |
| 操作日志 | 管理员操作审计追踪 |
| AI 作品接入 | 上传作品 zip（≤300MB / 5000 文件，自动解压并插入 SDK）、启用/停用作品、把某个作品设为首页或切回创世主世界 |
| MCP 搭建 | 生成 / 查看 / 吊销 AI 搭建用 builder token、开关 `mcp_build_enabled`（服务器模式默认关闭）、选择资产源（本地模型库 / Polyfork） |

### 编辑器工具

| 编辑器 | 入口 | 功能 |
|--------|------|------|
| 统一编辑器 | `unified_editor.html` | 几何体 + 模型库 |
| 世界编辑器 | `world_editor.html` | 场景对象摆放/调整 |
| 角色编辑器 | `character_editor.html` | 角色外观定制 |
| 动画编辑器 | `animation_puppeteer.html` | 骨骼动画录制 |


---

## 许可证与订阅

### 免费使用（仅限本地个人使用）

在以下条件**全部满足**时可免费使用：
- 仅在本地机器上个人使用
- 不通过 IP 或域名向他人提供服务
- 不与其他世界建立联邦连接
- 不进行二次开发对外销售

### 订阅许可（联网/联邦/商业使用）

如果进行以下任一操作，**必须**获取订阅许可：
- 通过 IP 地址或域名向他人提供访问
- 与其他世界建立联邦连接
- 进行二次开发并对外销售

| 项目 | 费用 |
|------|------|
| 首次订阅（含2个月免费） | ¥60 / $9.18 |
| 月续费（每个世界） | ¥3/月 / $0.46 |
| 年续费 | ¥36/年 / $5.51 |
| 10年续费 | ¥360 / $55.08 |
| 100年续费 | ¥3,600 / $550.80 |

> 完整许可协议请参阅 [EULA.md](./EULA.md) 和 [LICENSE](./LICENSE)。

### 第三方素材

- **LDraw 零件库**（`public/models/builtin/ldraw/`）：零件几何由 [LDraw.org Parts Library](https://ldraw.org) 贡献者创作，遵循 [CC BY 4.0](https://ldraw.org/license.html) 许可。LEGO® 是 LEGO 集团的商标，本项目与 LEGO 集团无任何关联或认可关系。
- **Kenney 素材包**（需自行导入）：由 [Kenney](https://www.kenney.nl) 创作，遵循 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 许可。
- **Mixamo®**：本程序**不包含、不分发**任何 Mixamo® 素材文件。若用户自行使用 Adobe Mixamo® 生成的动画资产，须自行遵守 Adobe 的相关服务条款。

### 联系方式

- **公司**：济宁米多信息科技有限公司
- **统一社会信用代码**：913708003104166341
- **邮箱**：888@miduo100.com

- **官网**：https://miduo100.com

---

## 常见问题

### 启动报错：`EADDRINUSE: address already in use :::3002`

端口 3002 被占用，先释放端口再重启：

```bash
# Linux
kill $(lsof -t -i:3002)

# Windows
netstat -ano | findstr :3002
taskkill /PID <进程ID> /F
```

### 启动报错：`password authentication failed for user "postgres"`

数据库密码错误，检查 `.env` 中 `DB_PASSWORD` 是否与 PostgreSQL 实际密码一致。

### 启动报错：`column "xxx" does not exist`

先核对连接的数据库和启动日志。已有站点请备份后排查缺失的增量迁移与数据库权限，切勿重导全量模板。详见[数据库安装与升级](./数据库导入.md)。

### 前端报错：`Failed to fetch`

API 地址错误或服务未启动，检查：
1. 服务是否在运行（`pm2 status`）
2. `.env` 中 `WORLD_URL` 配置是否正确
3. 浏览器控制台 Network 标签查看请求详情

### 3D 模型加载失败

1. 检查模型文件是否在 `public/uploads/` 目录
2. 检查 Nginx 是否配置了 CORS 头
3. 联邦场景下检查目标世界的资源是否可跨域访问

### WebSocket 连接失败

检查 Nginx 是否配置了 WebSocket 代理（参考上方 Nginx 配置）。

---

## 相关文档

| 文档 | 说明 |
|------|------|
| [程序部署说明](./程序部署说明.md) | 中文部署指南 |
| [Deployment Guide](./Deployment_Guide.md) | 英文部署指南 |
| [数据库导入](./数据库导入.md) | 数据库导入步骤 |
| [Database Import](./Database_Import.md) | 英文数据库导入指南 |
| [创世作品接入规范](./docs/创世作品接入规范.md) | AI 作品接入契约：window.Genesis 接口、/api/scene 网关、上传与传送流程 |
| [MCP 能做什么](./docs/MCP能做什么.md) | 两个 MCP 端点、AI 能做什么 / 不能做什么 / 红线、怎么接（含各宿主配置） |
| [MCP 使用提示词](./docs/MCP使用提示词.md) | 连上 MCP 搭建后直接复制给 AI 的开工提示词（先看再改、开草稿、摆一套、发布前确认） |
| [AI Agent 接入规范](./AI-Agent接入系统-开发规范与进度.md) | AI Agent 接入设计规范 + P0-P7 进度 + 13 条红线 |
| [Agent Client Example](./examples/agent-client/) | 零依赖 Node.js 参考客户端（三步上手） |
| [EULA](./EULA.md) | 最终用户许可协议 |
| [LICENSE](./LICENSE) | 许可证 |
| [专利公开文档](./PATENT_DISCLOSURE.md) | 防御性技术公开 |
| [Patent Disclosure](./PATENT_DISCLOSURE_EN.md) | 英文专利公开文档 |

---

## 开发者信息

- **作者**：济宁米多信息科技有限公司
- **版本**：1.0.0
- **协议版本**：VWFP v2.1
- **仓库**：Git

### 技术支持

如需技术支持或有任何问题，请通过以下方式联系：

- 邮箱：888@miduo100.com


---

## 现状与路线

- 单人开发，持续更新中；已知缺口与后续计划见 Issues 与提交记录
- 订阅收入全部投入后续开发

---

## Star History

如果这个项目对你有帮助，请给个 Star ⭐

---

Copyright © 2026 济宁米多信息科技有限公司. All Rights Reserved.
VWFP is a protocol developed by 济宁米多信息科技有限公司.
