// Shares the editor's scene, selection, loading and transform state.
(function () {
  'use strict';
  const api = window.EditorGeometry = window.EditorGeometry || {};
  const pending = new Map();

  function landingPoint() {
    // Aim slightly below center so the model rises into view. Only terrain
    // participates, never grid helpers, transform handles or other models.
    const terrain = Array.from(terrainGroundMeshes.values());
    for (const mesh of terrain) mesh.updateWorldMatrix(true, false);
    camera.updateWorldMatrix(true, false);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(0, -.18), camera);
    const hit = ray.intersectObjects(terrain, false)[0];
    if (hit) return hit.point;
    // A coordinate jump or a pan can take the camera outside all terrain.
    return controls.target.clone();
  }

  function frame(bounds, mesh) {
    // Preserve the user's viewing direction. A fixed offset loses small flowers
    // and clips large buildings, especially with both editor drawers open.
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const halfFov = THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2;
    const angle = Math.atan(Math.tan(halfFov) * Math.min(1, camera.aspect));
    const distance = Math.max(3, 1.4 * sphere.radius / Math.sin(angle));
    const direction = camera.getWorldDirection(new THREE.Vector3());
    controls.target.copy(sphere.center).add(mesh.position);
    camera.position.copy(controls.target).addScaledVector(direction, -distance);
    if (camera.far < distance + sphere.radius) {
      camera.far = distance + 2 * sphere.radius;
      camera.updateProjectionMatrix();
    }
    controls.update();
  }

  function mount(data, real, bounds) {
    // A concurrent world refresh may already have included the new row.
    let object = findEditorObject(data.id);
    if (!object) {
      const mesh = createMeshFromObject(data);
      // Keep the same near/far representation as loadGeometryBuilding. The
      // validated geometry is ready now, so no second download is scheduled.
      Object.assign(mesh.userData, {
        objectId:data.id, pendingGeometry:null, _rangePlaceholder:true,
        _showReal:true, _phEls:mesh.children.slice(), _realMesh:real
      });
      for (const placeholder of mesh.children) placeholder.visible = false;
      mesh.add(real);
      applyRenderFlagsToMesh(mesh, data);
      if (window.WorldObjectGroups) window.WorldObjectGroups.attachObject(mesh, data);
      else scene.add(mesh);
      object = { id:data.id, data, mesh, loaded:true };
      worldObjects.unshift(object);
      updateObjectList();
    }
    frame(bounds, object.mesh);
    selectObject(object, false);
    setEditMode('select');
    updateStats();
  }

  async function add(row, id) {
    const {t, request} = window.GeometryStudio;
    let real, placed;
    try {
      if (!scene || !camera || !controls || !transformControls) {
        throw Error(t('场景尚未就绪，请稍后重试', 'Wait for the scene to load'));
      }
      const point = landingPoint();
      const geometry = row.geometry_data || row.geometryData ||
        (await request(id)).building.geometry_data;
      if (Array.isArray(geometry?.components) && geometry.components.length) {
        real = window.GeometryRenderer.renderFromComponents(geometry.components, THREE);
      }
      const bounds = real && new THREE.Box3().setFromObject(real, true);
      if (!bounds || bounds.isEmpty() || !Number.isFinite(bounds.getSize(new THREE.Vector3()).length())) {
        throw Error(t('该记录没有可放置的几何部件', 'This model has no usable geometry'));
      }
      // Legacy models may have their origin at mid-height.
      point.y -= bounds.min.y;
      if (!point.toArray().every(Number.isFinite)) throw Error(t('放置坐标无效', 'Invalid placement'));
      const result = await request(id + '/place', { x:point.x, y:point.y, z:point.z });
      placed = result.worldObject;
      mount(placed, real, bounds);
      showNotification(t('已加入场景并保存', 'Added to scene and saved') + ' · ' + placed.name, 'success');
    } catch (error) {
      // A client-side rendering error after a confirmed write must never
      // trigger another POST or be presented as an unsuccessful placement.
      if (placed) {
        console.error('[EditorGeometry] Could not display saved object', placed.id, error);
        showNotification(t('已保存到场景，请刷新场景查看', 'Saved. Refresh the scene to view it.') + ' #' + placed.id, 'warning');
      } else {
        showNotification(t('未能加入场景', 'Could not add to scene') + ' · ' + error.message, 'error');
      }
    } finally {
      if (real && !real.parent) disposeObject3D(real);
    }
    return placed || null;
  }

  api.place = row => {
    const id = String(row?.id);
    if (!/^[1-9]\d*$/.test(id)) return Promise.resolve(null);
    if (!pending.has(id)) pending.set(id, add(row, id).finally(() => pending.delete(id)));
    return pending.get(id);
  };
})();
