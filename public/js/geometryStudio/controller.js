(() => {
  'use strict';
  const studio = window.GeometryStudio;
  const {t, templateName, request} = studio;
  const randomSeed = () => 1 + Math.floor(Math.random() * 2147483647);

  studio.start = (host, catalog, {place, notify=window.showToast, onSaved=window.refreshGeometryBuildings}={}) => {
    const state = studio.createModelState(catalog);
    const names = new Map();
    const draftKey = () => state.classic ? 'classic/'+state.classic : state.kind;
    const find = s => host.querySelector(s);
    const button = a => find('[data-do="'+a+'"]');
    const title = () => find('input[name="title"]');
    const input = () => ({
      templateId:state.classic || 'procedural',
      options:state.classic ? (state.classic==='box_primitive'?{...state.box}:{seed:state.forest}) : {...state.params}
    });
    const label = () => templateName(state.classic || state.modelId());
    let viewer, timer, pending, displayed, saving=false, reading=false, alternatives=[], index=0, saved=null;
    function status(message, retry=false) {
      const el=find('.gs-status');
      el.hidden=!message;
      el.textContent=message || '';
      if(retry){
        const b=document.createElement('button');
        b.type='button';
        b.dataset.do='retry';
        b.textContent=t('重试','Retry');
        el.append(' ',b);
      }
    }
    function saveState(){
      const submit=button('save'), add=button('place');
      const busy=!displayed || saving || reading;
      submit.disabled=busy || !!saved;
      const label=add?t('仅保存','Save only'):t('保存到模型库','Save to library');
      submit.textContent=saved?t('已入库','Saved ✓'):saving?t('保存中…','Saving…'):label;
      if(add){
        add.disabled=busy;
        add.textContent=saved?t('加入场景','Add to scene'):t('保存并加入场景','Save & add to scene');
      }
    }
    function sync(){
      studio.panel.update(host,catalog,state);
      title().placeholder=label()+(state.classic?'':' · '+state.params.seed);
      saveState();
    }
    function show(model, name){
      viewer.show(model.components);
      find('.gs-info strong').textContent=name || label();
      find('.gs-info span').textContent=model.components.length+t(' 个部件',' parts')+
        (model.recipe?.seed?'   /   '+t('种子 ','Seed ')+model.recipe.seed:'');
      status('');
      sync();
    }
    function choose(i) {
      index=i;
      displayed=alternatives[i];
      if(!state.classic) state.params={...displayed.recipe};
      saved=null;
      show(displayed);
      for(const b of find('.gs-variants').children) b.setAttribute('aria-pressed',Number(b.dataset.index)===i);
    }
    function strip() {
      const el=find('.gs-variants');
      el.hidden=find('.gs-note').hidden=alternatives.length<2;
      el.replaceChildren();
      if(el.hidden)return;
      alternatives.forEach((item,i)=>{
        const b=document.createElement('button'),c=document.createElement('canvas');
        b.type='button';
        b.dataset.index=i;
        b.setAttribute('aria-label',t('款式 ','Design ')+(i+1)+' · '+t('种子 ','Seed ')+item.recipe.seed);
        b.setAttribute('aria-pressed',index===i);
        b.title=b.getAttribute('aria-label');
        c.width=176; c.height=124;
        b.append(c);
        el.append(b);
      });
      // Stagger expensive thumbnails. A subsequent selection can cancel the work.
      const items=alternatives;
      let next=0;
      function paint(){
        if(items!==alternatives || !el.isConnected || el.hidden)return;
        const start=performance.now();
        do {
          window.GeometryStudioPreview.thumbnail(el.children[next].firstChild,items[next].components);
          next++;
        } while(next<items.length && performance.now()-start<9);
        if(next<items.length)requestAnimationFrame(paint);
      }
      requestAnimationFrame(paint);
    }
    function cancel(){
      reading=false;
      clearTimeout(timer);
      pending?.abort();
      pending=new AbortController();
      return pending.signal;
    }
    function refresh(count=1, delay=0) {
      const signal=cancel();
      saved=null;
      displayed=null;
      alternatives=[];
      strip();
      sync();
      status(t('正在生成…','Generating…'));
      timer=setTimeout(async()=>{
        try {
          const data=await request('studio/preview',{...input(),count},signal);
          if(signal.aborted)return;
          alternatives=data.buildings;
          choose(0);
          strip();
        }catch(e){
          if(!signal.aborted) status(e.message,true);
        }
      },delay);
    }
    function changeField(e){
      if(!(e.target instanceof HTMLInputElement))return;
      const {name,valueAsNumber:n}=e.target;
      if(name==='title'){
        saved=null;
        saveState();
        return;
      }
      if(!e.target.validity.valid || !Number.isFinite(n)){
        cancel();
        displayed=null;
        saveState();
        find('.gs-variants').hidden=find('.gs-note').hidden=true;
        status(t('请输入有效范围内的数值','Enter a value within the allowed range'));
        return;
      }
      if(name.startsWith('box-'))state.box[name.slice(4)]=n;
      else state.params[name]=n;
      if (!find('form').checkValidity())return;
      refresh(1,125);
    }
    function click(e) {
      const b=e.target.closest('button');
      if(!b || saving)return;
      if(b.dataset.index!=null){choose(Number(b.dataset.index));return}
      const {key,value,do:action}=b.dataset;
      const before=draftKey();
      if(key==='classic')state.classic=state.lastClassic=value;
      else if(key==='kind' || key==='category')state.select(value);
      else if(key)state.params[key]=key==='palette'?Number(value):value;
      else switch(action){
        case 'library':return document.getElementById('geometry-library').scrollIntoView({block:'start'});
        case 'home':return viewer.resetView();
        case 'new':state.classic='';break;
        case 'legacy':state.classic=state.lastClassic;break;
        case 'shuffle':
          if(state.classic)state.forest=randomSeed();
          else state.params.seed=randomSeed();
          break;
        case 'color':state.params.palette=(state.params.palette+1)%4;break;
        case 'batch':state.params.seed=randomSeed();return refresh(10);
        case 'retry':break;
        default:return;
      }
      if(before!==draftKey()){
        names.set(before,title().value);
        title().value=names.get(draftKey())||'';
        viewer.resetView();
      }
      refresh();
    }
    async function save(e){
      e.preventDefault();
      const adding=!!place && e.submitter===button('place');
      if(!displayed || saving || reading || (saved && !adding))return;
      const name=title().value.trim()||title().placeholder;
      const model=displayed;
      saving=true;
      saveState();
      try {
        let row=saved;
        if(!row){
          row=(await request('studio/save',{...input(),name})).building;
          if(displayed===model && name===(title().value.trim()||title().placeholder))saved=row;
          if(!adding)notify(t('已保存到模型库','Saved to library')+' #'+row.id+' · '+name);
          onSaved(row);
        }
        if(adding)await place({...row,geometry_data:model});
      }catch(err){notify(err.message,'error')}
      finally{saving=false;saveState()}
    }
    function localize(){
      const name=title()?.value||'';
      viewer?.dispose();
      host.innerHTML=studio.panel.layout(catalog,!!place);
      title().value=name;
      viewer=window.GeometryStudioPreview.mount(find('.gs-model'));
      strip();
      if(displayed)show(displayed);
      else refresh();
    }
    host.addEventListener('click',click);
    host.addEventListener('input',changeField);
    host.addEventListener('submit',save);
    localize();
    return {localize,inspect:async (id,loaded)=>{
      if(saving)return;
      const signal=cancel();
      status(t('正在读取模型…','Loading model…'));
      reading=true;
      saveState();
      try {
        const building=loaded || (await request(String(id),null,signal)).building;
        if(signal.aborted)return;
        const data=building.geometry_data;
        if(!data?.components?.length)throw Error(t('此记录没有可预览的几何部件','No geometry to preview'));
        const standalone=()=>studio.inspectStandalone(building,data.components,place);
        if(![1,2].includes(data.studioVersion))return standalone();
        names.set(draftKey(),title().value);
        if(building.template_id.startsWith('studio_')){
          if(!state.restore(data.recipe))return standalone();
        }else{
          if(!catalog.templates.some(x=>x.id===building.template_id)){
            return standalone();
          }
          state.classic=state.lastClassic=building.template_id;
          if(state.classic==='box_primitive'){
            const {width,height,depth}=data.components[0];
            state.box={width,height,depth};
          }
          if(data.recipe?.seed)state.forest=data.recipe.seed;
        }
        title().value=building.name;
        displayed=data;
        saved=building;
        alternatives=[];
        strip();
        show(data,building.name);
        viewer.resetView();
        if(!place)host.scrollIntoView({block:'start'});
        return true;
      }catch(e){if(!signal.aborted)notify(e.message,'error')}
      finally{if(!signal.aborted){reading=false;status('');saveState()}}
    }};
  };
})();
