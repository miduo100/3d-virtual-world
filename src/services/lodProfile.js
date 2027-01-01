// GLB 预算依据实际实例数和解码后纹理大小。仅从内嵌图片读取文件头，不请求外部 URI。
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { imageSize } = require('image-size');
const { readGlbJson } = require('./dracoDecode');
const UPLOAD_DIR = path.resolve(__dirname, '../../public/models/uploaded');
const INDEX = path.join(UPLOAD_DIR, 'lod-heavy.json');
const DRACO = 'KHR_draco_mesh_compression';

function analyzeGlb(file, { geometryOnly = false } = {}) {
  const j = readGlbJson(file);
  if (!j) return null;
  const count = i => Number(j.accessors?.[i]?.count) || 0;
  let draco = [j.extensionsUsed, j.extensionsRequired].some(a => a?.includes(DRACO));
  const tris = (j.meshes || []).map(m => m.primitives.reduce((n, p) => {
    if (p.extensions?.[DRACO]) draco = true;
    const size = count(p.indices ?? p.attributes?.POSITION);
    if (p.mode === 5 || p.mode === 6) return n + Math.max(0, size - 2);
    return n + ((p.mode ?? 4) === 4 ? Math.floor(size / 3) : 0);
  }, 0));
  const sourceTris = tris.reduce((sum, t) => sum + t, 0);
  const maxMeshTris = tris.reduce((max, t) => Math.max(max, t), 0);
  let renderTris = 0;
  const seen = new Set();
  const stack = [...(j.scenes?.[j.scene || 0]?.nodes || (j.nodes || []).map((_, i) => i))];
  while (stack.length) {
    const index = stack.pop(), node = j.nodes?.[index];
    if (!node || seen.has(index)) continue;
    seen.add(index);
    for (const child of node.children || []) stack.push(child);
    const instanceAttr = Object.values(node.extensions?.EXT_mesh_gpu_instancing?.attributes || {})[0];
    renderTris += (tris[node.mesh] || 0) * (count(instanceAttr) || 1);
  }

  // 单个百万面网格上传时无法拆帧，即使场景总面数未达两百万也需要近身档。
  const extreme = Math.max(renderTris, sourceTris) > 2000000 || maxMeshTris >= 1000000;
  if (geometryOnly) return { extreme, sourceTris, renderTris, maxMeshTris };
  let textureBytes = 0, maxTextureSize = 0, unknownTextures = 0;
  const images = j.images || [];
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(64 * 1024);
    fs.readSync(fd, head, 0, 20, 0);
    const bin = 28 + head.readUInt32LE(12);
    for (const img of images) {
      const view = j.bufferViews?.[img.bufferView];
      if (!view || view.buffer !== 0) { unknownTextures++; continue; }
      try {
        const bytes = fs.readSync(fd, head, 0, Math.min(view.byteLength, head.length), bin + (view.byteOffset || 0));
        const { width, height } = imageSize(head.subarray(0, bytes));
        if (!width || !height) throw new Error('size');
        maxTextureSize = Math.max(maxTextureSize, width, height);
        textureBytes += width * height * 4; // RGBA8 基础层估算，不含 mipmaps
      } catch { unknownTextures++; }
    }
  } finally { fs.closeSync(fd); }
  const heavy = Math.max(renderTris, sourceTris) >= 500000 || maxTextureSize > 2048 || textureBytes >= 64 * 1024 ** 2;
  return { heavy, extreme, draco, sourceTris, renderTris, maxMeshTris, textureCount: images.length,
    textureBytes, maxTextureSize, unknownTextures };
}

// 以生效源的默认场景坐标为准，按实例变换展开，避免各档简化后包围盒变化引起 LOD 跳动。
function documentBounds(doc) {
  const { Box3, Matrix4, Vector3, Quaternion } = require('three');
  const scene = doc.getRoot().getDefaultScene() || doc.getRoot().listScenes()[0];
  if (!scene) return null;
  const box = new Box3(), point = new Vector3(), local = new Matrix4(), world = new Matrix4();
  const pos = new Vector3(), rot = new Quaternion(), scale = new Vector3(), value = [];
  let vertices = 0;
  scene.traverse(node => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const parent = new Matrix4().fromArray(node.getWorldMatrix());
    const instances = node.getExtension('EXT_mesh_gpu_instancing');
    const t = instances?.getAttribute('TRANSLATION');
    const r = instances?.getAttribute('ROTATION');
    const s = instances?.getAttribute('SCALE');
    const count = (t || r || s)?.getCount() || 1;
    for (const prim of mesh.listPrimitives()) {
      const positions = prim.getAttribute('POSITION');
      if (!positions) continue;
      const n = positions.getCount();
      vertices += n * count;
      if (vertices > 50000000) throw new Error('bounds-budget');
      for (let i = 0; i < count; i++) {
        if (t) pos.fromArray(t.getElement(i, value)); else pos.set(0, 0, 0);
        if (r) rot.fromArray(r.getElement(i, value)); else rot.identity();
        if (s) scale.fromArray(s.getElement(i, value)); else scale.set(1, 1, 1);
        world.multiplyMatrices(parent, local.compose(pos, rot, scale));
        for (let v = 0; v < n; v++) {
          point.fromArray(positions.getElement(v, value)).applyMatrix4(world);
          box.expandByPoint(point);
        }
      }
    }
  });
  if (box.isEmpty()) return null;
  const min = box.min.toArray(), max = box.max.toArray();
  return [...min, ...max].every(Number.isFinite) ? { min, max } : null;
}

