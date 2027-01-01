(function () {
  'use strict';
  const {t, templateName} = window.GeometryStudio;
  const glyphs = {
    studio:'M2 8 14 2l12 6v12l-12 6-12-6zM2 8l12 6 12-6M14 14v12M8 5l12 6v5',
    mix:'M3 7h3c6 0 9 14 15 14h4m-5-5 5 5-5 5M3 21h3q3 0 5-4m5-7q2-3 5-3h4m-5-5 5 5-5 5',
    grid:'M3 3h9v9H3zM16 3h9v9h-9zM3 16h9v9H3zM16 16h9v9h-9z',
    home:'M4 11a10 10 0 1 1 0 7M4 4v7h7',
    down:'M14 4v19M6 15l8 8 8-8',
    palette:'M14 3a11 11 0 1 0 0 22c5 0-3-8 4-8h3c7 0 4-14-7-14ZM8 11h1m3-3h1m4 1h1m2 4h1'
  };
  const icon = key => `<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${glyphs[key]}"/></svg>`;
  const action = (name, label, glyph='') => `<button type="button" data-do="${name}">${glyph?icon(glyph):''}${label}</button>`;

  function layout(catalog, canPlace=false) {
    const {choices} = window.GeometryStudio.controls;
    return `<div class="gs-header">
      <h2>${icon('studio')}${t('程序化模型生成器','Model generator')}</h2>
      <div class="gs-modes">${action('new',t('程序生成','Procedural'))}
        ${action('legacy',t('基础模板','Templates')+' · '+catalog.templates.length)}</div>
      ${action('library',t('已保存','Saved'),'down')}
    </div>
    <div class="gs-grid">
      <div class="gs-left">
        <div class="gs-stage">
          <div class="gs-model"></div>
          <div class="gs-info"><strong></strong><span></span></div>
          ${action('home',t('复位视角','Reset view'),'home')}
          <div class="gs-help">${t('拖动旋转 · 滚轮或双指缩放','Drag to rotate · Scroll or pinch to zoom')}</div>
          <div class="gs-status" role="status" hidden></div>
        </div>
        <div class="gs-actions">
          ${action('shuffle',t('换造型','Shuffle'),'mix')}
          ${action('color',t('只换配色','Recolor'),'palette')}
          ${action('batch',t('生成 10 款','10 variations'),'grid')}
        </div>
        <div class="gs-note" hidden>${t('点选一款查看参数，保存时只会加入选中的模型。','Select a variation to inspect it. Only the selected model is saved.')}</div>
        <div class="gs-variants" hidden></div>
      </div>
      <form class="gs-settings">
        <div class="gs-designed">
          ${choices('category',Object.keys(catalog.groups))}
          <div class="gs-types"></div>
          <div class="gs-properties"></div>
          <div class="gs-field"><span>${t('细节','Detail')}</span>${choices('detail',['low','standard','high'])}</div>
          <div class="gs-field"><span>${t('配色','Palette')}</span><div class="gs-pick gs-swatches"></div></div>
          <label class="gs-field"><span>${t('种子','Seed')}</span><input name="seed" type="number" min="1" max="2147483647" required></label>
        </div>
        <div class="gs-classic" hidden>
          <div class="gs-templates"></div>
          <div class="gs-box">${['width','height','depth'].map((id,i)=>`<label>${[t('宽','Width'),t('高','Height'),t('深','Depth')][i]} (m)
            <input name="box-${id}" required type="number" min=".01" max="1000" step=".01"></label>`).join('')}</div>
        </div>
        <div class="gs-save">
          <label>${t('模型名称','Model name')}<input name="title" type="text" maxlength="100" autocomplete="off"></label>
          <button type="submit" data-do="save">${t('保存到模型库','Save to library')}</button>
          ${canPlace?'<button type="submit" data-do="place" disabled></button>':''}
        </div>
      </form>
    </div>`;
  }

  function update(host,catalog,state) {
    const {params, classic, box} = state;
    const set = (sel, val) => {host.querySelector(sel).hidden=!val};
    set('.gs-designed',!classic);
    set('.gs-classic',classic);
    set('.gs-box',classic==='box_primitive');
    set('[data-do="color"]',!classic);
    set('[data-do="batch"]',!classic);
    set('[data-do="shuffle"]',!classic || classic==='forest');
    set('.gs-actions',!classic || classic==='forest');
    for (const el of host.querySelectorAll('.gs-modes button')) el.setAttribute('aria-pressed', (el.dataset.do==='legacy')===!!classic);
    if(!classic) window.GeometryStudio.controls.update(host,catalog,state);
    for (const input of host.querySelectorAll('.gs-settings input')) {
      const key=input.name;
      if (key==='title') continue;
      const isBox=key.startsWith('box-');
      input.disabled=isBox ? classic!=='box_primitive' : !!classic;
      const value=isBox ? box[key.slice(4)] : params[key];
      if(input.valueAsNumber!==value) input.value=value;
    }
    const templates=host.querySelector('.gs-templates');
    if(classic&&!templates.childElementCount){
      for(const item of catalog.templates){
        const b=document.createElement('button');
        b.type='button';
        b.dataset.key='classic';
        b.dataset.value=item.id;
        b.textContent=templateName(item.id);
        templates.append(b);
      }
    }
    for (const b of host.querySelectorAll('[data-key]')) {
      const key=b.dataset.key;
      const selected=key==='classic'||key==='category'||key==='kind'?state[key]:params[key];
      b.setAttribute('aria-pressed',String(selected)===b.dataset.value);
    }
  }
  window.GeometryStudio.panel={layout,update};
})();
