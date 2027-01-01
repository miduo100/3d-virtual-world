(() => {
  'use strict';
  const api=window.OnlineShelf ||= {};
  const {t,el,icon,button,faces,bytes}=window.UploadedLibrary.ui;
  const types={building:['建筑','Building'],prop:['道具','Prop'],vehicle:['载具','Vehicle'],character:['角色','Character']};
  api.openDetail=({item,local,run,remoteOnly})=>{
    const dialog=el('dialog','detail');
    dialog.classList.add('od-detail');
    const title=el('h2','',item.title),header=el('header');
    title.title=item.title;
    title.id='od-title';
    dialog.setAttribute('aria-labelledby',title.id);
    header.append(icon('cube'),title,button('close',t('关闭','Close'),'close','',()=>dialog.close()));
    const body=el('div','detail-body');
    const stage=el('div','stage'),preview=el('div','preview'),help=el('span','help');
    let visuals,rev=0;
    const tabs=el('div','variants');
    const picture=button('variant',t('效果图','Image'),'',t('效果图','Image'),showImage);
    const model=button('variant',t('3D 预览','3D preview'),'',t('3D 预览','3D preview'),showModel);
    tabs.append(picture,model);
    stage.append(preview,help,tabs);
    function switchTo(live){
      picture.setAttribute('aria-pressed',!live);
      model.setAttribute('aria-pressed',live);
      return ++rev;
    }
    function showImage(){
      const token=switchTo(false);
      visuals?.closePreview();
      help.textContent=t('仅查看图片，切换到 3D 可旋转查看','Select 3D for an interactive view');
      const img=new Image();
      img.alt=item.title;img.referrerPolicy='no-referrer';
      function failed(){
        if(token===rev)preview.textContent=t('图片不可用，可切换到 3D 预览','Image unavailable. Try the 3D preview.');
      }
      img.onerror=failed;
      if(!/^https:\/\//i.test(item.thumb))return failed();
      img.src=item.thumb;
      preview.replaceChildren(img);
    }
    async function showModel(){
      const token=switchTo(true);
      help.textContent=t('仅加载预览，不保存到模型库','Preview only. No library changes.');
      preview.textContent=t('正在加载模型…','Loading model…');
      try{
        await window.UploadedLibrary.loadUI(true);
        if(token!==rev||!dialog.open)return;
        visuals ||= window.UploadedLibrary.createVisuals();
        const ok=await visuals.preview(preview,{online:!local,path:local?.path||item.url});
        if(token!==rev)return;
        if(!ok)throw Error();
        help.textContent=t('拖动旋转 · 滚轮缩放 · 双击复位','Drag to rotate · Scroll to zoom · Double-click to reset');
      }catch{
        if(token===rev){
          preview.textContent=t('暂时无法预览，可重试或查看效果图。','Preview unavailable. Retry or view the image.');
          help.textContent='';
        }
      }
    }
    const facts=el('section','facts'),table=el('dl');
    const badge=el('span','status',local?(local.is_decimated?t('已入库 · 减面版','Saved · Simplified'):t('已入库','Saved')):t('在线资源','Online'));
    badge.dataset.state=local?'light':'lod';
    const advice=remoteOnly?t('当前使用远程链接。场景加载时需访问资源网站。','Remote mode is active. Loading the scene requires access to the provider.'):
      local?t('加入时复用模型库中的文件。','Placement reuses the local file.'):
      t('仅入库可先收藏模型。选择「入库并加入」会同时放入当前场景。','Save to the library for later, or save and place in the scene.');
    facts.append(badge,el('p','advice',advice));
    const field=(k,v)=>table.append(el('dt','',k),el('dd','',v));
    field(t('来源','Source'),'Polyfork.dev');
    field(t('分类','Category'),t(...(types[item.cls]||['其他','Other'])));
    field(t('源模型三角面','Source triangles'),faces(item.tris));
    field(t('尺寸','Dimensions'),api.ui.fmtSize(item.size)||'—');
    field(t('骨骼','Rig'),item.hasRig?t('有','Yes'):t('无','No'));
    if(local)field(t('本地文件','Local file'),bytes(local.file_size));
    facts.append(table);
    const note=el('p','advice',item.tris>=50000?t('面数较高，批量放置前建议检查性能。','Check performance before placing many copies.'):
      item.tris>0?t('低于 5 万面，通常可以保留原有细节。','Below 50,000 triangles. Keeping the current detail is usually fine.'):
      t('数据源未提供有效的面数。','No triangle count reported.'));
    facts.append(note);
    const footer=el('footer');
    function action(kind,label,primary=false){
      return button(primary?'primary':'option',label,primary?'plus':'',label,()=>{
        dialog.close();
        Promise.resolve(run(kind)).catch(e=>window.showNotification(e.message,'error'));
      });
    }
    const add=action('add',local?t('加入场景','Add to scene'):t('入库并加入','Save and place'),!remoteOnly);
    const remote=action('remote',t('远程加入','Place via link'),remoteOnly);
    if(!local)footer.append(action('save',t('仅入库','Save to library')));
    footer.append(...(remoteOnly?[add,remote]:[remote,add]));
    body.append(stage,facts);
    dialog.append(header,body,footer);
    dialog.onkeydown=e=>e.stopPropagation();
    dialog.onclose=()=>{rev++;visuals?.closePreview();dialog.remove()};
    document.body.append(dialog);
    dialog.showModal();
    if(item.thumb)showImage();else showModel();
  };
})();
