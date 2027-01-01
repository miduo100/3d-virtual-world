'use strict';

// 主世界「玩法 (T)」的管理入口。与后台共用任务校验、发布规则和发奖库存口径。
const { isDeepStrictEqual } = require('node:util');
const tasks = require('../../worldai/gameplay/playerTasks');
const { schema } = require('./shared');
const { str, choice, num, uuid, check, label } = require('./libraryCore');
const { read, change, one, paging, resultPage } = require('./operationsCore');

const pools = read('economy', 'admin_list_reward_pools',
  '按名称或编号查可绑定到玩法的奖励池。available_codes 为可用库存，排除已领取、已过期和已被掉落占用的码。只返回编号、名称与数量。',
  { search: str(200, 0), ...paging }, [], async (args, ctx) => {
    const rows = await tasks.rewardPools({ ...args, run: ctx.query, limit: (args.limit ?? 10) + 1 });
    return resultPage(args, rows);
  });

const createPool = change('economy', 'admin_create_reward_pool',
  '新建空奖励池。先用 admin_list_reward_pools 查重。仅填写池名和说明，兑换码由管理员在「经济系统 → 奖励管理」导入。确认成功后 result.savedVersion.id 即 poolId。',
  { name: str(200), description: str(500, 0) }, ['name'], async (args, ctx) => {
    const name = label(args.name.trim(), 200);
    check(name.toLowerCase() !== 'remote_rewards', '该名称由跨世界奖励保留，请换一个名称');
    const existing = await one(ctx, 'SELECT id FROM reward_pools WHERE lower(btrim(pool_name))=lower($1) LIMIT 1', [name]);
    check(!existing, '已有同名奖励池，请用 admin_list_reward_pools 查找或换一个名称');
    const after = { name, description: args.description?.trim() || '' };
    return {
      target: { worldId: ctx.worldId }, before: null, after,
      impact: '仅创建空奖励池。初始库存为 0，需在后台导入兑换码，不会向玩家发奖。',
      async apply() {
        const { id, ...value } = await one(ctx,
          'INSERT INTO reward_pools(pool_name,description) VALUES($1,$2) RETURNING id,pool_name AS name,description',
          [after.name, after.description]);
        return { version: { id }, value };
      }
    };
  });

const places = read('world', 'admin_gameplay_places',
  '为「玩法设置」按名称或物体编号查主世界可见地点，返回最多 40 个候选及 X、Z 坐标。按用户指定地点选取，重名时先核对。',
  { search: str(80, 0) }, [], async ({ search }, ctx) => ({ items: await tasks.places(search, ctx.query) }));

const list = read('world', 'admin_list_gameplay_tasks',
  '查询后台「玩法设置」的地点任务、步骤、发布状态和接取、完成、发奖人数。可按标题搜索或用 id 查详情。编辑草稿时沿用最新 updated_at。',
  { id: uuid, search: str(100, 0), ...paging }, [], async (args, ctx) => {
    const rows = await tasks.adminList(ctx.worldId, { ...args, run: ctx.query, limit: (args.limit ?? 10) + 1 });
    if (!ctx.scopes.includes('economy')) {
      for (const row of rows) if (row.reward) row.reward = { label: row.reward.label };
    }
    return resultPage(args, rows);
  });

const step = schema({
  type: { ...choice('reach_position', 'inspect'), description: '到达自动完成，或到场按 F 查看' },
  label: str(80), x: num(-100000, 100000), z: num(-100000, 100000),
  radius: { ...num(1, 30), description: '到达范围，单位为米' },
  message: { ...str(400), description: '仅 inspect 必填，玩家到场查看后显示的正文' }
}, ['type', 'label', 'x', 'z', 'radius']);
const form = {
  id: { ...uuid, description: '仅编辑草稿时提供，与 updated_at 一起传' },
  updated_at: { ...str(40), description: '编辑时原样传入 admin_list_gameplay_tasks 返回的版本时间' },
  title: str(100), description: str(500, 0),
  status: { ...choice('draft', 'published'), description: '默认 draft。仅在用户要求发布时传 published' },
  objectives: { type: 'array', minItems: 1, maxItems: 5, items: step },
  reward: {
    ...schema({ poolId: uuid, label: str(60) }, ['poolId', 'label']), type: ['object', 'null'],
    description: '可选完成奖励，填池编号和玩家可见的奖励名。新建默认无奖，编辑省略则保留，null 移除。'
  }
};

