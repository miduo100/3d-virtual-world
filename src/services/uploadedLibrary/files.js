'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { lodPaths, UPLOAD_DIR } = require('../modelLod');

const PREFIX = '/models/uploaded/';
const MAX_JSON = 16 * 1024 * 1024;
const unknown = {faces:null, materials:null, textures:null, animations:null, skins:null};
const absent = {...unknown, missing:true, disk_size:null, revision:null};

// Inspect mesh definitions, not the number of times each node is instantiated.
// GLTF resources and embedded GLB binary chunks are never fetched or decoded.
function summarize(doc) {
  const count = field => Array.isArray(doc[field]) ? doc[field].length : 0;
  let faces = 0;
  for (const mesh of doc.meshes || []) {
    for (const p of mesh.primitives || []) {
      const mode = p.mode ?? 4;
      if (mode < 4 || mode > 6) continue;
      const n = doc.accessors?.[p.indices ?? p.attributes?.POSITION]?.count;
      if (!Number.isSafeInteger(n) || n < 0) return unknown;
      faces += mode === 4 ? Math.floor(n / 3) : Math.max(0,n-2);
    }
  }
  return {
    no_mesh: !!doc.asset && !count('meshes'),
    faces: Number.isSafeInteger(faces) && faces > 0 ? faces : null,
    materials:count('materials'), textures:count('textures'),
    animations:count('animations'), skins:count('skins')
  };
}

async function readStats(file, bytes) {
  if (!/\.(?:gltf|glb|obj)$/i.test(file)) return unknown;
  const fd = await fs.open(file, 'r');
  try {
    if (/\.obj$/i.test(file)) {
      if (bytes>50*1024*1024) return unknown;
      // Mirror OBJLoader's fan triangulation. No vertex arrays or MTL needed.
      let faces=0;
      for await (const line of fd.readLines({autoClose:false})) {
        if (!/^\s*f\s/.test(line)) continue;
        const refs=line.split('#',1)[0].trim().split(/\s+/);
        faces+=Math.max(0,refs.length-3);
      }
      return {...unknown,faces:faces||null};
    }
    let length = bytes, offset = 0;
    if (/\.glb$/i.test(file)) {
      const head = Buffer.alloc(20);
      if ((await fd.read(head,0,20,0)).bytesRead !== 20 ||
          head.readUInt32LE(0) !== 0x46546c67 ||
          head.readUInt32LE(4) !== 2 ||
          head.readUInt32LE(16) !== 0x4e4f534a) return unknown;
      length = head.readUInt32LE(12);
      offset = 20;
    }
    if (!length || length > MAX_JSON || length + offset > bytes) return unknown;
    const json = Buffer.alloc(length);
    if ((await fd.read(json,0,length,offset)).bytesRead !== length) return unknown;
    return summarize(JSON.parse(json.toString('utf8').trim().replace(/\0+$/, '')));
  } finally {
    await fd.close();
  }
}

// A single bounded queue shared by concurrent page and search requests.
function createInspector(dir=UPLOAD_DIR) {
  const cache = new Map(), pending = new Map(), waiting = [];
  let root, running=0;
  async function inspect(rel, previous) {
    if (!rel.startsWith(PREFIX) || /[\\:\0]/.test(rel) || rel.split('/').includes('..')) return absent;
    try {
      root ||= await fs.realpath(dir);
      const file = await fs.realpath(path.join(root,rel.slice(PREFIX.length)));
      if (!file.startsWith(root+path.sep)) return absent;
      const stat = await fs.stat(file);
      if (!stat.isFile()) return absent;
      const revision = stat.size + '-' + stat.mtimeMs;
      if (revision === previous?.revision) return previous;
      const stats = await readStats(file,stat.size).catch(()=>unknown);
      return {...stats,revision,missing:false,disk_size:stat.size};
    } catch { return absent; }
  }
  function pump() {
    while (running<6 && waiting.length) {
      const {rel,resolve,old} = waiting.shift();
      running++;
      inspect(rel, old).then(value=>{
        cache.delete(rel);
        cache.set(rel, {value, until:Date.now()+30000});
        if (cache.size>10000) cache.delete(cache.keys().next().value);
        resolve(value);
      }).finally(()=>{
        pending.delete(rel);
        running--;
        pump();
      });
    }
  }
  function get(rel, fresh) {
    if (pending.has(rel)) return pending.get(rel);
    const old = cache.get(rel);
    if (old && !fresh && old.until > Date.now()) return old.value;
    const job = new Promise(resolve=>waiting.push({rel,resolve,old:old?.value}));
    pending.set(rel,job);
    pump();
    return job;
  }
  return async function inspectModel(row, fresh=false) {
    const url = String(row.path || '');
    const glb = row.file_type === 'glb' && /\.glb$/i.test(url);
    const decimated = glb && url.endsWith('_dec.glb');
    const original = decimated ? url.slice(0,-8)+'.glb' : null;
    const variants = glb ? lodPaths(url) : null;
    const midPath = variants?.midPath.replaceAll('\\','/');
    const lowPath = variants?.lowPath.replaceAll('\\','/');
    const [current,source,mid,low] = await Promise.all([
      get(url,fresh), original && get(original,fresh),
      midPath && get(midPath,fresh), lowPath && get(lowPath,fresh)
    ]);
    const base = source || current;
    return {
      ...row, ...current, is_decimated:decimated, supports_decimation:glb,
      original_path:original, original_file_name:decimated ? String(row.saved_file_name || '').replace(/_dec\.glb$/,'.glb') : null,
      originalExists:!base.missing, original_faces:base.faces,
      can_decimate:glb && !decimated && !!current.faces,
      can_restore:decimated && !base.missing,
      mid_faces:mid?.faces || null, low_faces:low?.faces || null,
      mid_path:mid?.faces ? midPath : null, low_path:low?.faces ? lowPath : null,
      has_lod:!!(mid?.faces && low?.faces),
      revision:[current,mid,low].map(x=>x?.revision || '0').join('_')
    };
  };
}

module.exports={createInspector, summarize};
