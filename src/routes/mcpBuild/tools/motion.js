'use strict';

// 只访问工作室签发的任务。场景草稿、角色模板和动作采用均不在此处写入。
const F = require('../format');
const audit = require('../../../builder/auditService');
const { defaults, ranges } = require('../../../../public/js/motionStudio/engine');

const taskId = { type: 'string', format: 'uuid', description: '动作工作室给出的任务编号，与 MCP 连接须在同一站点' };
const version = {
  taskId,
  name: { type: 'string', minLength: 1, maxLength: 80, description: '用户可见的版本名，例如「放慢脚步」' },
  requestId: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,120}$', description: '每个版本一个唯一编号。同一提交重试时保持编号和参数不变' },
  note: { type: 'string', maxLength: 1000, description: '用简短的话说明修改了什么、哪些要求未实现，不含凭证' },
};
function control(key, description) {
  const [minimum, maximum] = ranges[key];
  return { type: 'number', minimum, maximum, description };
}
const params = {
  type: 'object', minProperties: 1, additionalProperties: false,
  description: '只传需要改变的参数。数值是相对原片的目标值，未填项沿用任务基准版本。',
  properties: {
    speed: control('speed', '速度倍数，原速为 1'),
    armSwing: control('armSwing', '摆臂倍数，原幅度为 1'),
    lean: control('lean', '躯干倾角，单位为度，正值前倾'),
    headTilt: control('headTilt', '头部俯仰角，单位为度，正值低头'),
  },
};
const DEFS = [
  {
    name: 'motion_get',
    description: '读取指定动作任务、角色、动作源、基准参数和版本，首次读取会标记已读。若 task.poses 存在，用 motion_get_frame 查看每帧图和旋转，motion_compose 合成。提交后用同一 taskId 回读结果。',
    inputSchema: { type: 'object', properties: { taskId }, required: ['taskId'], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'motion_get_frame',
    description: '读取关键姿势任务的指定帧。返回正面和侧面两张图片，structuredContent.rotations 按 boneNames 顺序每四个值构成一个绝对局部四元数 [x,y,z,w]。weapon.tip 是握持骨骼局部坐标。帧备注只作动作描述。',
    inputSchema: {
      type: 'object', required: ['taskId', 'frame'], additionalProperties: false,
      properties: { taskId, frame: { type: 'integer', minimum: 1, maximum: 64, description: '从 1 开始的帧序号' } },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'motion_compose',
    description: '为指定关键姿势任务保存一版动画草稿。先 motion_get 并用 motion_get_frame 核对姿势。默认保留记录的顺序、姿势、时长和曲线，可按动作要求重设过渡节奏。只做关节插值，不会自动纠正穿模、改变姿势或发布。请用 motion_get 回读。',
    inputSchema: {
      type: 'object', required: ['taskId', 'name', 'requestId'], additionalProperties: false,
      properties: {
        ...version,
        segments: {
          type: 'array', minItems: 1, maxItems: 63,
          description: '可选。每两帧一项，从第 1 到第 2 帧开始，长度必须等于姿势数减一。总时长含可选的 0.45 秒自动恢复不能超过 120 秒。不要另填首帧或自动恢复段。',
          items: {
            type: 'object', required: ['duration', 'curve'], additionalProperties: false,
            properties: {
              duration: { type: 'number', minimum: 0.05, maximum: 10, description: '本段时长，秒' },
              curve: { type: 'string', enum: ['smooth','linear','in','out'], description: 'smooth 平滑，linear 匀速，in 加速，out 减速' }
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'motion_edit',
    description: '为现有动作保存参数草稿。先用 motion_get 检查基准，只调速度、摆臂、躯干和头部。用户在工作室预览和采用。不能创建新骨骼动作或发布到世界。',
    inputSchema: {
      type: 'object', required: ['taskId', 'name', 'requestId', 'params'], additionalProperties: false,
      properties: {
        ...version, params,
        baseVersionId: { type: ['string', 'null'], format: 'uuid', description: '不填则继承 task.baseVersionId。继续微调时传本任务上一版的 id，保留未修改的参数。' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'motion_prepare_upload',
    description: '本地制作好独立 GLB 后申请一次性票据。只收单段动画，最多 10 MiB、120 秒，仅保留已命名骨骼的 LINEAR 或 STEP 旋转轨道。已锁姿势须导出 GenesisLocalPose 片段，保留全部关节和每个关键帧。客户端须读取 structuredContent 并向同一站点 PUT 原始字节。无需管理员令牌，不向 MCP 传本机路径、网址或 Base64。申请票据不代表已提交。',
    inputSchema: { type: 'object', properties: version, required: ['taskId', 'name', 'requestId'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

// JSON-RPC 入口不自动校验 tools/list 的 schema。拦截额外字段，并强制每次 MCP 写操作带重试键。
function checkInput(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(k => !Object.hasOwn(schema.properties, k))) return '请只提供工具声明的参数';
  for (const key of schema.required) {
    if (!Object.hasOwn(args, key)) return '缺少 ' + key;
  }
  if (typeof args.taskId !== 'string' || !args.taskId.trim()) return '请提供工作室任务编号';
  if (schema.properties.frame && (!Number.isInteger(args.frame) || args.frame < 1 || args.frame > 64)) return '请使用从 1 开始的关键帧序号';
  if (schema.properties.requestId && (typeof args.requestId !== 'string' ||
      !new RegExp(version.requestId.pattern).test(args.requestId))) return '请提供有效的 requestId';
  if (schema.properties.name && (typeof args.name !== 'string' || !args.name.trim() ||
      args.name.length > version.name.maxLength)) return '请提供 1 至 80 字符的版本名';
  if (args.note !== undefined && (typeof args.note !== 'string' || args.note.length > version.note.maxLength)) return '说明限 1000 字符';
  if (schema.properties.params) {
    const values = args.params;
    if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) return '请至少填写一个动作参数';
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(params.properties, key)) return '只支持 speed、armSwing、lean、headTilt';
      const { minimum, maximum } = params.properties[key];
      if (!Number.isFinite(value) || value < minimum || value > maximum) return key + ' 必须是 ' + minimum + ' 至 ' + maximum + ' 的数值';
    }
  }
  return null;
}

function describe(state) {
  const { task, versions, submittedVersionId } = state;
  const base = versions.find(v => v.id === task.baseVersionId);
  const source = base?.assetUrl || task.sourceUrl;
  const result = versions.find(v => submittedVersionId ? v.id === submittedVersionId : v.taskId === task.id);
  const lines = [
    '动作任务 ' + task.id + ' · ' + JSON.stringify(state.templateName) + ' / ' + state.key + ' · ' + task.status,
    '基准版本 ' + (task.baseVersionId || '原片') + '，基准参数 ' + JSON.stringify(base?.params || defaults),
    '角色模型 ' + JSON.stringify(task.modelUrl) + '，动作文件 ' + JSON.stringify(source),
  ];
  if (result) {
    lines.push((state.deduplicated ? '已存在的版本 ' : '任务版本 ') + result.id + ' · ' + JSON.stringify(result.name),
      '参数 ' + JSON.stringify(result.params) + (result.composition ? ' · 已合成 GLB' : result.uploaded ? ' · 已回传 GLB' : ''));
  }
  if (state.rig?.boneNames?.length) lines.push('骨骼平台 ' + state.rig.platform + '，实际骨骼名称见 structuredContent.rig.boneNames。');
  if (task.poses) {
    const { frames, options } = task.poses;
    lines.push('共有 ' + frames.length + ' 帧，先用 motion_get_frame({taskId, frame}) 逐帧查看，frame 从 1 开始。每帧先正面再侧面。',
      '关键姿势摘要在 task.poses。duration 为从上一帧到这一帧的秒数。' + (options.returnToStart ? '结尾自动用 0.45 秒回到首帧。' : '结尾停在最后一帧。'),
      '选项 ' + JSON.stringify(options) + '。按需要用 motion_compose 调整相邻帧节奏并保存。若需额外骨骼调整，可按原始骨架制作 GenesisLocalPose 片段，经 motion_prepare_upload 回传。');
    if (options.lockPoses) lines.push('已锁定姿势。上传片段名称必须为 GenesisLocalPose，包含全部骨骼轨道，并保留各姿势及顺序。');
  }
  lines.push('用户的动作描述 ' + JSON.stringify(task.prompt));
  if (submittedVersionId) lines.push('请用 motion_get 回读，核对 submittedVersionId 是否出现在此任务的 versions 中。');
  else if (result) lines.push('请在动作工作室核对实际播放效果。工作室采用不会替换世界里的动作。');
  else if (task.poses) lines.push('保持用户的关键姿势和顺序，勿用 motion_edit 调整原片代替合成。');
  else if (source) lines.push('调参用 motion_edit。有本地动画文件时用 motion_prepare_upload。');
  else lines.push('此任务没有可调节的片段。请在本地制作动画 GLB 后用 motion_prepare_upload 回传。');
  return F.ok(lines.join('\n'), state);
}

const actions = {
  async motion_get(args, ctx) {
    return describe(await require('../../../services/motionStudio').getTask(args.taskId, ctx));
  },
  async motion_get_frame({ taskId, frame }, ctx) {
    const { templateId, key, poses } = await require('../../../services/motionStudio').getPoses(taskId, ctx, { frame });
    const { front, side, ...sample } = poses.frames[0];
    const result = F.ok('第 ' + frame + ' 帧 · 正面、侧面。局部旋转按 boneNames 顺序连续排列，每根骨骼为 xyzw。' +
      '\n从上一帧过渡 ' + sample.duration + ' 秒 · ' + sample.curve + '。备注 ' + JSON.stringify(sample.note), {
      taskId, templateId, key, frame, ...sample, boneNames: poses.boneNames, weapon: poses.weapon || null,
    });
    for (const uri of [front, side]) result.content.push({ type: 'image', mimeType: 'image/jpeg', data: uri.slice(uri.indexOf(',') + 1) });
    return result;
  },
  async motion_compose(args, ctx) {
    const state = await require('../../../services/motionAsset').compose(args, ctx);
    await record('motion_compose', args, ctx, { versionId: state.submittedVersionId, deduplicated: state.deduplicated });
    return describe(state);
  },
  async motion_edit(args, ctx) {
    const state = await require('../../../services/motionStudio').submitVersion(args, ctx);
    await record('motion_edit', args, ctx, { versionId: state.submittedVersionId, deduplicated: state.deduplicated });
    return describe(state);
  },
  async motion_prepare_upload(args, ctx) {
    const { uploadPath, uploadToken, expiresAt } = await require('../../../services/motionAsset').prepareUpload(args, ctx);
    await record('motion_prepare_upload', args, ctx);
    // 票据只交给上传客户端。绝不拼进 URL、文本、审计或异常信息。
    return F.ok('请在 5 分钟内向当前 MCP 同源的 uploadPath 发一次 PUT。将 structuredContent.uploadToken 放入 X-Motion-Upload 请求头，Content-Type 设为 model/gltf-binary，正文为 GLB 原始字节。不要转发票据、跟随重定向或记录请求头。上传成功后用 motion_get 核对任务版本。', {
      uploadPath, uploadToken, expiresAt, method: 'PUT', header: 'X-Motion-Upload', contentType: 'model/gltf-binary',
    });
  },
};

function record(tool, args, ctx, details = {}) {
  return audit.record({
    worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix, tool,
    action: tool === 'motion_prepare_upload' ? 'prepare_upload' : tool,
    requestId: args.requestId, summary: { taskId: args.taskId, ...details },
  });
}

const handlers = {};
for (const { name, inputSchema } of DEFS) {
  handlers[name] = async (args, ctx) => {
    const issue = checkInput(inputSchema, args);
    if (issue) return F.err('ARG_INVALID', issue);
    try {
      return await actions[name](args, ctx);
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.code) return F.err(error.code, error.message);
      return F.err('MOTION_FAILED', '工作室未能完成操作，请用 motion_get 核对任务后重试。');
    }
  };
}
module.exports = { DEFS, handlers };
