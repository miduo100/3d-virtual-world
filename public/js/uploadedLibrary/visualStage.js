// One transparent renderer for every card and the on-demand detail preview.
// Each draw is copied to a bitmap immediately. There is no permanent animation loop.
(() => {
  'use strict';
  const api = window.UploadedLibrary ||= {};
  let studio;

  function lighting(T, scene) {
    // Broad softboxes also light polished metals that would otherwise appear black.
    const env = document.createElement('canvas');
    env.width = 256; env.height = 128;
    const ctx = env.getContext('2d');
    const gradient = ctx.createLinearGradient(0,0,0,128);
    gradient.addColorStop(0,'#f3f7ff');
    gradient.addColorStop(.52,'#7e90a7');
    gradient.addColorStop(.6,'#343d4e');
    gradient.addColorStop(1,'#ced3da');
    ctx.fillStyle = gradient;
    ctx.fillRect(0,0,256,128);
    ctx.fillStyle = 'white';
    for (const x of [12, 79, 155, 208]) ctx.fillRect(x,28,26,44);
    scene.environment = new T.CanvasTexture(env);
    scene.environment.mapping = T.EquirectangularReflectionMapping;
    scene.environment.colorSpace = T.SRGBColorSpace;
    const sun = new T.DirectionalLight(0xfff2de, 2.15);
    sun.position.set(-3,5,4);
    const rim = new T.DirectionalLight(0xc7ddff, 1.7);
    rim.position.set(2,4,-5);
    scene.add(sun, rim, new T.HemisphereLight(0xf9fcff,0xc7bfad,1.05));

    const mask = document.createElement('canvas');
    mask.width = mask.height = 128;
    const shade = mask.getContext('2d');
    const radial = shade.createRadialGradient(64,64,0,64,64,64);
    radial.addColorStop(0,'rgba(32,54,82,.32)');
    radial.addColorStop(.55,'rgba(32,54,82,.14)');
    radial.addColorStop(1,'rgba(32,54,82,0)');
    shade.fillStyle = radial;
    shade.fillRect(0,0,128,128);
    const map = new T.CanvasTexture(mask);
    map.colorSpace = T.SRGBColorSpace;
    const floor = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({
      map, transparent:true, depthWrite:false, toneMapped:false
    }));
    floor.rotation.x = -Math.PI/2;
    scene.add(floor);
    return floor;
  }

  function create(T) {
    const renderer = new T.WebGLRenderer({antialias:true,alpha:true});
    // Compress bright highlights so pale finishes remain visible on the card.
    renderer.toneMapping = T.NeutralToneMapping ?? T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = .88;
    renderer.setClearColor(0,0);
    const scene = new T.Scene();
    const floor = lighting(T,scene);
    const camera = new T.OrthographicCamera();
    renderer.domElement.addEventListener('webglcontextlost', () => {
      renderer.dispose();
      studio = null;
    });
    function draw(model, width, height, yaw, pitch, zoom) {
      const {root,size,center,extent} = model;
      if (renderer.domElement.width !== width || renderer.domElement.height !== height) {
        renderer.setSize(width,height,false);
      }
      const x = Math.abs(Math.sin(yaw)), z = Math.abs(Math.cos(yaw));
      const projectedX = size.x*z + size.z*x;
      const projectedZ = size.z*z + size.x*x;
      const projectedY = size.y*Math.cos(pitch) + projectedZ*Math.abs(Math.sin(pitch));
      const half = Math.max(projectedX*height/width,projectedY,extent*.1) / (1.68*zoom);
      camera.right = half*width/height;
      camera.left = -camera.right;
      camera.top = half*.97;
      camera.bottom = -half*1.03;
      camera.near = extent*.01;
      camera.far = extent*5;
      camera.position.setFromSphericalCoords(extent*2, Math.PI/2-pitch, yaw).add(center);
      camera.lookAt(center);
      camera.updateProjectionMatrix();
      floor.visible = pitch > .02;
      floor.position.copy(center);
      floor.position.y -= size.y/2+extent*.0001;
      floor.scale.set(Math.max(size.x,extent*.17)*1.45,Math.max(size.z,extent*.17)*1.45,1);
      scene.add(root);
      try { renderer.render(scene,camera); }
      finally { scene.remove(root); }
      return renderer.domElement;
    }
    return {draw, clear:()=>renderer.renderLists.dispose()};
  }

  function frame(root) {
    const T = window.THREE;
    root.traverse(o => { if (o.isLight) o.visible = false; });
    const bounds = new T.Box3().setFromObject(root);
    const center = bounds.getCenter(new T.Vector3()), size = bounds.getSize(new T.Vector3());
    const extent = size.length();
    if (!(extent>0) || !Number.isFinite(extent)) throw Error('Invalid model bounds');
    return {root,center,size,extent};
  }
  function draw(model, width, height, yaw=.52, pitch=.32, zoom=1) {
    studio ||= create(window.THREE);
    return studio.draw(model,width,height,yaw,pitch,zoom);
  }
  function release(root) {
    studio?.clear();
    api.visualAssets.release(root);
  }
  api.visualStage = {frame, draw, release};
})();
