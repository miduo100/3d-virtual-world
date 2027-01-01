(() => {
  'use strict';
  const api=window.UploadedLibrary ||= {};
  const t=(cn,en)=>window.adminText(cn,en);
  const paths={
    cube:'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5v4',
    plus:'M5 12h14M12 5v14', close:'M6 6l12 12M18 6 6 18',
    search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM15 15l6 6',
    reload:'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
    more:'M5 12h.2M12 12h.2M19 12h.2',
    grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    list:'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
    left:'M15 6l-6 6 6 6',right:'M9 6l6 6-6 6',
    sort:'M5 3v18m-3-3 3 3 3-3M10 6h12M10 12h9M10 18h6',
    filter:'M3 5h18l-7 8v5l-4 2v-7z',
    triangle:'M11 3 2 19h20L11 3ZM2 19l12-5-3-11m3 11 8 5',
    copy:'M8 8h12v12H8zM4 15V4h11',
    focus:'M9 4H4v5M15 4h5v5m0 6v5h-5M9 20H4v-5',
    down:'M6 9l6 6 6-6'
  };
  function icon(name) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',paths[name]);
    svg.append(path);
    return svg;
  }
  function el(type,cls='',content='') {
    const node=document.createElement(type);
    if(cls)node.className='ul-'+cls;
    if(content)node.textContent=content;
    return node;
  }
  function button(cls,title,glyph,text,action) {
    const b=el('button',cls);
    b.type='button';
    b.title=title;
    b.setAttribute('aria-label',title);
    if(glyph)b.append(icon(glyph));
    if(text)b.append(text);
    if(action)b.onclick=action;
    return b;
  }
  const categories={
    all:['全部','All'],building:['建筑','Buildings'],furniture:['家具','Furniture'],
    plant:['植物','Plants'],character:['人物','People'],other:['其他','Other']
  };
  const states={
    all:['全部状态','All states'],light:['轻量','Light'],lod:['已有 LOD','Has LOD'],
    heavy:['注意性能','High detail'],optimize:['建议优化','Optimize'],
    decimated:['已减面','Simplified'],unknown:['待检测','Unrated'],
    unsupported:['不支持减面','Unsupported'],missing:['文件缺失','Missing'],empty:['无网格','No mesh']
  };
  const sorts={recent:['最新上传','Newest'],name:['名称顺序','Name'],faces:['面数从高到低','Most triangles'],usage:['使用最多','Most placed']};
  const title=r=>r.display_name || r.file_name || '#'+r.id;
  const format=r=>(r.file_type==='zip'?'OBJ':r.file_type||'').toUpperCase();
  const faces=n=>n>0 ? n.toLocaleString('en-US')+t(' 面',' tris') : t('面数未知','Unknown');
  const bytes=n=>!n?'—':n>=1048576?(n/1048576).toFixed(2)+' MB':Math.ceil(n/1024)+' KB';
  function stateOf(r){return r.missing?'missing':r.performance}
  function badge(row){
    const state=stateOf(row);
    const mark=el('span','status',t(...states[state]));
    mark.dataset.state=state;
    return mark;
  }
  function advice(r) {
    const reason={
      missing:['登记路径下找不到文件，请先检查文件或重新导入。','File missing. Check the path or re-import.'],
      empty:['文件中没有可显示的网格。请检查导出时是否包含模型几何体。','No meshes found. Include geometry when exporting the model.'],
      unknown:['未读取到有效面数，暂不建议减面。','Triangle count unavailable. Inspect the source before simplifying.'],
      light:['低于 5 万面，通常可以保留当前细节。','Below 50,000 triangles. Keeping the current detail is usually fine.'],
      lod:['已有中模和低模，建议保留近景细节，先观察实际场景的流畅度。','Mid and low detail files exist. Keep the close-up detail and check scene performance first.'],
      heavy:['达到 5 万面。近看可保留细节，大量摆放前建议先测试性能。','At least 50,000 triangles. Check performance before placing many copies.'],
      optimize:['面数较高，已有多个场景引用，且缺少完整的中低模，建议评估减面。','High detail, multiple placements and incomplete LOD files. Consider simplifying.'],
      decimated:['当前使用减面版，需近距离展示时可对照原版面数。','Using a simplified file. Compare the original for close-up use.']
    };
    const lines=[t(...reason[stateOf(r)])];
    if(!r.missing){
      if(r.animations||r.skins)lines.push(t('含动画或骨骼，优化前请检查动作和蒙皮。','Check animation and skinning before simplifying.'));
      if(!r.supports_decimation)lines.push(t('当前仅 GLB 支持减面。','Simplification is only available for GLB.'));
      if(r.is_decimated&&!r.can_restore)lines.push(t('未找到原文件，暂时无法还原。','The original file is missing. Restore unavailable.'));
    }
    return lines.join(' ');
  }
  api.ui={t,icon,el,button,title,format,faces,bytes,categories,states,sorts,badge,advice};
})();
