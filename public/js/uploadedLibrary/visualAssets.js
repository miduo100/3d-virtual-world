// Standalone preview assets. Never mutate or release the world's live model cache.
(() => {
  'use strict';
  const api = window.UploadedLibrary ||= {};
  let draco;

  function modelURL(path) {
    const url = new URL(path, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/models/')) throw Error('Not a local model');
    return url.href;
  }

  function release(root) {
    if (!root) return;
    root.removeFromParent();
    const resources = new Set();
    root.traverse(node => {
      if (node.geometry) resources.add(node.geometry);
      if (node.skeleton) resources.add(node.skeleton);
      for (const material of [].concat(node.material || [])) {
        if (!material || resources.has(material)) continue;
        resources.add(material);
        for (const slot of Object.values(material)) if (slot?.isTexture) resources.add(slot);
      }
    });
    for (const item of resources) item.dispose();
  }

  async function load(path, signal, online=false) {
    if (online && !/^https:\/\/polyfork\.dev\/cdn\/[a-z0-9-]+\.glb$/i.test(path)) throw Error('Invalid online asset');
    const T = window.THREE, url = online ? path : modelURL(path);
    const folder = new URL('.', url).href;
    const manager = new T.LoadingManager();
    manager.setURLModifier(raw => {
      if (/^(data|blob):/i.test(raw)) return raw;
      if (online) throw Error('External references are not supported in online GLB previews');
      return modelURL(raw);
    });
    const fail = () => manager.abort?.();
    signal.addEventListener('abort', fail, {once:true});
    try {
      const response = await fetch(url, online ? {signal,credentials:'omit',referrerPolicy:'no-referrer'} : {signal});
      if (!response.ok) throw Error('Model HTTP ' + response.status);
      let root;
      if (/\.obj$/i.test(new URL(url).pathname)) {
        const obj = new T.OBJLoader(manager);
        const source = await response.text();
        const mtlFile = source.match(/^mtllib\s+(.+?)\s*$/mi)?.[1] || 'material.mtl';
        // The MTL parser requests maps only after OBJ references the material.
        // Wait for those textures before taking the one-shot thumbnail.
        let textures;
        try {
          const mtl = await new T.MTLLoader(manager).setResourcePath(folder)
            .loadAsync(modelURL(new URL(mtlFile, folder)));
          obj.setMaterials(mtl);
          manager.onStart = () => {
            textures = new Promise(resolve => { manager.onLoad = resolve; });
          };
        } catch { signal.throwIfAborted(); }
        root = obj.parse(source);
        if (textures) await textures;
      } else {
        const data = await response.arrayBuffer();
        await window.ensureMeshoptReady?.();
        signal.throwIfAborted();
        const loader = new T.GLTFLoader(manager);
        window.setupMeshoptLoader?.(loader);
        draco ||= new T.DRACOLoader().setDecoderPath('/js/libs/draco/').setWorkerLimit(1);
        loader.setDRACOLoader(draco);
        const gltf = await loader.parseAsync(data, folder);
        root = gltf.scene || gltf.scenes[0];
      }
      if (signal.aborted) release(root);
      signal.throwIfAborted();
      return root;
    } finally { signal.removeEventListener('abort', fail); }
  }

  // One compressed image per model ID. Replacing/optimizing a file invalidates the old image.
  const recent = new Map();
  let opening;
  function database() {
    return opening ||= new Promise(resolve => {
      if (!window.indexedDB) return resolve(null);
      const req = indexedDB.open('world-editor-model-previews', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('cards');
      req.onsuccess = () => resolve(req.result);
      req.onerror = req.onblocked = () => resolve(null);
    });
  }
  async function access(id, value) {
    try {
      const db = await database();
      if (!db) return;
      return await new Promise(resolve => {
        const store = db.transaction('cards', value ? 'readwrite' : 'readonly').objectStore('cards');
        const req = value ? store.put(value, id) : store.get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      });
    } catch { /* Private browsing or quota limits: keep the small memory cache. */ }
  }
  async function image(row, src) {
    const id = String(row.id);
    const version = [2, row.path, row.revision || row.updated_at, row.disk_size || row.file_size].join('|');
    const value = src ? {src, version} : recent.get(id) || await access(id);
    if (value?.version !== version) return;
    recent.delete(id);
    recent.set(id, value);
    if (recent.size > 48) recent.delete(recent.keys().next().value);
    if (src) void access(id, value);
    return value.src;
  }
  api.visualAssets = {load, release, image};
})();
