'use strict';
const { kit } = require('./parts');
const builders = {lamp:require('./lamp'),bench:require('./bench'),fence:require('./fence'),rock:require('./rock')};

function generate(options) {
  const k = kit(options);
  builders[options.kind](k,options);
  return k.components;
}

module.exports = { generate };