async function checked(ctx, action) {
  try { return await action(); }
  catch (e) {
    if (e instanceof tasks.TaskError) ctx.reject(e.message);
    throw e;
  }
}

const save = change('world', 'admin_save_gameplay_task',
  '在主世界「玩法设置」新建任务，或编辑、发布草稿。新建必填 title、objectives，编辑必填 id、updated_at。先用 admin_gameplay_places 核对位置。有奖任务还需经济与发放权限，先查 admin_list_reward_pools。玩家完成后主动领奖，每账号每任务一份。确认成功后 result.savedVersion.id 为任务编号。',
  form, [], async (args, ctx) => {
    const get = async id => (await tasks.adminList(ctx.worldId, { id, run: ctx.query }))[0];
    const current = args.id ? await get(args.id) : null;
    if (args.id) {
      check(current, '找不到此世界的玩法任务');
      check(current.status === 'draft', '已发布的任务请先在后台下架');
      check(args.updated_at === current.updated_at.toISOString(), '请用最新的任务 id 和 updated_at 编辑草稿');
    } else {
      check(!args.updated_at, '编辑草稿需要提供任务 id');
      check(args.title && args.objectives, '新建玩法任务请提供 title 和 objectives');
    }
    // 审批复核时 ctx.scopes 来自重新读取的授权。省略或移除原奖励也不能绕过经济权限。
    if ((current?.reward || args.reward) && !ctx.scopes.includes('economy')) {
      ctx.reject('配置或发布有奖任务还需要「经济与发放」权限', 'DENIED', 403);
    }
    check(!args.objectives?.some(o => o.type !== 'inspect' && o.message !== undefined),
      '只有到场查看步骤可以设置 message');
    const before = current ? tasks.parseForm(current) : null;
    const after = await checked(ctx, () => tasks.parseForm({ status: 'draft', ...before, ...args }));
    if (current?.claimedCount) {
      check(isDeepStrictEqual(before.objectives, after.objectives) && isDeepStrictEqual(before.reward, after.reward),
        '已有玩家接取，步骤和奖励已锁定，请新建任务');
    }
    const rewardPool = after.reward
      ? (await tasks.rewardPools({ run: ctx.query, id: after.reward.poolId }))[0] : null;
    check(!after.reward || rewardPool, '奖励池不可用，请先查询可绑定的奖励池');
    const publish = after.status === 'published';
    const impact = [publish ? '确认后任务在「玩法 (T)」公开，玩家可接取。' : '仅保存草稿，玩家暂时看不到。'];
    if (rewardPool) {
      impact.push('玩家完成后每个账号可领一份，接取时不预留库存。');
      if (!rewardPool.available_codes) impact.push('当前库存为 0，请先在后台补货。');
    } else impact.push('此任务不发奖励。');
    return {
      target: { worldId: ctx.worldId, id: args.id || null }, before, after, rewardPool,
      version: args.updated_at || null, impact: impact.join(''),
      async apply() {
        const id = await checked(ctx, () => current
          ? tasks.change(ctx.worldId, args.id, 'update', { ...after, updated_at: args.updated_at }, ctx.client)
          : tasks.create(ctx.worldId, after, ctx.client));
        const saved = await get(id);
        return { version: { id, updated_at: saved.updated_at.toISOString() }, value: tasks.parseForm(saved) };
      }
    };
  });

module.exports = [pools, createPool, places, list, save];
