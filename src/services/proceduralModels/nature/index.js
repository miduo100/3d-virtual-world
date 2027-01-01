'use strict';
const { kit } = require('./kit');
const plants = {
  tree: require('./tree'),
  shrub: require('./shrub'),
  flowers: require('./flowers').flowers,
  grass: require('./grass')
};

// All dimensions and choice IDs have already been checked by the studio schema.
function generate(options) {
  const out=kit(options);
  plants[options.kind](out,options);
  return out.components;
}
module.exports={generate};
