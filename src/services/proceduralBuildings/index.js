'use strict';

const { catalog, normalize, plan } = require('./plan');
const { colors } = require('./palettes');
const { parts } = require('./parts');
const walls = require('./walls');
const entrance = require('./entrance');
const roof = require('./roof');
const facadeDetails = require('./facadeDetails');

function generate(options, { enhanced = false } = {}) {
  const recipe = normalize(options);
  const model = plan(recipe);
  const kit = parts(recipe.detail);
  const p = colors(recipe);
  walls(kit, model, p);
  entrance(kit, model, p);
  roof(kit, model, p);
  if (enhanced) facadeDetails(kit, model, p);
  const style = catalog.styles.find(s => s.id === recipe.style);
  const purpose = catalog.purposes.find(v => v.id === recipe.purpose);
  return { name: style.name + purpose.name, components: kit.finish(), recipe };
}

module.exports = { generate, catalog };
