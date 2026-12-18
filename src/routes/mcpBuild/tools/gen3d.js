/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/gen3d.js — model_generate（P2，Tripo 文字生成 3D，需 TRIPO_API_KEY）（2026-12-16）
 */
'use strict';

const audit = require('../../../builder/auditService');
const F = require('../format');

const DEFS = [
  {
    name: 'model_generate',
    description: '用文字生成 3D 模型（Tripo）。返回 taskId，生成是异步的（约 1~3 分钟），'
      + '用 model_generate_status 轮询，完成后用 model_path 摆放。需后台配置 TRIPO_API_KEY。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '生成描述（英文效果更好），如 "a stone guardian lion statue"' },
        name: { type: 'string', description: '模型名（可选）' },
        mode: { type: 'string', description: 'preview（预览，默认）/ refine' },
      },
      required: ['prompt'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'model_generate_status',
    description: '查询 model_generate 的任务状态。成功后返回 model_path 供 object_place 使用。',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string', description: '生成任务 id' } },
      required: ['taskId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

async function model_generate(args, ctx) {
  const prompt = String(args.prompt || '').trim();
  if (!prompt) return F.err('ARG_MISSING', 'prompt 必填');
  try {
    const tripo = require('../../../services/tripo');
    const r = await tripo.textToModel(prompt, { mode: args.mode || 'preview' });
    if (!r || r.success !== true) {
      return F.err('MODEL_GENERATE_FAILED', (r && r.error) || '生成失败');
    }
    await audit.record({ worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix, tool: 'model_generate', action: 'model_generate', summary: { taskId: r.taskId, prompt: prompt.slice(0, 80) } });
    return F.ok([
      `已提交生成任务：taskId=${r.taskId}`,
      `- 提示词：${prompt}`,
      '',
      '下一步：等 1~3 分钟后用 model_generate_status { taskId } 查进度，成功后拿 model_path 摆进世界。',
    ].join('\n'));
  } catch (e) {
    const msg = String(e && e.message || e);
    if (msg.indexOf('未配置 Tripo API Key') >= 0) {
      return F.ok('⚠️ 未配置 TRIPO_API_KEY（后台「系统配置」里设置）。配好后即可用本工具文字生成 3D 模型。');
    }
    return F.err('MODEL_GENERATE_FAILED', msg);
  }
}

async function model_generate_status(args, ctx) {
  if (!args.taskId) return F.err('ARG_MISSING', 'taskId 必填');
  try {
    const tripo = require('../../../services/tripo');
    const st = await tripo.queryTaskStatus(args.taskId);
    if (!st || st.success === false) return F.err('STATUS_FAILED', (st && st.error) || '查询失败');
    if (st.status === 'success' && st.modelUrl) {
      return F.ok([
        `✅ 生成完成。`,
        `- model_url: ${st.modelUrl}`,
        '',
        '下一步：可先用 asset_import 把它入库，或直接告诉用户这个 url；P2 阶段自动入库+摆放尚未接通。',
      ].join('\n'));
    }
    return F.ok(`⏳ 任务 ${args.taskId} 状态：${st.status || 'processing'}（${st.message || ''}）。稍后再查。`);
  } catch (e) {
    return F.err('STATUS_FAILED', String(e && e.message || e));
  }
}

module.exports = { DEFS, handlers: { model_generate, model_generate_status } };
