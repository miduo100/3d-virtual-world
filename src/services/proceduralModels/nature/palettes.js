'use strict';

// Dark, midtone, lit edge, blossom/fruit. RGB conversion stays outside the
// layout functions so recoloring does not advance their random sequence.
const seasons = {
  spring: ['376747 77a94e b4d766 f6e879', '285e5c 479b73 83c57e ffd47e', '556633 9cab47 d1d759 fff6ac', '325462 679b9a 96cbbb f8bd99'],
  summer: ['25563d 4e904e 8bc955 f8bb5e', '174b47 268a67 65c293 e9ec95', '5a7134 93ad46 ced360 fff1a0', '225668 4b927e 77b8a0 e88c79'],
  autumn: ['aa462a e68732 f2c249 ffe28b', '8f3242 cb4442 e86e38 ffba52', '8d6b26 d1a423 f4d44f ffe697', '783852 a95754 d88652 ffb37f'],
  winter: ['365361 65868c a0bcc4 e4f4fb', '21494b 486e6b 84b1ad d9f0e7', '674953 9e7880 cba9a4 ffeade', '413e65 786e92 b5b2cd f4f3ff']
};
const blossoms = ['d85a86 f58daf ffb9cf ffe7ec','b75779 e57f93 ffb3ae fff1da','ac5f8e e982b8 ffa9d8 ffdfeb','a47db3 cba6e3 eed1f6 fff6ff'];
const petals = ['e34c77 ffad54','fffcdc f5ae26','ab6fd6 ffed99','4da5e0 f7efb5'];
const pine = ['164d40 2f7652 57a465 a8ca61','1d4356 336669 53a28c bde19c','734f26 bc7f35 e0a949 fdd678','263c5a 466075 78a4af b3dcd7'];

function shades(kind, variant, season, i) {
  const base = seasons[season][i].split(' ');
  if (kind === 'tree') {
    if (variant === 'cherry' && season === 'spring') return blossoms[i].split(' ');
    if (variant === 'maple' && season === 'spring') return seasons.autumn[(i+1)%4].split(' ');
    if (variant === 'pine' && season !== 'winter') {
      const fir = pine[i].split(' ');
      if (season === 'summer') return [fir[0],fir[1],seasons.summer[i][1],fir[2]];
      if (season === 'autumn') return [fir[0],fir[1],base[1],base[2]];
      return fir;
    }
  }
  if (kind === 'flowers') return [...base.slice(0,2), ...petals[i].split(' ')];
  if (variant === 'meadow') base[3] = petals[i].split(' ')[0];
  return base;
}

function swatches(kind, variant, season) {
  return [0,1,2,3].map(i => shades(kind, variant, season, i).map(hex => '#'+hex));
}
function colors({kind, variant, season, palette}) {
  return shades(kind, variant, season, palette).map(hex => parseInt(hex,16));
}
module.exports = { swatches, colors };
