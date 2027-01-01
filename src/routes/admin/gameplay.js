'use strict';

// 通过 routes/admin 挂载，继承后台管理员鉴权。世界 ID 从本服配置解析。
const router = require('express').Router();
const { getWorldId } = require('../../worldai/config');
const { logAdminAction } = require('../../middleware/adminAuth');
const tasks = require('../../worldai/gameplay/playerTasks');

function route(fn) {
  return async (req, res) => {
    try {
      const result = await fn(await getWorldId(), req);
      res.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof tasks.TaskError) return res.status(error.status).json({ error: error.message });
      console.error('[admin gameplay]', error.message);
      res.status(500).json({ error: '玩法设置操作失败，请稍后重试' });
    }
  };
}

router.get('/tasks', route(async worldId => ({ tasks: await tasks.adminList(worldId) })));
router.get('/reward-pools', route(async () => ({ pools: await tasks.rewardPools() })));
router.get('/places', route(async (_, req) => ({ places: await tasks.places(req.query.q) })));

function write(action) {
  return route(async (worldId, req) => {
    const body = req.body || {};
    const id = action === 'create' ? await tasks.create(worldId, body)
      : await tasks.change(worldId, req.params.id, action, body);
    await logAdminAction(req.adminUser.id, action, 'gameplay_task', id,
      JSON.stringify({ worldId, status: action === 'delete' ? undefined : body.status }), req.ip);
    return { id };
  });
}
router.post('/tasks', write('create'));
router.put('/tasks/:id', write('update'));
router.post('/tasks/:id/status', write('status'));
router.delete('/tasks/:id', write('delete'));

module.exports = router;
