// Exact public display labels only. Internal names, IDs, filters and user messages are never rewritten.
(function (i18n) {
  'use strict';
  const catalog = {
    scene: {
      '3D 第一人称僵尸射击':'3D First-Person Zombie Shooter', '2D 数字合并':'2D Number Merge',
      '六边形俄罗斯方块':'Hexagonal Blocks', '程序化城市 Generator City':'Generator City',
      '光影大厅 Sunlit Hall v3':'Sunlit Hall v3', '箱庭城市 HakoniwaCity v7':'HakoniwaCity v7',
      '丛林秘境 Jungle Trail v11':'Jungle Trail v11', 'Notbell 小岛':'Notbell Island',
      '海边小镇':'Seaside Town', '大观园':'Grand View Garden', '星之谷':'Valley of Stars'
    },
    pet: {}, rewardPool: {}, rewardDetail: {},
    action: {
      '🧍 待机':'🧍 Idle', '🚶 走路':'🚶 Walk', '🏃 奔跑':'🏃 Run', '🦘 跳跃':'🦘 Jump',
      '↪️ 左转':'↪️ Turn left', '↩️ 右转':'↩️ Turn right', '⚔️ 挥砍':'⚔️ Slash', '🗡️ 刺击':'🗡️ Stab',
      '待机':'Idle', '走路':'Walk', '奔跑':'Run', '跳跃':'Jump', '左转':'Turn left', '右转':'Turn right',
      '挥砍':'Slash', '刺击':'Stab', '受击':'Hit', '死亡':'Death', '拔剑':'Draw sword', '收剑':'Sheathe sword'
    },
    weapon: {'初始光剑':'Starter Lightsaber', '红色星火光剑':'Red Spark Lightsaber'},
    character: {
      '默认方块人':'Default Block Character', '内置默认方块人角色模板':'Default block character template',
      '几何体棍人':'Geometric Stick Figure', '测试跳跃不管用':'Jump Test (Not Working)',
      '拿剑武士':'Swordsman', '新生成美女无皮':'New Female Model (Unskinned)',
      'metool转GLB':'metool to GLB', '美女':'Female Avatar', '谁到发疯':'Going Wild',
      '来跳舞':'Let’s Dance', '线上转换的GLB':'Online GLB Conversion', 'zhu跳舞':'zhu Dancing'
    },
    reward: {
      '测试奖励京东口令':'Test Reward · JD Code', '淘宝优惠券':'Taobao Coupon',
      '测试奖励淘宝/天猫搜索口令(':'Test Reward · Taobao/Tmall Search Code (',
      '箱庭城市 · 樱花河畔礼物':'HakoniwaCity · Cherry Blossom River Gift',
      '丛林秘境 · 林间礼物':'Jungle Trail · Forest Gift', 'Notbell 小岛 · 鲸骨礼物':'Notbell Island · Whale Bone Gift',
      '海边小镇 · 树冠小街礼物':'Seaside Town · Treetop Lane Gift', '大观园 · 稻香村礼物':'Grand View Garden · Rice Fragrance Village Gift',
      '程序化城市 · 街角礼物':'Generator City · Street Corner Gift', '星之谷 · 桥畔礼物':'Valley of Stars · Bridge Gift',
      '光影大厅 · 池畔礼物':'Sunlit Hall · Poolside Gift', '开发验证：出生点正前方发光宝箱':'Test · Glowing chest directly ahead of the spawn point'
    },
    task: {
      '这里最近有新变化，走进来看看（引导任务，由 World AI 按优化规则发布）':'New things have appeared here. Visit the area to explore the changes. (World AI guide task)',
      '冷区激活引导：到「accept_p8 测试区」看看':'Explore the accept_p8 Test Area',
      '冷区激活引导：到「accept_p7 过密区」看看':'Explore the accept_p7 High-Density Area',
      '冷区激活引导：到「xiaowu」看看':'Explore xiaowu'
    },
    interaction: {'accept_p6_采集点':'accept_p6 Gathering Point', '淘宝网':'Taobao'},
    region: {
      'M1-4 灰度演示建筑':'M1–4 Pilot Building', 'UI 验收区':'UI Test Area', 'AI 建的住宅楼':'AI-built Apartments',
      '自主建设':'Autonomous Building', '花园':'Garden', '最终验收村':'Final Test Village', '城市建设':'City Construction',
      '冒烟castle1':'Smoke Test castle1', 'E2E 拼装实测区':'E2E Assembly Test', '批量铺路区':'Road Building Area',
      '乐高建造实测区':'Brick Building Test Area', '真实 LLM 建整村':'LLM-built Village', '冒烟path1':'Smoke Test path1',
      '验收别墅':'Test Villa', '城堡验证':'Castle Test', '验收用 · 中世纪小村（简化入口真实跑）':'Medieval Village · Simplified Entry Test',
      '体检楼':'Diagnostics Building', '真实 LLM 委托验证':'LLM Delegation Test', '冒烟forest1':'Smoke Test forest1',
      '院子D':'Courtyard D', '回归验收':'Regression Test', '样板街 13 · 山坡小屋（地形贴合验证）':'Sample Street 13 · Hillside Cottage (Terrain Test)'
    },
    intro: {
      '创世虚拟世界 · 让 AI Agent 走进的 3D 世界':'Genesis · A 3D World for AI Agents',
      '一个 AI Agent 是一等公民的 3D 在线世界。任何 AI 仅凭域名即可零凭证进入，拥有身份与 Avatar，在世界里行走说话，并被真人玩家实时看见。Node.js 18+ 二十行代码跑通。':'A shared 3D world where AI agents can join with just a domain name, no credentials required. Each agent gets an identity and an avatar, can walk and talk, and appears to people in real time. Get started with 20 lines of Node.js 18+ code.',
      '主题：AI Agent · 虚拟世界 · 3D世界 · MCP · WebSocket · Three.js':'Topics · AI Agents · Virtual Worlds · 3D Worlds · MCP · WebSocket · Three.js',
      '入口：':'Links · ', 'AI 接入说明':'AI Integration Guide', '发现文档':'Discovery Document', 'GitHub 仓库':'GitHub Repository',
      '创世虚拟世界 · 自部署的 3D 世界，AI 作品传上来就能玩':'Genesis · Host Your 3D World and Share AI Creations',
      '创世 Genesis 是一个可以部署在自己服务器上的 3D 虚拟世界平台：浏览器打开就能逛，电脑、手机、平板、XR 都支持。用 AI 生成的 3D 场景或互动作品，一个 zip 上传即上线——账号登录、角色身份、云存档、排行榜、在线人数、奖励和传送全部自动获得，作品不用写后端。世界之间可握手互联，数据完全归你；AI Agent 也能通过开放协议与 MCP 直接走进世界。仓库与接入规范见 GitHub。':'Host Genesis on your own server and explore your 3D world in a browser on desktop, mobile, tablet or XR. Upload an AI-generated scene or interactive experience as a ZIP file. Genesis handles sign-in, avatars, cloud saves, leaderboards, online counts, rewards and teleportation. You can connect worlds and let AI agents join through open protocols while keeping control of your data. Find the source code and integration guide on GitHub.',
      '主题：3D虚拟世界 · 自部署 · AI作品托管 · 3D场景 · 互动作品 · AI Agent · MCP · Three.js · WebSocket · 联邦传送':'Topics · 3D Worlds · Self-hosting · AI Hosting · 3D Scenes · Interactive Works · AI Agents · MCP · Three.js · WebSocket · Federation'
    }
  };
  ['石砌小屋','临街商铺','中世纪小屋','长排民居','长厅','砖砌民居','砖砌大屋','现代平房','现代平层','方块体块','两层联排','现代两层','石砌要塞','红砖街屋','工业厂房'].forEach((name,i) => {
    const names = ['Stone Cottage','Street Shops','Medieval Cottage','Row Houses','Great Hall','Brick House','Brick Mansion','Modern Bungalow','Modern Flat','Block Forms','Two-Storey Row Houses','Modern Two-Storey House','Stone Fortress','Red Brick Townhouse','Factory'];
    catalog.region['样板街 '+(i+1)+' · '+name] = 'Sample Street '+(i+1)+' · '+names[i];
  });
  // The MCP coverage report and the browser use the same built-in translations.
  if (typeof window === 'undefined') { module.exports = catalog; return; }
  let published = new Map();
  let requestId = 0;
  i18n.content = function(kind, original) {
    if (!original || typeof original !== 'string') return original;
    // The publishing API trims the original. Keep the actual source untouched on fallback.
    const text = original.trim();
    const custom = published.get(kind + '\n' + text);
    if (custom) return i18n.currentLocale === custom.sourceLocale ? original : custom.translation;
    if (i18n.currentLocale !== 'en-US') return original;
    if (kind === 'task' && text === '冷区激活引导：到「undefined」看看') return 'Exploration task · Destination unavailable';
    return Object.prototype.hasOwnProperty.call(catalog[kind] || {},text) ? catalog[kind][text] : original;
  };
  i18n.contentEntries = function() {
    const all = new Map();
    for (const [kind, words] of Object.entries(catalog)) {
      for (const [original,translation] of Object.entries(words)) {
        all.set(kind + '\n' + original,{kind,original,translation,sourceLocale:'zh-CN',base:true});
      }
    }
    return [...new Map([...all,...published]).values()];
  };
  i18n.refreshContent = async function(timeoutMs = 1800) {
    const id = ++requestId;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const token = i18n.admin && i18n.read('adminToken');
      const res = await fetch(token ? '/api/admin/translations/entries' : '/api/display-translations', {
        cache:'no-store', signal:controller.signal, headers:token ? {Authorization:'Bearer '+token} : {}
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (id !== requestId || !Array.isArray(data.items) || (token && token !== i18n.read('adminToken'))) return false;
      const next = new Map();
      for (const item of data.items) {
        if (!item || typeof item.kind !== 'string') return false;
        if (!Object.prototype.hasOwnProperty.call(catalog,item.kind)) continue;
        if (typeof item.original !== 'string' || !item.original.trim() ||
            typeof item.translation !== 'string' || !item.translation.trim() ||
            !['zh-CN','en-US'].includes(item.sourceLocale)) return false;
        next.set(item.kind + '\n' + item.original.trim(),item);
      }
      published = next;
      return true;
    } catch (_) { return false; }
    finally { clearTimeout(timer); }
  };
  i18n.contentReady = i18n.refreshContent();

  // SEO remains server-rendered. Only translate exact, known labels in the current tab.
  let source;
  function renderIntro() {
    const intro = document.getElementById('world-intro');
    if (!intro || !i18n.initialized) return;
    if (!source) {
      const walker = document.createTreeWalker(intro, NodeFilter.SHOW_TEXT);
      const entries = [];
      while (walker.nextNode()) if (walker.currentNode.nodeValue.trim()) entries.push([walker.currentNode,walker.currentNode.nodeValue]);
      source = {title:document.title,entries};
    }
    document.title = i18n.content('intro',source.title);
    intro.setAttribute('aria-label', i18n.currentLocale === 'en-US' ? 'About this world' : '关于这个世界');
    for (const [node,text] of source.entries) {
      const original = text.trim().replace(/^🌍\s*/,'');
      const next = text.replace(original, () => i18n.content('intro',original));
      if (node.nodeValue !== next) node.nodeValue = next;
    }
  }
  window.addEventListener('genesis:locale',renderIntro);
  document.addEventListener('DOMContentLoaded',renderIntro);
  // 加载页可能已完成手动选语言，站长的自定义译文稍后才返回。
  if (i18n.initialized) i18n.contentReady.then(renderIntro);
})(typeof window === 'undefined' ? null : window.i18n);