// Some platform uploads have already been packed with EXT_meshopt_compression.
// Three ships this decoder with the renderer. No external process or URL.
async function modelIO() {
  const { NodeIO } = require('@gltf-transform/core');
  const { ALL_EXTENSIONS } = require('@gltf-transform/extensions');
  const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js');
  await MeshoptDecoder.ready;
  return new NodeIO().registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
}

async function readBounds(file) {
  const io = await modelIO();
  return documentBounds(await io.readBinary(await fs.promises.readFile(file)));
}

// 超大资源的客户端可跳过高模，需要自带小贴图。按总图数控制 RGBA8 预算，顺序处理以限制峰值。
async function resizeVariant(file, level) {
  const sharp = require('sharp');
  const io = await modelIO();
  const doc = await io.readBinary(await fs.promises.readFile(file));
  const textures = doc.getRoot().listTextures();
  if (!textures.length) return;
  const [budget, side] = { high: [64, 1024], mid: [24, 512], low: [4, 128] }[level];
  const perImage = Math.sqrt(budget * 1024 ** 2 / (4 * textures.length));
  const max = Math.min(side, Math.max(1, Math.floor(perImage)));
  let changed = false;
  for (const tex of textures) {
    const bytes = tex.getImage();
    if (!bytes || !['image/png', 'image/jpeg', 'image/webp'].includes(tex.getMimeType())) continue;
    const img = sharp(bytes);
    const { width, height } = await img.metadata();
    if (width <= max && height <= max) continue;
    // sharp 保持原来的图片格式和透明通道。不要改 UV、材质或实例变换。
    tex.setImage(await img.resize(max, max, { fit: 'inside', withoutEnlargement: true }).toBuffer());
    changed = true;
  }
  if (changed) {
    // A decoded geometry can be written as plain GLB without a second lossy pass.
    for (const ext of doc.getRoot().listExtensionsUsed()) {
      if (ext.extensionName === 'EXT_meshopt_compression') ext.dispose();
    }
    await fs.promises.writeFile(file, await io.writeBinary(doc));
  }
  return changed;
}

function atomicJson(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const body = JSON.stringify(data);
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === body) return;
  try {
    fs.writeFileSync(tmp, body, { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}

// 只发布统计值和稳定的错误标识，不暴露绝对路径、异常详情或数据库信息。
function publishProfile(source, paths, profile, result) {
  const mid = analyzeGlb(paths.midPath), low = analyzeGlb(paths.lowPath);
  const high = profile.extreme ? analyzeGlb(paths.highPath) : null;
  const error = Object.values(result.variants || {}).find(v => v.status === 'failed' && !v.reason?.startsWith('no-benefit-vs-'));
  const failed = !!error || (!result.ok && result.reason !== 'low-poly-source');
  const data = { version: 1, ...profile, mid: !!mid?.sourceTris, low: !!low?.sourceTris,
    bounds: result.bounds || null,
    high: !!high?.sourceTris, highTextured: !!high?.textureCount,
    highRenderTris: high?.renderTris || 0, highTextureBytes: high?.textureBytes || 0,
    midRenderTris: mid?.renderTris || 0, lowRenderTris: low?.renderTris || 0,
    midTextured: !!mid?.textureCount, lowTextured: !!low?.textureCount,
    failed, reason: error?.reason || result.reason || null };
  atomicJson(paths.lowPath.replace(/\.glb$/i, '.json'), data);
  const rel = path.relative(UPLOAD_DIR, source);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    // 索引只含重型模型，避免场景载入时每个 URL 额外发送一次探测请求。
    const url = '/models/uploaded/' + rel.split(path.sep).join('/');
    const index = fs.existsSync(INDEX) ? JSON.parse(fs.readFileSync(INDEX, 'utf8')) : { version: 1, models: {} };
    if (profile.heavy) index.models[url] = data;
    else if (index.models[url]) delete index.models[url];
    else if (fs.existsSync(INDEX)) return data;
    atomicJson(INDEX, index);
  }
  return data;
}

module.exports = { analyzeGlb, resizeVariant, publishProfile, documentBounds, readBounds };
