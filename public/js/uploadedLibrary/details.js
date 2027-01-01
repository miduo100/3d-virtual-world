(() => {
  'use strict';
  const api=window.UploadedLibrary ||= {};
  api.createDetails=({visuals,refresh,add})=>{
    const {t,el,icon,button,title,format,faces,bytes,categories,badge,advice}=api.ui;
    const dialog=el('dialog','detail'), menu=el('div','menu');
    menu.setAttribute('popover','auto');
    document.body.append(dialog,menu);
    let busy=false;
    for (const node of [menu,dialog]) node.addEventListener('keydown',e=>e.stopPropagation());
    dialog.onclose=()=>{
      visuals.closePreview();
      dialog.replaceChildren();
    };
    const label=action=>t(...{
      decimate:['模型减面','Simplify'],restore:['还原原版','Restore original'],
      rename:['重命名','Rename'],remove:['删除模型','Delete model']
    }[action]);
    function confirmation(r,action) {
      const name=title(r),count=r.usage_count;
      if(action==='remove')return t(
        '删除「'+name+'」的模型文件和库记录？此操作无法撤销。\n场景中有 '+count+' 个引用，删除后这些对象可能无法显示。',
        'Permanently delete “'+name+'” and its file? '+count+' placements may stop displaying.');
      const effect=action==='decimate'?t('生成简化版并保留原文件。细小结构可能丢失，实际减面比例取决于模型。','Create a simplified copy and keep the original. Fine detail may be lost.'):
        t('切换回原文件，可能增加渲染开销。','Switch back to the original file. Rendering cost may increase.');
      return name+' · '+faces(r.faces)+'\n'+effect+'\n'+t('将同步切换场景中的 '+count+' 个引用，确定继续吗？',
        'Switch all '+count+' scene references. Continue?');
    }
    async function mutate(row,action) {
      if(busy)return;
      busy=true;
      try {
        const base='/api/uploaded-models/';
        const inspect=await fetch(base+'library?id='+row.id,{cache:'no-store'});
        if(!inspect.ok)throw Error(t('无法核对当前模型','Unable to verify the current file'));
        const current=(await inspect.json()).models[0];
        if(!current||row.path!==current.path||row.revision!==current.revision||
          (action==='restore'&&!current.can_restore)||(action==='decimate'&&!current.can_decimate)){
          if(dialog.open)dialog.close();
          await refresh();
          throw Error(t('模型状态已变化，请重新选择','Model changed. Please select it again.'));
        }
        let url=base+row.id,options;
        if(action==='rename'){
          const name=window.prompt(t('新名称','New name'),title(current))?.trim();
          if(!name||name===title(current))return;
          if(name.length>100)throw Error(t('名称请控制在 100 个字符内','Use at most 100 characters'));
          url+='/display-name';
          options={method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({display_name:name})};
        } else {
          if(!window.confirm(confirmation(current,action)))return;
          if(action==='remove') options={method:'DELETE'};
          else {url+='/'+action;options={method:'POST'}}
        }
        if(dialog.open)dialog.close();
        window.showNotification(t('正在处理…','Working…'));
        const response=await fetch(url,options);
        const data=await response.json();
        if(!response.ok||data.success===false)throw Error(data.error||t('操作失败','Operation failed'));
        await refresh();
        const switched=['decimate','restore'].includes(action)&&data.model&&current.usage_count>0;
        const note=switched?t('，刷新场景后可查看变化',' · Reload the scene to see changes'):'';
        window.showNotification((data.message||t('模型库已更新','Library updated'))+note,'success');
      }catch(e){
        if(dialog.open) dialog.close();
        window.showNotification(e.message,'error');
      }finally{busy=false}
    }
    function optimization(r){
      const action=r.can_restore?'restore':r.can_decimate?'decimate':null;
      return action&&button('opt',label(action),'',label(action),()=>{menu.hidePopover();mutate(r,action)});
    }
    function startPreview(stage,preview,row) {
      const path=visuals.thumbnailPath(row);
      if(row.missing||row.no_mesh)return visuals.preview(preview,row);
      const current=row.is_decimated?t('减面版','Simplified'):t('原版','Original');
      const versions=[
        [row.path,current,row.faces],
        [row.mid_path,t('中模','Mid'),row.mid_faces],
        [row.low_path,t('低模','Low'),row.low_faces]
      ].filter(([src])=>src&&(path||src===row.path));
      if(versions.length===1&&path)return visuals.preview(preview,row);
      const help=stage.querySelector('.ul-help'), gestures=help.textContent;
      const switcher=el('div','variants');
      switcher.setAttribute('role','group');
      switcher.setAttribute('aria-label',t('预览版本','Preview version'));
      stage.append(switcher);
      const buttons=versions.map(([src,label,n])=>{
        const text=path?label:t('模型较大，点击加载','Large model · Load ')+label;
        const b=button('variant',text,'',text,()=>show(src));
        b.title=label+' · '+faces(n);
        switcher.append(b);
        return b;
      });
      function show(src){
        if(!path)switcher.remove();
        buttons.forEach((b,i)=>b.setAttribute('aria-pressed',versions[i][0]===src));
        help.textContent=src!==row.path&&row.textures
          ?t('简化版可能省略贴图 · 拖动旋转 · 滚轮缩放','LOD may omit textures · Drag to rotate · Scroll to zoom'):gestures;
        visuals.preview(preview,{...row,path:src});
      }
      if(path)show(path);
    }
    function open(row) {
      menu.hidePopover();
      const header=el('header');
      const name=el('h2','',title(row));
      name.id='ul-detail-name';
      dialog.setAttribute('aria-labelledby',name.id);
      header.append(icon('cube'),name,button('close',t('关闭','Close'),'close','',()=>dialog.close()));
      const body=el('div','detail-body'),stage=el('div','stage'),preview=el('div','preview');
      stage.append(preview);
      if(!row.missing&&!row.no_mesh)stage.append(el('span','help',t('拖动旋转 · 滚轮缩放 · 双击复位','Drag to rotate · Scroll to zoom · Double-click to reset')));
      const info=el('section','facts');
      info.append(badge(row),el('p','advice',advice(row)));
      const table=el('dl');
      function field(k,v){
        const value=el('dd','',String(v??'—'));
        value.title=value.textContent;
        table.append(el('dt','',k),value);
      }
      field(t('分类','Category'),t(...categories[row.library_category]));
      field(t('格式 / 主文件','Format / size'),format(row)+' · '+bytes(row.disk_size));
      field(t('当前三角面','Triangles'),faces(row.faces));
      if(row.is_decimated)field(t('原版三角面','Original'),faces(row.original_faces));
      field(t('中模 / 低模','Mid / low LOD'),[row.mid_faces,row.low_faces].map(n=>n?n.toLocaleString('en-US'):'—').join(' / '));
      field(t('场景使用','Placed'),row.usage_count+t(' 次',' times'));
      field(t('材质 / 贴图','Materials / textures'),(row.materials??'—')+' / '+(row.textures??'—'));
      field(t('动画 / 蒙皮','Animations / skins'),(row.animations??'—')+' / '+(row.skins??'—'));
      field(t('源文件','Source'),row.file_name);
      info.append(table);
      body.append(stage,info);
      const footer=el('footer');
      const opt=optimization(row);
      if(opt)footer.append(opt);
      const join=button('primary',t('加入场景','Add to scene'),'plus',t('加入场景','Add to scene'),()=>{dialog.close();add(row)});
      join.disabled=!!(row.missing||row.no_mesh);
      footer.append(join);
      dialog.replaceChildren(header,body,footer);
      dialog.showModal();
      startPreview(stage,preview,row);
    }
    function more(target,row){
      if(menu.matches(':popover-open'))menu.hidePopover();
      const view=t('查看详情','Model details');
      const action=k=>button(k,label(k),'',label(k),()=>{menu.hidePopover();mutate(row,k)});
      menu.replaceChildren(button('view',view,'',view,()=>open(row)),action('rename'));
      const opt=optimization(row);
      if(opt)menu.append(opt);
      menu.append(action('remove'));
      const rect=target.getBoundingClientRect();
      menu.showPopover();
      menu.style.left=Math.max(8,rect.right-menu.offsetWidth)+'px';
      menu.style.top=(rect.bottom+menu.offsetHeight+8>innerHeight?rect.top-menu.offsetHeight-4:rect.bottom+4)+'px';
      menu.firstChild.focus();
    }
    return {open,more,hide(){if(dialog.open)dialog.close();menu.hidePopover()}};
  };
})();
