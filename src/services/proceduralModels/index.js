'use strict';

const { models, groups, colors } = require('./schema');
const buildings = require('../proceduralBuildings');
const maxSeed = 2147483647;
const generators = {
  nature: require('./nature').generate,
  landscape: require('./landscape').generate,
  pavilion: require('./pavilion').generate
};
const catalog = {...buildings.catalog, groups, models, swatches:colors()};
const names = {
  tree:'树木', shrub:'灌木', flowers:'花卉', grass:'草地', pavilion:'亭子',
  lamp:'路灯', bench:'长椅', fence:'围栏', rock:'山石'
};

function check(ok) {
  if (!ok) throw new RangeError('Invalid model parameters');
}
function read(input) {
  const isBuilding = input.kind === undefined;
  const id = isBuilding ? input.purpose : input.kind;
  check(typeof id === 'string' && Object.hasOwn(models,id));
  const spec = models[id];
  check(isBuilding === !spec.variants);
  const out = isBuilding ? {purpose:id} : {kind:id};
  if (isBuilding && input.enhanced === true) out.enhanced = true;
  for (const [key,choices] of Object.entries({
    style:spec.styles, variant:spec.variants, season:spec.seasons, detail:['low','standard','high']
  })) {
    if (!choices) continue;
    check(choices.includes(input[key]));
    out[key] = input[key];
  }
  for (const [key,{min,max,step}] of Object.entries(spec.ranges)) {
    const n = input[key];
    check(Number.isFinite(n) && n>=min && n<=max);
    const ticks=(n-min)/step;
    check(Math.abs(ticks-Math.round(ticks))<1e-7);
    out[key] = n;
  }
  check(Number.isInteger(input.seed) && input.seed>=1 && input.seed<=maxSeed);
  check(Number.isInteger(input.palette) && input.palette>=0 && input.palette<=3);
  return {...out, seed:input.seed, palette:input.palette};
}

// The first preview exactly matches the submitted options. Other previews retain
// species, season and style, varying proportions within the same editor limits.
function vary(original, index) {
  if (!index) return original;
  const next = {
    ...original, seed:(original.seed - 1 + index*7919)%maxSeed+1,
    palette:(original.palette+index)%4
  };
  const {ranges} = models[original.kind || original.purpose];
  Object.entries(ranges).forEach(([key, {min,max,step}], n) => {
    const scale = Math.max(1, Math.round((max-min)/step/6));
    const sign = [[0,1,-1][index%3], [0,-1,1][Math.floor(index/3)%3], index%2?1:-1, index%3-1][n];
    const delta = scale*step*sign;
    const value = original[key]+delta;
    next[key]=Number((value<min-1e-7 || value>max+1e-7?original[key]-delta:value).toFixed(2));
  });
  return next;
}

function generate(recipe, index=0) {
  const options = vary(recipe,index);
  const {kind} = options;
  if (!kind) {
    const data = buildings.generate(options, {enhanced:options.enhanced === true});
    return {...data,recipe:options};
  }
  const category = groups.nature.includes(kind) ? 'nature' : kind==='pavilion' ? kind : 'landscape';
  const components = generators[category](options);
  if (!components.length || components.length > 400) throw Error('Unexpected model size');
  return {name:names[kind], components, recipe:options};
}
function templateId(o) {
  return o.kind ? 'studio_'+o.kind+'_'+o.variant : 'studio_'+o.style+'_'+o.purpose;
}
module.exports = { catalog, read, generate, templateId };
