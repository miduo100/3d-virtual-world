'use strict';

const express = require('express');
const router = express.Router();
const { authenticateAdminToken } = require('../middleware/adminAuth');
const { localStudio } = require('../middleware/localStudio');
const { getWorldId } = require('../worldai/config');
const studio = require('../services/motionStudio');

// 一次性上传票据由接收端自行验证，票据不授予工作室读写权限。
router.put('/uploads', require('../services/motionAsset').receiveUpload);

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (localStudio(req)) return next();
  return authenticateAdminToken(req, res, next);
});

function handle(action) {
  return async (req, res) => {
    try {
      const ctx = { worldId: await getWorldId() };
      res.json(await action(req, ctx));
    } catch (error) {
      if (error instanceof studio.StudioError) {
        return res.status(error.status).json({ code: error.code, error: error.message });
      }
      console.error('[motionStudio]', error.message);
      res.status(500).json({ code: 'STUDIO_FAILED', error: '动作工作室暂时不可用，请稍后重试' });
    }
  };
}

router.get('/state', handle((req, ctx) => studio.getState(req.query, ctx)));
router.get('/tasks/:taskId/poses', handle((req, ctx) => studio.getPoses(req.params.taskId, ctx)));
const parseTask = express.json({ limit: '12mb', inflate: false });
router.post('/tasks', (req, res, next) => {
  parseTask(req, res, error => {
    if (!error) return next();
    if (error.status === 413) return res.status(413).json({ code: 'TASK_TOO_LARGE', error: '任务超过 12 MiB，请减少关键姿势或缩小截图' });
    res.status(400).json({ code: 'ARG_INVALID', error: '请提供未经压缩的 JSON 任务' });
  });
}, handle((req, ctx) => studio.createTask(req.body || {}, ctx)));
router.post('/tasks/:taskId/adopt', handle((req, ctx) => studio.adopt(req.params.taskId, req.body || {}, ctx)));

module.exports = router;
