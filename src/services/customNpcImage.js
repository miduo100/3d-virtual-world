/**
 * 定制 NPC 的图片形象。与玩家在个人中心上传的宠物照片分开存放。
 */
'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const multer = require('multer');
const sharp = require('sharp');
const { NpcError } = require('./customNpcModel');

const directory = path.join(__dirname, '../../public/uploads/custom-npcs');
const prefix = '/uploads/custom-npcs/';
const maxBytes = 5 * 1024 * 1024;
const fileName = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webp$/;
const receive = promisify(multer({
  storage: multer.memoryStorage(),
  // busboy 在达到阈值时即标记截断，允许恰好 5 MiB。
  limits: { files: 1, fields: 0, fileSize: maxBytes + 1 }
}).single('image'));

function isNpcImage(url) {
  return typeof url === 'string' && url.startsWith(prefix) && fileName.test(url.slice(prefix.length));
}

async function checkImageFile(npc, root = directory) {
  if (!npc.image_url && (npc.appearance_type !== 'image' || npc.status !== 'published')) return;
  if (!isNpcImage(npc.image_url)) throw new NpcError('请上传 NPC 形象图片');
  const stat = await fs.lstat(path.join(root, npc.image_url.slice(prefix.length))).catch(() => null);
  if (!stat?.isFile() || !stat.size) throw new NpcError('NPC 形象图片不存在，请重新上传');
}

async function saveImage(buffer, root = directory) {
  if (!buffer?.length) throw new NpcError('请选择一张 NPC 形象图片');
  if (buffer.length > maxBytes) throw new NpcError('图片不能超过 5 MB', 413);
  // 不信任扩展名或客户端 MIME。先排除非目标格式，再校验解码结果。
  const png = buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const webp = buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP';
  if (!png && !jpeg && !webp) throw new NpcError('只支持 PNG、JPG 和 WebP 图片');
  let output;
  try {
    const image = sharp(buffer, { limitInputPixels: 25000000, failOn: 'warning' });
    const meta = await image.metadata();
    if (!['png', 'jpeg', 'webp'].includes(meta.format) || meta.pages > 1) {
      throw new NpcError('请使用静态 PNG、JPG 或 WebP 图片');
    }
    output = await image.rotate().resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90, alphaQuality: 100 }).toBuffer();
  } catch (error) {
    if (error instanceof NpcError) throw error;
    throw new NpcError('图片无法解码，请检查文件是否完整且不超过 2500 万像素');
  }
  await fs.mkdir(root, { recursive: true });
  const name = randomUUID() + '.webp';
  await fs.writeFile(path.join(root, name), output, { flag: 'wx' });
  return prefix + name;
}

async function uploadImage(req, res) {
  try {
    await receive(req, res);
  } catch (error) {
    if (error.code === 'LIMIT_FILE_SIZE') throw new NpcError('图片不能超过 5 MB', 413);
    throw new NpcError('请通过 image 字段上传一张图片');
  }
  return { image_url: await saveImage(req.file?.buffer) };
}

module.exports = { isNpcImage, checkImageFile, saveImage, uploadImage };
