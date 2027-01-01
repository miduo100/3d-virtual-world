(function(){
  'use strict';
  const {t,word,variantName}=window.GeometryStudio;
  const paths={
    shop:'M4 11v12h20V11M2 11l3-7h18l3 7q-2 4-6 0-3 4-6 0-3 4-6 0-4 4-6 0ZM11 23v-7h6v7M9 4l-1 7m11-7 1 7M14 4v7',
    house:'M2 13L14 3l12 10M5 11v13h18V11M11 24v-8h6v8M19 7V4h3v6',
    tower:'M3 24h22M7 24V10h14v14M6 10 14 3l8 7zM11 24v-5h6v5M11 14v1m6-1v1',
    pavilion:'M2 11q8 0 12-7 4 7 12 7l-2 2H4zM6 13v10m16-10v10M3 23h22M9 13v10m10-10v10M14 4V2',
    tree:'M14 25V13m0 4-4-4m4 2 4-4M9 19a6 6 0 0 1-2-11 7.2 7.2 0 0 1 14 0 6 6 0 0 1-2 11M9 25h10',
    shrub:'M6 22a5 5 0 0 1-1-10 5 5 0 0 1 9-3 6 6 0 0 1 9 5 4 4 0 0 1 0 8zM14 22v-8m0 5 4-3m-7 2 3 3',
    flowers:'M14 25V14m0 9q0-6 8-6-1 6-8 6Zm0 1q0-6-8-6 1 6 8 6ZM11 7a3 3 0 0 1 6 0 3 3 0 0 1 2 6 3 3 0 0 1-5 2 3 3 0 0 1-5-2 3 3 0 0 1 2-6ZM12.5 10a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0',
    grass:'M3 23h22M8 23Q7 16 2 13q5 0 9 5Q11 8 7 5q7 3 8 11 2-8 9-11-5 6-5 13 3-4 7-4-5 4-5 9',
    lamp:'M14 25V14M10 25h8M9 6h10l-1 8h-8L9 6Zm-2 0 7-4 7 4M14 8v3M4 10H2m24 0h-2',
    bench:'M4 6h20v7H4zM2 16h24v3H2zM6 19v5m16-5v5M7 13v3m14-3v3M4 9.5h20',
    fence:'M4 24V7l2-3 2 3v17m4 0V7l2-3 2 3v17m4 0V7l2-3 2 3v17M8 11h4m4 0h4M8 18h4m4 0h4',
    rock:'M2 20 8 8l9-3 6 6 3 10-14 2-10-3ZM8 8l5 5-1 10M13 13l10-2M17 5l-4 8'
  };
  const labels={
    floors:['层数','Floors'], bays:['开间','Bays'], depth:['进深','Depth'], height:['高度','Height'],
    length:['长度','Length'], spread:['宽度','Width'], density:['密度','Density'], thickness:['树干粗细','Trunk'], heads:['灯头数','Lights']
  };
  const spread={tree:['冠幅','Crown'],shrub:['冠幅','Spread'],flowers:['范围','Spread'],grass:['范围','Spread'],pavilion:['面宽','Width']};
  const paletteNames={
    jiangnan:['Pine','Clay','Slate','Plum'], european:['Brick','Harbor','Sage','Lavender'],
    modern:['Oak','Cream','Mist','Cool gray'], future:['Ice','Amethyst','Amber','Aurora']
  };
  function choices(key,options,kind){
    return `<div class="gs-pick gs-${key}">${options.map(id=>{
      const icon=key==='kind'?`<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[id]}"/></svg>`:'';
      return `<button type="button" data-key="${key}" data-value="${id}">${icon}${key==='variant'?variantName(kind,id):word(id)}</button>`;
    }).join('')}</div>`;
  }
  const field=(label,control)=>`<div class="gs-field"><span>${label}</span>${control}</div>`;
  function options(kind,spec){
    const variantLabel=kind==='tree'?t('树种','Species'):['bench','fence'].includes(kind)?t('材质','Material'):t('款式','Form');
    const rows=[];
    if(spec.styles)rows.push(field(t('风格','Style'),choices('style',spec.styles)));
    if(spec.variants)rows.push(field(variantLabel,choices('variant',spec.variants,kind)));
    if(spec.seasons)rows.push(field(t('季节','Season'),choices('season',spec.seasons)));
    rows.push(`<div class="gs-dimensions">${Object.entries(spec.ranges).map(([key,r])=>{
      const label=t(...(key==='spread'&&spread[kind]||labels[key]));
      return `<label class="gs-range">${label}<input type="range" aria-label="${label}" name="${key}" min="${r.min}" max="${r.max}" step="${r.step}"><output data-output="${key}"></output></label>`;
    }).join('')}</div>`);
    return rows.join('');
  }
  function swatches(host,catalog,p) {
    const strip=host.querySelector('.gs-swatches');
    const key=p.style||[p.kind,p.variant,p.season||''].join('/');
    if(strip.dataset.key===key)return;
    strip.dataset.key=key;
    const colors=p.style?catalog.palettes[p.style].map(c=>[c.wall,c.roof,c.timber,c.accent]):catalog.swatches[key];
    strip.innerHTML=colors.map((row,i)=>{
      const title=p.style?t(catalog.palettes[p.style][i].name,paletteNames[p.style][i]):t('配色 ','Palette ')+(i+1);
      return `<button type="button" data-key="palette" data-value="${i}" aria-label="${title}" title="${title}">${row.map(hex=>`<i style="background:${hex}"></i>`).join('')}</button>`;
    }).join('');
  }
  function update(host,catalog,state) {
    const {category,kind,params:p}=state;
    const types=host.querySelector('.gs-types'), fields=host.querySelector('.gs-properties');
    if (types.dataset.category!==category){
      types.innerHTML=choices('kind',catalog.groups[category]);
      types.dataset.category=category;
    }
    if(fields.dataset.kind!==kind){
      fields.innerHTML=options(kind,catalog.models[kind]);
      fields.dataset.kind=kind;
    }
    for (const el of fields.querySelectorAll('output')){
      const key=el.dataset.output;
      el.closest('label').hidden=(key==='density'&&['single','boulder'].includes(p.variant))||(key==='spread'&&p.variant==='single');
      el.textContent=p[key]+(['depth','spread','length','height'].includes(key)?' m':'');
    }
    swatches(host,catalog,p);
  }
  window.GeometryStudio.controls={choices,update};
})();
