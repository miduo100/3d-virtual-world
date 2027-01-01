'use strict';

const { randomBytes, randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { raw } = require('express');
const config = require('../worldai/config');
const studio = require('./motionStudio');
const { sanitizeClip, MAX_BYTES } = require('./motionClip');
const { StudioError } = studio;

const directory = path.resolve(__dirname, '../../public/uploads/motion-studio');
const readBytes = raw({ type: 'model/gltf-binary', limit: MAX_BYTES, inflate: false });
const tickets = new Map();
let active = 0;

async function prepareUpload(args, ctx) {
  const meta = studio.versionMetadata(args);
  if (!meta.requestId) throw new StudioError('ARG_INVALID', '上传需要唯一 requestId');
  const current = await studio.getTask(meta.taskId, ctx, false);
  const now = Date.now();
  let count = 0;
  for (const [token, ticket] of tickets) {
    if (ticket.expiry <= now) tickets.delete(token);
    else if (ticket.meta.taskId === meta.taskId) count++;
  }
  if (tickets.size >= 64 || count >= 4) {
    throw new StudioError('TICKET_LIMIT', '待使用的上传票据过多，请使用已有票据或稍后重试', 429);
  }
  const uploadToken = randomBytes(32).toString('base64url');
  const expiry = now + 5 * 60 * 1000;
  tickets.set(uploadToken, { meta, ctx: { worldId: ctx.worldId, tokenId: ctx.tokenId, prefix: ctx.prefix }, expiry,
    canUpload: ctx.canUpload, locked: current?.task?.poses?.options?.lockPoses === true });
  return { uploadPath: '/api/motion-studio/uploads', uploadToken, expiresAt: new Date(expiry).toISOString() };
}

async function storeVersion(data, ticket, composition = null) {
  // 只有外部文件需要逐帧核对。内置合成器直接从所有原始姿势生成关节轨道。
  const locked = ticket.locked
    ? (await studio.getPoses(ticket.meta.taskId, ticket.ctx, { images: false })).poses
    : null;
  const clean = await sanitizeClip(data, locked);
  const hash = createHash('sha256').update(clean).digest('hex');
  const filename = randomUUID() + '.glb';
  const filepath = path.join(directory, filename);
  const assetUrl = '/uploads/motion-studio/' + filename;
  await fs.mkdir(directory, { recursive: true });
  const file = await fs.open(filepath, 'wx');
  let keep = false;
  try {
    try {
      await file.writeFile(clean);
    } finally {
      await file.close();
    }
    const state = await studio.submitVersion(ticket.meta, ticket.ctx, assetUrl, hash, composition);
    keep = !state.deduplicated;
    return state;
  } finally {
    // 任务被替换、请求冲突、数据库失败或重试命中旧版时均不保留多余文件。
    if (!keep) await fs.unlink(filepath).catch(e => console.error('[motionAsset] 清理临时动作失败', e.code));
  }
}

// 服务器合成仅消费当前站点的任务编号和时序，不需要上传票据或本地模型路径。
async function compose(args, ctx) {
  const meta = studio.versionMetadata(args);
  if (!meta.requestId) throw new StudioError('ARG_INVALID', '合成需要唯一 requestId');
  if (active >= 4) throw new StudioError('UPLOAD_BUSY', '当前合成或上传较多，请稍后重试', 429);
  active++;
  try {
    const { poses } = await studio.getPoses(meta.taskId, ctx, { images: false });
    require('./motionPoses').checkSegments(poses, args.segments);
    const segments = (args.segments ?? poses.frames.slice(1)).map(({ duration, curve }) => ({ duration, curve }));
    const data = await require('./motionCompose').buildClip(poses, { segments });
    if (ctx.canUpload && !await ctx.canUpload()) throw new StudioError('SCOPE_DENIED', '当前授权已失效', 403);
    return await storeVersion(data, { meta, ctx }, { segments });
  } finally {
    active--;
  }
}

function body(req, res) {
  return new Promise((resolve, reject) => {
    readBytes(req, res, error => {
      if (!error) return resolve(req.body);
      if (error.status === 413) return reject(new StudioError('CLIP_TOO_LARGE', '动作文件不能超过 10 MB', 413));
      reject(new StudioError('INVALID_CLIP', '请直接上传未经压缩的 GLB 文件'));
    });
  });
}

async function receiveUpload(req, res) {
  res.set('Cache-Control', 'no-store');
  const token = req.get('X-Motion-Upload');
  const ticket = tickets.get(token);
  // 在读取文件或任何异步操作之前消费。即使文件无效，也需申请新票据。
  tickets.delete(token);
  if (!ticket || ticket.expiry <= Date.now()) {
    return res.status(401).json({ code: 'INVALID_TICKET', error: '请重新申请上传票据' });
  }
  if (active >= 4) return res.status(429).json({ code: 'UPLOAD_BUSY', error: '当前上传较多，请稍后重新申请票据' });
  active++;
  try {
    if (ticket.ctx.worldId !== await config.getWorldId() || (ticket.canUpload && !await ticket.canUpload())) {
      throw new StudioError('INVALID_TICKET', '请在当前世界重新申请上传票据', 403);
    }
    if (!req.is('model/gltf-binary')) {
      throw new StudioError('INVALID_TYPE', '请将 Content-Type 设为 model/gltf-binary', 415);
    }
    const data = await body(req, res);
    if (ticket.canUpload && !await ticket.canUpload()) throw new StudioError('INVALID_TICKET', '当前授权已失效', 403);
    if (ticket.expiry <= Date.now()) throw new StudioError('INVALID_TICKET', '上传超时，请重新申请票据', 401);
    const { submittedVersionId, deduplicated } = await storeVersion(data, ticket);
    res.json({ ok: true, taskId: ticket.meta.taskId, submittedVersionId, deduplicated });
  } catch (error) {
    if (error instanceof StudioError) return res.status(error.status).json({ code: error.code, error: error.message });
    console.error('[motionAsset] 上传失败', error.message);
    res.status(500).json({ code: 'UPLOAD_FAILED', error: '保存动作失败，请稍后重新申请票据' });
  } finally {
    active--;
  }
}

module.exports = { prepareUpload, receiveUpload, compose };
