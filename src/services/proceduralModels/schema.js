'use strict';

// The editor and the API read the same allowed choices, limits and steps.
const { catalog } = require('../proceduralBuildings/plan');
const styles = catalog.styles.map(style => style.id);
const seasons = ['spring','summer','autumn','winter'];
const groups = {
  architecture: ['shop','house','tower','pavilion'],
  nature: ['tree','shrub','flowers','grass'],
  landscape: ['lamp','bench','fence','rock']
};
function range(min, max, initial, step=1) { return {min,max,initial,step}; }
const density = range(1,5,3);
const building = {
  styles,
  ranges:{floors:range(1,6,2), bays:range(2,5,3), depth:range(4,12,6)}
};
const models = {
  shop: building, house: building,
  tower: {...building, ranges:{...building.ranges, floors:range(1,6,4)}},
  pavilion: {
    variants:['square','hexagon','pergola'], styles,
    ranges:{height:range(3,7,4.5,.1), spread:range(3,9,5,.1)}
  },
  tree: {
    variants:['pine','broadleaf','cherry','maple'], seasons, variant:'cherry', season:'spring',
    ranges:{height:range(2,12,5.5,.1), spread:range(1,6,4,.1), thickness:range(1,5,3), density}
  },
  shrub: {
    variants:['round','wild','hedge'], seasons, season:'summer',
    ranges:{height:range(.4,2.4,1.2,.1), spread:range(1,6,2,.1), density}
  },
  flowers: {
    variants:['single','cluster','bed'], seasons, variant:'cluster', season:'spring',
    ranges:{height:range(.3,1.2,.7,.1), spread:range(1,5,2,.1), density}
  },
  grass: {
    variants:['wild','patch','meadow'], seasons, variant:'meadow', season:'summer',
    ranges:{height:range(.2,1,.5,.1), spread:range(1,6,3,.1), density}
  },
  lamp: {
    variants:['classic','modern','future'],
    ranges:{height:range(2,6,3.5,.1), heads:range(1,3,2)}
  },
  bench: {
    variants:['wood','stone','metal'],
    ranges:{height:range(.7,1.3,.9,.1), length:range(1.2,3.6,2,.1)}
  },
  fence: {
    variants:['wood','stone','iron'],
    ranges:{height:range(.6,2.4,1.2,.1), length:range(2,12,5,.5)}
  },
  rock: {
    variants:['boulder','rockery','pile'], variant:'rockery',
    ranges:{height:range(.5,4,2,.1), spread:range(1,6,3,.1), density}
  }
};

function colors() {
  const result = {};
  for (const [category, swatches] of [
    ['nature',require('./nature/palettes').swatches],
    ['landscape',require('./landscape/palettes').swatches]
  ]) {
    for (const kind of groups[category]) {
      const { variants, seasons } = models[kind];
      for (const variant of variants) {
        for (const season of seasons || ['']) {
          result[[kind,variant,season].join('/')] = swatches(kind,variant,season);
        }
      }
    }
  }
  return result;
}
module.exports = { groups, models, colors };
