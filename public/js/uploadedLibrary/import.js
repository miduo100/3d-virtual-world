(() => {
  'use strict';
  const library = window.UploadedLibrary ||= {};
  const t = window.adminText;
  const MiB = 1024 * 1024;
  const extension = file => file.name.split('.').pop().toLowerCase();
  const formatSize = n => n >= MiB ? (n / MiB).toFixed(2) + ' MB' : Math.ceil(n / 1024) + ' KB';

  // Inspect small text sections locally without resolving external URLs or textures.
  async function inspect(file) {
    let data = file;
    if (extension(file) === 'glb') {
      const header = new DataView(await file.slice(0, 20).arrayBuffer());
      if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(16, true) !== 0x4e4f534a) return;
      const size = header.getUint32(12, true);
      if (20 + size > file.size) return;
      data = file.slice(20, 20 + size);
    }
    if (data.size > 8 * MiB) return;
    if (extension(file) === 'obj') {
      let faces=0;
      for (const line of (await data.text()).matchAll(/^[ \t]*f[ \t]+([^\r\n#]+)/gm)) {
        faces+=Math.max(0,line[1].trim().split(/\s+/).length-2);
      }
      return {faces};
    }
    const json = JSON.parse(await data.text());
    if (json.asset&&!json.meshes?.length) return {noMesh:true};
    let faces = 0;
    for (const mesh of json.meshes || []) {
      for (const p of mesh.primitives || []) {
        const count = json.accessors?.[p.indices ?? p.attributes?.POSITION]?.count;
        if (!Number.isSafeInteger(count) || count < 0) return;
        if ((p.mode ?? 4) === 4) faces += Math.floor(count / 3);
        else if (p.mode === 5 || p.mode === 6) faces += Math.max(0, count - 2);
      }
    }
    const external = [...(json.buffers || []), ...(json.images || [])].some(v => v.uri && !/^data:/i.test(v.uri));
    return {faces, materials:json.materials?.length || 0, textures:json.textures?.length || 0,
      animated:!!(json.animations?.length || json.skins?.length), external};
  }

  function advice(item) {
    const {info, ext, file} = item;
    if (file.size > 50 * MiB) return t('超过单文件 50 MB 限制', 'Exceeds the 50 MB file limit');
    if (!file.size) return t('空文件', 'Empty file');
    if (item.invalid) return t('不支持此格式', 'Unsupported format');
    if (item.reading) return t('正在读取模型信息…', 'Reading model data…');
    if (info?.noMesh) return t('无网格，请检查导出时是否包含几何体','No mesh. Include geometry when exporting the model.');
    if (info?.external) return t('含外部资源，建议合并为 GLB 再导入', 'External files detected. Pack as GLB first.');
    if (ext !== 'glb') return t('此格式不支持减面', 'Simplification is unavailable for this format');
    if (!info?.faces) return t('暂时无法估算面数', 'Triangle count unavailable');
    if (info.faces < 50000) return t('低于自动减面阈值', 'Below the automatic threshold');
    if (info.animated) return t('带动画或骨骼，建议保留原面数', 'Animated or rigged. Consider keeping the original mesh.');
    return t('面数较高，批量摆放时建议自动减面', 'High detail. Consider simplifying for repeated use.');
  }

  library.createImport = ({onUploaded}) => {
    const input = document.getElementById('model-file-input');
    const name = document.getElementById('upload-model-name');
    const status = document.getElementById('upload-status');
    const radios = document.querySelectorAll('input[name="decimate-mode"]');
    const modal = document.createElement('dialog');
    modal.className = 'uli-modal';
    modal.setAttribute('aria-labelledby', 'uli-title');
    modal.innerHTML = `<header><h2 id="uli-title"></h2><button class="uli-close" type="button">×</button></header>
      <div class="uli-body">
        <button type="button" class="uli-pick">
          <svg width="26" height="26" viewBox="0 0 24 24" stroke-width="1.7" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 16V3m-5 5 5-5 5 5M3 15v4q0 2 2 2h14q2 0 2-2v-4"/>
          </svg>
          <strong></strong><span></span>
        </button>
        <p class="uli-tip"></p>
        <div class="uli-files"></div>
        <label class="uli-name"><strong></strong></label>
        <fieldset><legend></legend><div><label><span></span></label><label><span></span></label></div><p></p></fieldset>
      </div>
      <footer><button type="button" class="uli-cancel"></button><button type="button" class="uli-submit"></button></footer>`;
    const find = s => modal.querySelector(s);
    const pick = find('.uli-pick'), submit = find('.uli-submit'), close = find('.uli-close');
    const cancel = find('.uli-cancel'), list = find('.uli-files'), modes = find('fieldset');
    input.removeAttribute('onchange');
    name.removeAttribute('style');
    name.removeAttribute('data-i18n-placeholder');
    status.removeAttribute('style');
    status.setAttribute('role','status');
    pick.before(input);
    find('.uli-name').append(name);
    radios.forEach((radio,i) => {
      radio.removeAttribute('onchange');
      modes.querySelectorAll('label')[i].prepend(radio);
    });
    find('footer').prepend(status);
    document.body.append(modal);

    let items = [], busy = false;
    function render() {
      const batch = items.length > 1;
      find('.uli-pick strong').textContent = items.length
        ? t('重新选择文件', 'Choose different files') : t('选择文件或拖到这里', 'Choose files or drop them here');
      find('.uli-name strong').textContent = batch ? t('名称前缀（可选）','Name prefix (optional)') : t('模型名称（可选）','Model name (optional)');
      name.placeholder = batch ? t('例如座椅，将依次命名为座椅-1、座椅-2…','For example, Seat becomes Seat-1, Seat-2…')
        : t('留空使用文件名','Use the file name by default');
      pick.disabled = name.disabled = close.disabled = cancel.disabled = modes.disabled = busy;
      modes.hidden = items.length > 0 && !items.some(item => item.ext === 'glb');
      list.hidden = !items.length;
      list.replaceChildren(...items.map(item => {
        const row = document.createElement('div');
        const {file,info} = item;
        row.innerHTML = '<strong></strong><span></span><small></small><p></p>';
        row.classList.toggle('uli-error', item.invalid);
        row.firstChild.textContent = row.title = file.name;
        row.querySelector('span').textContent = formatSize(file.size);
        const meta = row.querySelector('small');
        if (info?.faces) {
          meta.textContent = [info.faces.toLocaleString() + t(' 三角面',' triangles'),
            info.materials!=null && info.materials + t(' 材质',' materials'),
            info.textures!=null && info.textures + t(' 贴图',' textures'),
            info.animated && t('动画或骨骼','Animation or rig')].filter(Boolean).join(' · ');
        } else meta.hidden = true;
        row.lastChild.textContent = advice(item);
        return row;
      }));
      submit.disabled = busy || !items.length || items.some(item => item.invalid || item.reading);
      submit.textContent = busy ? t('导入中…','Importing…') : t('确认导入','Import') + (items.length ? ' (' + items.length + ')' : '');
    }
    function localize() {
      find('h2').textContent = t('导入模型','Import models');
      close.setAttribute('aria-label', t('关闭','Close'));
      cancel.textContent = t('取消','Cancel');
      find('.uli-pick span').textContent = 'GLB · GLTF · OBJ · ZIP   /   ' + t('最多 20 个，每个 ≤ 50 MB','Up to 20 files, 50 MB each');
      find('.uli-tip').textContent = t('带材质的 OBJ 请与 MTL 和贴图一起打包成 ZIP，OBJ 放在根目录。','For textured OBJ, include the OBJ at the ZIP root along with its MTL and textures.');
      find('legend').textContent = t('GLB 减面','GLB simplification');
      find('fieldset label:first-child span').textContent = t('自动减面','Automatic');
      find('fieldset label:last-child span').textContent = t('保留原面数','Keep original mesh');
      find('fieldset p').textContent = t('自动模式在 GLB 达到 5 万三角面时尝试减面。实际效果取决于模型和服务器设置，近看细节可能减少。','Automatic mode tries to simplify GLB meshes at 50,000 triangles or more. Results depend on the mesh and server settings. Close-up detail may decrease.');
      render();
    }

    async function select(files) {
      if (busy || !files.length) return;
      status.textContent = '';
      if (files.length > 20) {
        items = [];
        status.style.color = '#b42318';
        status.textContent = t('每次最多导入 20 个文件','Select up to 20 files at once');
        return render();
      }
      const selection = items = Array.from(files, file => {
        const ext = extension(file);
        const invalid = !file.size || file.size > 50 * MiB || !['glb','gltf','obj','zip'].includes(ext);
        return {file,ext,invalid,reading:!invalid && ['glb','gltf','obj'].includes(ext)};
      });
      render();
      for (const item of selection) {
        if (!item.reading) continue;
        try { item.info = await inspect(item.file); } catch { /* Advisory only. */ }
        if (selection !== items) return;
        item.reading = false;
      }
      render();
    }

    pick.onclick = () => input.click();
    input.onchange = () => { select(input.files); input.value = ''; };
    modal.ondragover = e => { e.preventDefault(); pick.classList.add('uli-over'); };
    modal.ondragleave = e => { if (!modal.contains(e.relatedTarget)) pick.classList.remove('uli-over'); };
    modal.ondrop = e => {
      e.preventDefault();
      e.stopPropagation();
      pick.classList.remove('uli-over');
      select(e.dataTransfer.files);
    };
    modal.onkeydown = e => e.stopPropagation();
    modal.oncancel = e => { if (busy) e.preventDefault(); };
    cancel.onclick = close.onclick = () => modal.close();
    modal.onclose = () => { items = []; name.value = ''; status.textContent = ''; list.replaceChildren(); };
    submit.onclick = async () => {
      if (submit.disabled) return;
      busy = true;
      render();
      let result;
      try {
        // Both picker and drop go through the existing single/batch upload paths.
        result = await window.handleModelUpload({target:{files:items.map(item => item.file)}});
      } finally {
        busy = false;
        render();
      }
      if (!result?.success) return;
      modal.close();
      onUploaded(result);
    };
    return {open(){ localize(); modal.showModal(); }, localize};
  };
})();
