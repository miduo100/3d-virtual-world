// Small entry point. The preview and its renderers only load on the geometry tab.
(() => {
  'use strict';
  const host = document.getElementById('geometry-studio');
  const t = (zh, en) => window.adminText(zh, en);
  const base = '/api/geometry-building/';
  const scripts = new Map();
  let loading, controller;
  const names = {
    jiangnan:['江南','Jiangnan'], european:['欧式','European'], modern:['现代','Modern'],
    future:['未来','Futuristic'], shop:['商铺','Shop'], house:['住宅','House'], tower:['塔楼','Tower'],
    low:['简约','Simple'], standard:['标准','Standard'], high:['精细','Fine'],
    architecture:['建筑','Buildings'], nature:['自然','Nature'], landscape:['景观设施','Landscape'],
    pavilion:['亭子','Pavilion'], square:['四角亭','Square'], hexagon:['六角亭','Hexagonal'], pergola:['花架凉亭','Pergola'],
    tree:['树木','Tree'], shrub:['灌木','Shrub'], flowers:['花卉','Flowers'], grass:['草地','Grass'],
    pine:['松树','Pine'], broadleaf:['阔叶树','Broadleaf'], cherry:['樱花树','Cherry'], maple:['枫树','Maple'],
    round:['球形','Round'], wild:['自然形','Wild'], hedge:['绿篱','Hedge'],
    single:['单株','Single'], cluster:['花丛','Cluster'], bed:['花坛','Flower bed'],
    patch:['草丛','Tuft'], meadow:['花草混合','Meadow'],
    spring:['春','Spring'], summer:['夏','Summer'], autumn:['秋','Autumn'], winter:['冬','Winter'],
    lamp:['路灯','Lamp'], bench:['长椅','Bench'], fence:['围栏','Fence'], rock:['山石','Rocks'],
    classic:['古典','Classic'], wood:['木质','Wood'], stone:['石质','Stone'], metal:['金属','Metal'], iron:['铁艺','Iron'],
    boulder:['单块','Boulder'], rockery:['假山','Rockery'], pile:['石堆','Pile']
  };
  const word = id => Object.hasOwn(names,id) ? t(...names[id]) : id;
  function variantName(kind, value) {
    if(kind==='grass' && value==='wild') return t('野草','Wild grass');
    if(kind==='lamp' && value==='future') return t('科幻','Sci-fi');
    return word(value);
  }

  function templateName(id) {
    const match = /^studio_(jiangnan|european|modern|future)_(shop|house|tower)$/.exec(id);
    if (match) return word(match[1]) + ' · ' + word(match[2]);
    const model = /^studio_(pavilion|tree|shrub|flowers|grass|lamp|bench|fence|rock)_([a-z]+)$/.exec(id);
    if (model) return word(model[1]) + ' · ' + variantName(model[1],model[2]);
    if (!id) return '—';
    const key = 'adminAssets.templates.' + id + '.name';
    const label = window.i18n.t(key);
    return label === key ? id : label;
  }

  async function request(path, body, signal) {
    const opts = body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {};
    const response = await fetch(base + path, {...opts, cache:'no-store', signal});
    if (response.status === 401 || response.status === 403) {
      window.GeometryStudio.onUnauthorized?.();
      throw Error(t('请重新登录后台','Please sign in again'));
    }
    if (response.status === 400) throw Error(t('请检查名称和参数范围','Check the name and parameter limits'));
    if (!response.ok) throw Error(t('请求失败','Request failed') + ' (' + response.status + ')');
    const data = await response.json();
    if (!data.success) throw Error(t('加载失败','Could not load data'));
    return data;
  }

  function script(file) {
    if (scripts.has(file)) return scripts.get(file);
    const promise = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = '/js/' + file + '.js?v=5';
      el.onload = resolve;
      el.onerror = () => {
        el.remove();
        scripts.delete(file);
        reject(Error(t('预览模块加载失败','Could not load preview')));
      };
      document.head.append(el);
    });
    scripts.set(file, promise);
    return promise;
  }

  async function prepare() {
    const [catalog] = await Promise.all([
      request('studio/catalog'), script('geometryStudio/panel'), script('geometryStudio/controller'),
      script('geometryStudio/modelControls'), script('geometryStudio/modelState'),
      script('geometryStudio/previewSoftware'), window.GeometryRenderer || script('geometryRenderer')
    ]);
    await script('geometryStudio/preview');
    return catalog;
  }

  async function init() {
    host.textContent = t('正在加载模型生成器…','Loading model generator…');
    const catalog = await prepare();
    controller = window.GeometryStudio.start(host, catalog);
    window.addEventListener('genesis:locale', controller.localize);
    return controller;
  }

  if (host) window.loadGeometryTemplates = function () {
    if (!loading) loading = init().catch(error => {
      loading = null;
      const retry = document.createElement('button');
      retry.className = 'btn btn-sm';
      retry.textContent = t('重试','Retry');
      retry.onclick = window.loadGeometryTemplates;
      host.replaceChildren(error.message + ' ', retry);
    });
    return loading;
  };

  window.GeometryStudio = {
    t, word, variantName, templateName, request, prepare,
    inspectStandalone(building, components, place) {
      const dialog = document.createElement('dialog');
      const close = document.createElement('button');
      const heading = document.createElement('h3');
      const canvas = document.createElement('div');
      dialog.className = 'gs-dialog';
      if (place) dialog.addEventListener('keydown', e => e.stopPropagation());
      close.className = 'btn btn-sm';
      close.textContent = t('关闭','Close');
      close.onclick = () => dialog.close();
      heading.textContent = building.name;
      dialog.append(close, heading, canvas);
      if (place) {
        const add = document.createElement('button');
        add.textContent = t('加入场景','Add to scene');
        add.onclick = () => { dialog.close(); place(building); };
        dialog.append(add);
      }
      document.body.append(dialog);
      dialog.showModal();
      const view = window.GeometryStudioPreview.mount(canvas);
      dialog.onclose = () => {view.dispose(); dialog.remove();};
      view.show(components);
    },
    async inspect(id) {
      const studio = await window.loadGeometryTemplates();
      if (studio) studio.inspect(id);
    }
  };
})();
