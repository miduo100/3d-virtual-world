'use strict';

// Colors are in rendering order: frame, body, trim, light / stone / hardware.
const palettes = {
  classic: [
    '193a38 316459 d6a34e ffe8a7','332a36 72443d edbf73 ffe0a1',
    '253148 374e6a b8c7d5 fff2c4','492f23 9b5d33 465344 ffd788'
  ],
  modern: [
    '293441 478082 c3dedb fff6ce','353040 ba5a37 eeb669 ffeac8',
    '273449 536888 91b1c8 dff4ff','473a39 9f8060 e2cfb3 ffeeb6'
  ],
  future: [
    '162338 2f4668 59d6ee c2fffc','2d2549 5a498c fb6acc ffd1f8',
    '362f33 594948 fca335 fff0b7','152e36 23665e 45f7a5 bfffe7'
  ],
  wood: [
    '273d3a a5572e d58b4b ebc981','543929 f2dcaf fff0d2 477f7a',
    '282f44 8c4437 c6624f e7bc85','31483c 4d8b77 90b698 d9d99f'
  ],
  stone: [
    '5a5954 b9ac96 e5d3b6 857b6b','4d5263 9099ab bfc9dd 6a7384',
    '6a433b c4876a e3ac89 955a4b','375352 749194 a7bdb2 547376'
  ],
  metal: [
    '263144 477e86 c1e3da eac17c','352b31 b7553c f3a55d ffd793',
    '263146 4c6383 a6c1dd efca89','244232 438363 91b89a e9d590'
  ],
  rock: [
    '495661 78848c 9da5a8 76924e','6c4332 b67151 dc996b 968547',
    '4a434f 776779 a69199 8b8a4c','495757 788a88 a1b2ac 579165'
  ]
};

function swatches(kind, variant) {
  const key = kind === 'rock' ? kind : variant === 'iron' ? 'metal' : variant;
  return palettes[key].map(row => row.split(' ').map(s => '#' + s));
}

module.exports = { swatches };
