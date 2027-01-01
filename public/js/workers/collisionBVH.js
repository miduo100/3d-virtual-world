/**
 * 胶囊碰撞的静态几何 BVH。只接收副本，不接触渲染缓冲或模型变换。
 * 与页面使用同一版本的 Three / MeshBVH，间接索引保留原三角形顺序。
 */
'use strict';
importScripts('/js/lib/three.min.js', '/js/lib/three-mesh-bvh.min.js');

self.onmessage = function (event) {
  var task = event.data;
  try {
    var geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(task.positions, 3));
    if (task.index) geom.setIndex(new THREE.BufferAttribute(task.index, 1));
    geom.groups = task.groups;
    geom.drawRange = task.drawRange;
    var BVH = self.__MESH_BVH_LIB__.MeshBVH;
    var tree = new BVH(geom, { indirect: true, setBoundingBox: false });
    var data = BVH.serialize(tree, { cloneBuffers: false });
    data.index = null; // 页面已有原索引，仅回传树节点和三角面映射。
    self.postMessage({ id: task.id, data: data }, data.roots.concat(data.indirectBuffer.buffer));
  } catch (err) {
    self.postMessage({ id: task.id, error: String(err && err.message || err) });
  }
};
