'use strict';

// Deck and open colonnade. Work in each bay's local coordinates for the seats,
// raised rail and knee braces, leaving one full side clear for the entrance.
module.exports = function frame(kit, m) {
  const { p, n, step, postRadius:R, postWidth:r, eave, floor, radius, style, rich, fine, tier, rod, tint } = m;
  const { box, cylinder } = kit;
  const eastern = style === 'jiangnan', western = style === 'european';
  const beam = eastern ? p.timber : western ? p.linen : p.roof;
  const trim = eastern || western ? p.gold : p.accent;
  const apothem = R * Math.cos(step);
  const span = 2 * R * Math.sin(step);
  const beamHeight = 1.63 * r;
  tier(p.stone, 0, floor * 0.47, 0.985 * radius);
  tier(p.frame, floor * 0.47, floor * 0.34, 0.935 * radius);
  tier(p.wall, floor * 0.81, floor * 0.19, 0.91 * radius);
  if (rich) tier(p.frame, floor - 0.008, 0.013, R - 1.5*r);

  for (let i = 0; i < n; i++) {
    const a = i * 2 * step;
    const x = Math.sin(a + step) * R, z = Math.cos(a + step) * R;
    const at = (u, y, v = 0) => [
      Math.sin(a) * (apothem + v) + Math.cos(a) * u,
      y, Math.cos(a) * (apothem + v) - Math.sin(a) * u
    ];
    const bar = (color, u, y, v, w, h, d) => box(color, ...at(u,y,v), w, h, d, {y:a});
    const column = (color, y, h, width) => box(color, x, y + h/2, z, width, h, width, { y:a + step });
    const leg = floor + 0.19, top = eave - beamHeight;
    column(p.stone, floor, 0.19, r * 2.55);
    if (western || eastern) {
      cylinder(beam, x, (leg + top)/2, z, r*0.87, r, top-leg, rich ? 10 : 6);
    } else {
      column(beam, leg, top-leg, r*1.84);
      if (rich) tint(box(p.accent, x+Math.sin(a+step)*r*0.94, (leg+top)/2,
        z+Math.cos(a+step)*r*0.94, r*0.48, top-leg, r*0.12, {y:a+step}));
    }
    column(beam, top - 0.095, 0.11, 2.73*r);
    bar(beam, 0, eave - beamHeight/2, 0, span+2*r, beamHeight, 2*r);
    if (rich) {
      tint(column(trim, leg, 0.053, r * 2.22));
      tint(column(trim, top - 0.145, 0.05, r * 2.14));
      tint(bar(trim, 0, eave-beamHeight*0.63, r, span-0.75*r, 0.042, 0.029));
      const arm = Math.min(span * 0.27, (top-leg)*0.26);
      for (const side of [-1, 1]) {
        rod(beam, at(side*span/2,top-arm), at(side*(span/2-arm),top), 0.54*r, 4);
      }
      if (fine) {
        for (const side of [-1, 1]) {
          bar(beam, side * (span/2-arm*0.42), top-0.062, 0, arm * 0.84, 0.12, r*1.6);
        }
      }
    }
    if (!i || (m.shade && i===2)) continue;
    const seat = floor + 0.44;
    const length = span - 2.25 * r;
    bar(p.timber, 0, seat - 0.046, -0.16, length, 0.092, 0.4);
    const legs = Math.ceil(length / 2) + 1;
    for (let j = 0; j < legs; j++) {
      bar(beam, (j/(legs-1)-0.5) * length * 0.8, floor+0.174, -0.16, 0.09, 0.348, 0.34);
    }
    if (rich) {
      bar(beam, 0, seat+0.38, 0, span-r, 0.09, 0.11);
      const stiles = Math.max(3, Math.ceil(length / (fine?0.31:0.65)));
      for (let j=0; j<stiles; j++) {
        bar(fine && j%2 ? trim : beam, (j/(stiles-1)-0.5)*length*0.94, seat+0.16, 0, 0.046, 0.36, 0.06);
      }
    }
  }
};
