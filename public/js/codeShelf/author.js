(() => {
  'use strict';
  const shelf=window.CodeShelf ||= {};
  const t=window.adminText;
  const base='/api/threejs-blocks';
  const lines=value=>value.replace(/\r\n?/g,'\n');
  function prepare(raw,original){
    if(!raw.trim())throw Error(t('请先输入代码。','Enter code first.'));
    // Preserve the exact stored variant for metadata-only edits and previews.
    if(original?.code&&lines(raw)===lines(original.raw_code||original.code)){
      const {code,clean_options,source_type,auto_fixes}=original;
      return {code,raw_code:original.raw_code||raw,clean_options,source_type,auto_fixes:auto_fixes||[]};
    }
    const input=window.ThreeJSInputAdapter.detect(raw);
    if(input.type==='url')throw Error(t('请使用「链接导入」读取代码。','Use Import URL to load this link.'));
    if(!input.code)throw Error(t(input.meta.message,'Include the entry script. '+(input.meta.externalScripts||[]).join(', ')));
    const normal=window.ThreeJSCodeNormalizer;
    const result=normal.normalize(input.code,{aggressive:true,stripExports:true,stripImports:true,stripTypeScript:true});
    if(!result.code.trim())throw Error(t('没有可运行的代码。','No runnable code.'));
    return {code:result.code,raw_code:raw,clean_options:normal.autoDetectCleanOptions(raw),
      auto_fixes:result.fixes,source_type:input.type};
  }
  async function request(path,body,signal,method='POST'){
    const response=await fetch(base+path,{method,headers:window.__editorAuthHeaders(),signal,body:JSON.stringify(body)});
    const result=await response.json().catch(()=>({}));
    if(response.status===413)throw Error(t('保存请求过大，请将内嵌资源移到独立文件。','Save request too large. Move embedded assets to separate files.'));
    if([401,403].includes(response.status))throw Error(t('请先在后台重新登录管理员账号。','Sign in to the dashboard as an administrator.'));
    if(!response.ok||!result.success)throw Error([result.error,result.hint].filter(Boolean).join(' ')||'HTTP '+response.status);
    return result;
  }
  function button(key,label,style=''){
    const b=document.createElement('button');
    b.type='button';
    b.dataset.action=key;
    b.textContent=label;
    if(style)b.className='ca-'+style;
    return b;
  }
  function statsView(host,data){
    const heavy=data.faces>=50000||data.calls>=100||data.particles>=10000||data.lights>=10;
    const status=document.createElement('span');
    status.className=heavy?'ca-warn':'ca-pass';
    status.textContent=heavy?t('注意性能','High cost'):data.animated?t('动态效果','Motion'):t('轻量','Light');
    const dl=document.createElement('dl');
    for(const [label,value] of [
      [t('运行方式','Motion'),data.animated?t('动态','Animated'):t('静态','Static')],
      [t('三角面','Triangles'),data.faces],['Draw Calls',data.calls],
      [t('粒子点','Points'),data.particles],[t('保留灯光','Lights kept'),data.lights]
    ]){
      const dt=document.createElement('dt'),dd=document.createElement('dd');
      dt.textContent=label;
      dd.textContent=value.toLocaleString();
      dl.append(dt,dd);
    }
    host.replaceChildren(status,dl);
  }

  shelf.openAuthor=({block,mode='create',onSave,onPreview})=>{
    const view=mode==='preview',copy=mode==='copy',edit=mode==='edit';
    const modal=document.createElement('dialog');
    modal.className='ca-dialog'+(view?' ca-read':'');
    modal.setAttribute('aria-labelledby','ca-title');
    modal.innerHTML='<header><h2 id="ca-title"></h2></header><div class="ca-work">'+
      '<section class="ca-left"><div class="ca-fields"></div><div class="ca-tools"><strong>Three.js</strong></div>'+
      '<div class="ca-link" hidden><input type="url" placeholder="https://…" aria-label="URL"></div>'+
      '<textarea class="ca-code" spellcheck="false"></textarea></section>'+
      '<section class="ca-right"><div class="ca-head"></div><div class="ca-stage"></div>'+
      '<p class="ca-hint"></p><div class="ca-stats"></div></section></div>'+
      '<footer><p class="ca-msg" role="status"></p></footer>';
    const find=s=>modal.querySelector(s);
    const head=find('header'),fields=find('.ca-fields'),tools=find('.ca-tools'),link=find('.ca-link');
    const area=find('textarea'),stage=find('.ca-stage'),stats=find('.ca-stats'),hint=find('.ca-hint');
    const foot=find('footer'),msg=find('.ca-msg'),url=link.querySelector('input');
    const title=view?block.name:edit?t('编辑代码','Edit code'):copy?t('复制为新代码','Copy as new'):t('新增代码','New code');
    find('h2').textContent=title;
    const close=button('close','×');
    close.setAttribute('aria-label',t('关闭','Close'));
    head.append(close);
    const categories=Object.values(shelf.catalog.categories).slice(1);
    const known=new Set(categories.map(c=>c[0]));
    function field(label,key,value,placeholder,limit){
      const wrapper=document.createElement('label');
      wrapper.append(label);
      const input=document.createElement(key==='category'?'select':'input');
      input.name=key;
      if(key==='category'){
        for(const pair of categories)input.add(new Option(t(...pair),pair[0]));
      }else{
        input.placeholder=placeholder;
        if(limit)input.maxLength=limit;
      }
      input.value=value;
      input.disabled=view;
      wrapper.append(input);
      fields.append(wrapper);
      return input;
    }
    const name=field(t('名称','Name'),'name',copy?(block.name+t(' 副本',' copy')).slice(0,255):block?.name||'',t('例如：流光箭头','e.g. Glowing arrows'),255);
    const category=field(t('分类','Category'),'category',block?shelf.category(block):'其他');
    const tags=field(t('标签','Tags'),'tags',(block?.tags||[]).filter(x=>!known.has(x)).join(', '),t('逗号分隔','Comma separated'));
    const desc=field(t('描述','Description'),'description',block?.description||'',t('简短说明代码效果','Describe the effect'));
    const source=lines(block?.raw_code||block?.code||'');
    area.value=source;
    area.placeholder=t('在这里编写或粘贴 Three.js 代码，也可导入 HTML、JS、TXT 文件。','Paste or write Three.js code here, or load an HTML, JS or TXT file.');
    area.setAttribute('aria-label',t('Three.js 代码','Three.js code'));
    area.readOnly=view;
    const file=document.createElement('input');
    file.type='file';
    file.accept='.html,.htm,.js,.txt';
    file.hidden=true;
    const picker=button('file',t('选择文件','Choose file'));
    const toggle=button('url',t('链接导入','Import URL'));
    const fetchUrl=button('load',t('读取','Load'));
    if(!view)tools.append(picker,toggle,file);
    else tools.firstChild.textContent=t('源代码 · 只读','Source · read only');
    link.append(fetchUrl);
    const run=button('preview',view?t('重新运行','Rerun'):t('运行预览','Run preview'),'run');
    find('.ca-head').append(t('场景预览','Scene preview'),run);
    const save=button('save',edit?t('保存修改','Save changes'):t('保存到库','Save to library'));
    const join=button('join',view?t('加入场景','Add to scene'):t('保存并加入','Save and add'),'primary');
    const modify=button('edit',t('编辑','Edit')),duplicate=button('copy',t('复制为新代码','Make a copy'));
    foot.append(...(view?[duplicate,modify,join]:[save,join]));
    document.body.append(modal);
    modal.showModal();

    let active,load,dirty=false,saving=false,checked;
    const lifetime=new AbortController();
    function notify(text='',status=''){
      msg.textContent=text;
      msg.dataset.status=status;
    }
    function initial(){
      hint.textContent=t('隔离预览不会写入场景。','Preview runs separately without changing the scene.');
      stage.textContent=t('运行预览后在此查看效果','Run a preview to see the result');
      stats.textContent=t('运行后检测面数、Draw Calls、粒子和灯光。','Preview to inspect triangles, draw calls, points and lights.');
      notify(edit?t('仅更新代码库。已放置的对象保留原代码。','Existing objects keep their original code.'):
        t('仅保存和使用可信来源的代码。','Save and use only code you trust.'));
    }
    function pending(){
      const blocked=saving||!!load;
      run.disabled=blocked;
      save.disabled=blocked;
      join.disabled=blocked||(view&&!checked);
      close.disabled=saving;
      area.readOnly=view||blocked;
      for(const b of [picker,toggle,fetchUrl,name,desc,category,tags,url])b.disabled=view||blocked;
    }
    function invalidate(){
      dirty=true;
      checked=null;
      active?.abort();
      initial();
      pending();
    }
    async function preview(){
      active?.abort();
      checked=null;
      const {signal}=active=new AbortController();
      notify();
      hint.textContent='';
      stats.textContent=t('正在检测…','Checking…');
      stage.textContent=t('正在加载预览…','Loading preview…');
      pending();
      try{
        const payload=prepare(area.value,block);
        const data=await shelf.runPreview(stage,payload.code,signal);
        if(signal.aborted)return;
        checked={data,payload};
        statsView(stats,data);
        hint.textContent=t('拖动旋转 · 滚轮缩放 · 双击复位。统计取自预览首帧。','Drag to orbit · Scroll to zoom · Double-click to reset. First-frame statistics.');
        if(data.partial||data.invalid)notify(data.invalid?
          t('预览已跳过边界异常的对象，请检查坐标。','Skipped objects with invalid bounds. Check coordinates.'):
          t('部分预览。隔离环境不加载外部文件，贴图可能缺失。','Partial preview. External files and textures are unavailable in isolation.'));
        else notify(t('可在场景中显示。','Compatible with the scene.')+
          (payload.auto_fixes.length?t(' 检测和处理了 '+payload.auto_fixes.length+' 项。',' Reviewed '+payload.auto_fixes.length+' items.'):''),'ok');
        if(block&&!copy&&!dirty&&area.value===source)onPreview?.(block,data);
        return checked;
      }catch(e){
        if(signal.aborted)return;
        stats.textContent=t('预览未通过，请检查代码。','Preview failed. Check the code.');
        stage.textContent=e.message;
        if(block&&!copy&&area.value===source)onPreview?.(block,{failed:true});
        notify(t('未能验证场景兼容性。','Could not verify scene compatibility.'),'error');
      }finally{if(!signal.aborted)pending()}
    }
    async function submit(add){
      if(saving||load)return;
      if(!name.value.trim()){name.focus();return notify(t('请填写名称。','Enter a name.'),'error')}
      if(!area.value.trim()){area.focus();return notify(t('请填写代码。','Enter some code.'),'error')}
      saving=true;
      pending();
      let saved;
      try{
        const verified=checked||await preview();
        if(!verified||lifetime.signal.aborted)return;
        const body=verified.payload;
        const risky=window.ThreeJSCodeNormalizer.normalize(body.code,{aggressive:false}).fixes
          .some(f=>f.rule==='sensitive_detect'&&f.details?.some(d=>d.risk==='high'));
        if(risky&&!confirm(t('检测到高风险调用。请确认你已检查源码且信任其来源，仍要继续吗？','High-risk calls detected. Continue only if you reviewed the source and trust it.')))return;
        const list=tags.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean);
        const data={...body,name:name.value.trim(),description:desc.value.trim(),
          tags:[...new Set([category.value,...list])],import_status:verified.data.partial||verified.data.invalid?'partial':'ok'};
        notify(t('正在保存…','Saving…'));
        const result=await request(edit?'/'+block.id:'',data,AbortSignal.any([lifetime.signal,AbortSignal.timeout(30000)]),edit?'PUT':'POST');
        if(!result.block?.id)throw Error(t('未返回保存结果，请刷新代码库。','No saved record returned. Refresh the library.'));
        saved=result.block;
        modal.close();
        onPreview?.(saved,verified.data);
      }catch(e){notify(e.message,'error')}
      finally{saving=false;pending()}
      if(saved)await onSave?.(saved,add);
    }
    async function read(input){
      if(saving||load)return;
      if(area.value.trim()&&!confirm(t('替换当前编辑框中的代码？','Replace the code in the editor?')))return;
      load=new AbortController();
      pending();
      notify(t('正在读取…','Loading…'));
      try{
        let content,label;
        if(input){
          if(input.size>2*1024*1024)throw Error(t('文件不能超过 2 MB。','Choose a file up to 2 MB.'));
          content=await input.text();
          label=input.name;
        }else{
          const href=url.value.trim();
          if(!/^https?:\/\//i.test(href))throw Error(t('请输入完整的 HTTP 或 HTTPS 链接。','Enter a complete HTTP or HTTPS URL.'));
          label=new URL(href).pathname.split('/').pop();
          content=(await request('/import-url',{url:href},load.signal)).content;
        }
        if(!modal.open)return;
        if(!content?.trim())throw Error(t('没有读取到代码。','No code found.'));
        if(!name.value.trim())name.value=label.replace(/\.(html?|txt|js)$/i,'').slice(0,255);
        area.value=content;
        invalidate();
        link.hidden=true;
        notify(t('已读取，检查代码后点击「运行预览」。','Loaded. Review the code before running it.'));
      }catch(e){notify(e.message,'error')}
      finally{load=null;pending()}
    }
    function dismiss(){
      if(saving)return;
      if(dirty&&!confirm(t('放弃未保存的更改？','Discard unsaved changes?')))return;
      modal.close();
    }
    modal.oncancel=e=>{e.preventDefault();dismiss()};
    modal.onclose=()=>{
      lifetime.abort();
      active?.abort();
      load?.abort();
      modal.remove();
    };
    modal.onkeydown=e=>{
      e.stopPropagation();
      if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!run.disabled){e.preventDefault();preview()}
    };
    modal.onkeyup=e=>e.stopPropagation();
    close.onclick=dismiss;
    fields.oninput=()=>{dirty=true};
    area.oninput=invalidate;
    picker.onclick=()=>file.click();
    file.onchange=()=>{if(file.files[0])read(file.files[0]);file.value=''};
    toggle.onclick=()=>{link.hidden=!link.hidden;if(!link.hidden)url.focus()};
    url.onkeydown=e=>{if(e.key==='Enter'){e.stopPropagation();read()}};
    fetchUrl.onclick=()=>read();
    run.onclick=preview;
    save.onclick=()=>submit(false);
    join.onclick=()=>{
      if(!view)return submit(true);
      if(checked){modal.close();window.addThreejsCodeBlockToScene(block.id,block.name)}
    };
    function switchTo(next){
      modal.close();
      shelf.openAuthor({block,mode:next,onSave,onPreview});
    }
    modify.onclick=()=>switchTo('edit');
    duplicate.onclick=()=>switchTo('copy');
    initial();
    pending();
    if(view)preview();else name.focus();
  };
})();
