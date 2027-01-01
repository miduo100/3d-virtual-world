(function(){
  'use strict';
  // Keep each type's edits in this tab only. A seed never identifies a model without its recipe.
  window.GeometryStudio.createModelState = catalog => {
    const {groups,models} = catalog;
    const categoryOf = id => Object.keys(groups).find(group=>groups[group].includes(id));
    const drafts = new Map();
    const lastType = {};
    const state = {
      classic:'', lastClassic:'simple_house', box:{width:2,height:2,depth:2},
      forest:1+Math.floor(Math.random()*2147483647),
      get kind(){return this.params.kind || this.params.purpose},
      get category(){return categoryOf(this.kind)},
      modelId(){
        const p=this.params;
        return p.kind ? 'studio_'+p.kind+'_'+p.variant : 'studio_'+p.style+'_'+p.purpose;
      },
      select(id) {
        const type=groups[id] ? lastType[id] || groups[id][0] : id;
        const spec=models[type];
        if (!spec) return;
        if (this.params) drafts.set(this.kind,this.params);
        lastType[categoryOf(type)]=type;
        if (drafts.has(type)){
          this.params=drafts.get(type);
          return;
        }
        const base=spec.variants ? {kind:type,variant:spec.variant||spec.variants[0]} : {purpose:type,enhanced:true};
        if(spec.styles)base.style=this.params?.style||spec.styles[0];
        if(spec.seasons)base.season=spec.season;
        for (const [key,range] of Object.entries(spec.ranges))base[key]=range.initial;
        this.params={...base,detail:'standard',palette:0,seed:101};
      },
      restore(recipe){
        const id=recipe?.kind||recipe?.purpose;
        if(!categoryOf(id))return false;
        this.select(id);
        this.params={...recipe};
        this.classic='';
        return true;
      }
    };
    state.select('tree');
    return state;
  };
})();
