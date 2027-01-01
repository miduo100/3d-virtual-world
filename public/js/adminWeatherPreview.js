/**
 * 济宁米多信息科技有限公司 版权所有
 * 天气控制页的本地示意图。固定画面只绘制一次，拖动滑块只更新颜色和粒子参数。
 */
(function () {
  'use strict';

  // 从天顶到岸边逐层配色，远处的山脊留出空气透视。
  const tones = ['sky', 'horizon', 'cloud', 'light', 'peak', 'hill', 'trees', 'shore', 'lake'];
  const palettes = {
    clear: ['#3287d6', '#ffecc8', '#fff7e3', '#fff3ae', '#7ba9bf', '#4289a2', '#185975', '#0a3049', '#277d99'],
    dusk:  ['#292e66', '#ffaf68', '#ffc492', '#ffe08c', '#b07580', '#754977', '#3b365d', '#1c2242', '#594f82'],
    night: ['#08132d', '#41699c', '#91b9ec', '#c4ecff', '#365785', '#203f6b', '#112948', '#061325', '#112e58'],
    rain:  ['#1f3e61', '#a4c8cf', '#c3dee9', '#e2faff', '#5d8799', '#3f687d', '#1e495e', '#0a273c', '#24516b'],
    snow:  ['#567699', '#ebf6ff', '#f8fdff', '#fffbeb', '#96b8d1', '#6990af', '#315574', '#122e4c', '#699cbb'],
    storm: ['#141730', '#6d7ca1', '#97a0cb', '#d6d7ff', '#465572', '#303f5c', '#17293f', '#080f20', '#202b43'],
    fog:   ['#7998ab', '#dae6e7', '#e2faff', '#fffdec', '#91b2be', '#749aa9', '#3b667b', '#16364c', '#578499']
  };

  let nextId = 0;
  function draw(host) {
    const id = 'awp' + (++nextId);
    // 固定种子，切换天气时树木、星空和波纹不会跳动。
    let seed = 73;
    const rnd = n => Math.floor((seed = seed * 16807 % 2147483647) / 2147483647 * n);
    const repeat = (count, fn) => Array.from({ length: count }, (_, i) => fn(i)).join('');
    const trees = (x, width, base, slope, height) => repeat(Math.ceil(width / 3), i => {
      const y = base + i * 3 * slope;
      const size = (height + rnd(height)) / 100;
      return `<use href="#${id}-pine" transform="translate(${x + i * 3 + rnd(3)} ${y.toFixed(1)}) scale(${size})"/>`;
    });
    // 每层雨雪上下平铺。移动一整块时首尾对齐，无需 JS 逐帧改动。
    const particles = repeat(3, i => {
      const points = shape => repeat(50 + i * 20, () => `M${rnd(730)} ${rnd(112)}${shape}`);
      return `<g class="awp-fall" style="animation-duration:calc(var(--fall) * ${1.6 - i * .3});opacity:var(--layer${i})">
        <g id="${id}-tile${i}">
          <path d="${points('v' + (5 + i * 3))}" stroke-width="${.65 + .19 * i}" opacity="var(--rain)"/>
          <path d="${points('h.1')}" stroke-width="${1.4 + 1.1 * i}" opacity="var(--snow)" stroke-linecap="round"/>
        </g>
        <use href="#${id}-tile${i}" y="-112"/><use href="#${id}-tile${i}" y="-224"/>
        <use href="#${id}-tile${i}" y="112"/>
      </g>`;
    });

    host.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 224" preserveAspectRatio="xMidYMid slice"
         aria-hidden="true" class="awp-art" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none">
      <style>
        @keyframes awp-fall { to { transform:translateY(112px) } }
        @keyframes awp-drift { to { transform:translateX(42px) } }
        @media (prefers-reduced-motion:no-preference) {
          .awp-art .awp-fall { animation:awp-fall linear infinite }
          .awp-art .awp-drift { animation:awp-drift var(--drift) ease-in-out infinite alternate }
        }
      </style>
      <defs>
        <linearGradient id="${id}-sky" x2="0" y2="1">
          <stop stop-color="var(--sky)"/><stop offset="1" stop-color="var(--horizon)"/>
        </linearGradient>
        <linearGradient id="${id}-lake" x2="0" y2="1">
          <stop stop-color="var(--horizon)"/><stop offset="1" stop-color="var(--lake)"/>
        </linearGradient>
        <radialGradient id="${id}-halo">
          <stop stop-color="var(--light)"/><stop offset="1" stop-color="var(--light)" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="${id}-haze" x2="0" y2="1">
          <stop stop-color="var(--horizon)" stop-opacity="0"/><stop offset=".86" stop-color="var(--horizon)"/>
        </linearGradient>
        <path id="${id}-pine" d="M0 -100L-9 -68L-4 -71L-14 -48L-7 -51L-17 -28L-10 -32L-21 -10L-2 -15V0H2V-15L21 -10L10 -32L17 -28L7 -51L14 -48L4 -71L9 -68Z"/>
      </defs>
      <path fill="url(#${id}-sky)" d="M0 0H540V143H0Z"/>
      <g fill="#deefff" opacity="var(--stars)">
        <path stroke="#deefff" stroke-width="1.25" stroke-linecap="round" d="${repeat(130, () => `M${rnd(540)} ${rnd(114)}h.1`)}"/>
        ${repeat(12, () => `<path transform="translate(${rnd(540)} ${rnd(86)})" d="M0 -3L.65 -.6L3 0L.65 .6L0 3L-.65 .6L-3 0L-.65 -.6Z"/>`)}
      </g>
      <g opacity="var(--sun)" transform="translate(330 65)">
        <circle r="87" fill="url(#${id}-halo)" opacity=".62"/>
        <circle r="23" fill="var(--light)" opacity=".2"/>
        <circle r="17" fill="#fffdeb" opacity="calc(1 - var(--moon))"/>
        <path d="M-4 -17A17 17 0 1 0 15 8A18 18 0 0 1 -4 -17" fill="#effaff" opacity="var(--moon)"/>
      </g>
      <image x="0" y="-94" width="540" height="458" preserveAspectRatio="xMidYMid slice" opacity="0"/>
      <path fill="var(--sky)" opacity="var(--cover)" d="M0 0H540V141H0Z"/>
      <g class="awp-drift" fill="var(--cloud)" opacity="var(--clouds)">
        <path d="M-80 40H194L172 37Q158 25 134 30Q120 9 88 17Q58 -3 29 21Q1 16 -10 31Z"/>
        <path opacity=".55" d="M-60 58H106L89 53Q76 40 51 48Q27 40 -3 47ZM146 78H298L265 74Q254 68 237 72Q215 64 193 72Z"/>
        <path d="M346 56H588V12Q548 10 524 31Q475 7 455 34Q429 26 406 45Q386 41 375 51Z"/>
        <path opacity=".67" d="M294 75H493L471 70Q442 56 413 69L385 66Z"/>
      </g>
      <g opacity="var(--bolt)" fill="none" stroke-linejoin="round">
        <path stroke="#adaeff" stroke-width="8" opacity=".22" d="M383 -5L354 28L360 32L324 62L337 65L302 119"/>
        <path stroke="#f2f6ff" stroke-width="2" d="M383 -5L354 28L360 32L324 62L337 65L302 119"/>
        <path stroke="#d6e5ff" d="M354 29L323 32L312 48L289 55M332 73L349 85L347 95L362 110"/>
      </g>
      <g id="${id}-land">
        <path fill="var(--peak)" d="M0 107L62 69L91 82L134 42L152 62L163 59L208 100L241 76L268 101L288 95L316 116L379 76L395 83L436 48L481 87L510 65L540 80V157H0Z"/>
        <path fill="var(--hill)" opacity=".62" d="M0 107L62 69L40 101L134 42L107 91L137 77L86 131ZM207 100L241 76L220 109L267 101L242 123ZM436 48L486 91L472 86L499 119L441 84L455 85Z"/>
        <path fill="var(--cloud)" opacity=".79" d="M90 83L134 42L152 62L163 59L188 82L166 70L156 77L139 60L144 78L133 68L117 85L121 68ZM224 91L241 76L258 92L241 84L238 89L236 85ZM395 83L436 48L474 81L440 63L449 78L428 65L411 83L416 74Z"/>
        <path fill="url(#${id}-haze)" opacity="var(--air)" d="M0 52H540V148H0Z"/>
        <path fill="var(--hill)" d="M0 75L41 88L68 83L114 105L152 99L226 126L255 123L287 133L332 119L353 120L395 96L427 101L461 83L502 89L540 68V157H0Z"/>
        <path fill="url(#${id}-haze)" opacity="var(--air)" d="M0 94H540V168H0Z"/>
        <g fill="var(--trees)">
          <path d="M0 100L178 149L225 153L241 157H0ZM540 99L390 145L330 153L311 157H540Z"/>
          ${trees(0, 179, 104, .27, 13)}${trees(390, 153, 149, -.31, 12)}
        </g>
      </g>
      <path fill="url(#${id}-lake)" d="M0 157H540V224H0Z"/>
      <use href="#${id}-land" opacity=".45" transform="translate(0 235.5) scale(1 -.5)"/>
      <path stroke="var(--cloud)" stroke-width=".8" opacity=".45" d="${repeat(60, () => `M${rnd(540)} ${157 + rnd(67)}h${rnd(32)}`)}"/>
      <path stroke="var(--light)" stroke-width="1.4" opacity="var(--sun)" d="${repeat(20, i => `M${302 + rnd(34)} ${157 + i * 3}h${4 + rnd(31)}`)}"/>
      <path fill="url(#${id}-haze)" opacity="var(--fog)" d="M0 0H540V177H0Z"/>
      <g fill="var(--shore)">
        <path d="M0 136L126 173L195 181L145 184L82 179L0 196ZM540 124L438 158L386 164L354 173L397 175L469 170L540 185Z"/>
        ${trees(0, 128, 141, .29, 27)}${trees(427, 115, 166, -.33, 25)}
        <path d="M376 166V153L386 143H409L418 153V165ZM372 154L386 140L401 154Z"/>
        <path fill="var(--cloud)" d="M370 154L386 139L411 140L422 154L410 143L387 142Z"/>
        <path fill="#ffd181" d="M382 154H386V161H382ZM400 154H404V159H400ZM408 154H412V159H408Z"/>
        <path d="M0 181L83 198L156 224H0ZM540 190L470 202L396 224H540Z"/>
        <use href="#${id}-pine" transform="translate(52 209) scale(1.31)"/>
        <use href="#${id}-pine" transform="translate(75 215) scale(.88)"/>
        <use href="#${id}-pine" transform="translate(487 215) scale(1.12)"/>
      </g>
      <g stroke="#effaff" style="transform:skewX(var(--angle));display:var(--falling)">${particles}</g>
    </svg>`;
    const svg = host.firstElementChild;
    const photo = svg.querySelector('image');
    photo.onload = () => photo.setAttribute('opacity', '1');
    photo.onerror = () => photo.setAttribute('opacity', '0');
    return svg;
  }

  const fraction = value => Math.min(1, Math.max(0, Number(value) || 0) / 100);
  function render(host, {type, intensity, wind, sky}) {
    if (!host) return;
    const svg = host.querySelector('svg.awp-art') || draw(host);
    const strength = fraction(intensity), breeze = fraction(wind);
    const preset = sky?.preset;
    const night = preset === 'night' || preset === 'starry';
    const storm = type === 'storm', snow = type === 'snow', fog = type === 'fog';
    const rain = type === 'rain' || storm;
    const clear = type === 'clear';
    const twilight = night ? palettes.night : preset === 'dusk' ? palettes.dusk : null;
    const colors = twilight || (Object.hasOwn(palettes, type) ? palettes[type] : palettes.clear);
    const vars = Object.fromEntries(tones.map((name, i) => [name, colors[i]]));
    if (sky?.kind === 'procedural' && (clear || twilight)) {
      if (/^#[0-9a-f]{6}$/i.test(sky.top)) vars.sky = sky.top;
      if (/^#[0-9a-f]{6}$/i.test(sky.bottom)) vars.horizon = sky.bottom;
    }
    const photo = svg.querySelector('image');
    const url = sky?.kind === 'image' && /^\/uploads\/sky\/[\w.-]+\.(jpg|jpeg|png)$/i.test(sky.url) ? sky.url : null;
    if (photo.getAttribute('href') !== url) {
      photo.setAttribute('opacity', '0');
      if (url) photo.setAttribute('href', url);
      else photo.removeAttribute('href');
    }
    const density = Math.min(1, strength * (storm ? 1.5 : 1));
    Object.assign(vars, {
      stars: night && clear ? (preset === 'starry' ? 1 : .32) : 0,
      moon: night ? 1 : 0,
      sun: clear && preset !== 'overcast' ? 1 : .14,
      cover: storm ? .88 : fog ? .66 : clear ? 0 : .55,
      clouds: !clear || url ? .18 : night ? .08 : preset === 'cloudy' ? .8 : .47,
      air: fog ? .97 : .55,
      fog: fog ? .42 + .54 * strength : storm ? .18 : 0,
      bolt: storm ? .66 + .34 * strength : 0,
      snow: snow ? 1 : 0, rain: rain ? .67 : 0,
      falling: snow || rain ? 'inline' : 'none',
      angle: (-breeze * 37) + 'deg', drift: (28 - breeze * 24) + 's',
      fall: (snow ? 3 - breeze : .59 - density * .19) + 's',
      layer0: .55 + .35 * density, layer1: Math.min(.8, density * 1.6),
      layer2: Math.max(0, density - .35)
    });
    for (const [name, value] of Object.entries(vars)) svg.style.setProperty('--' + name, value);
  }

  window.AdminWeatherPreview = { render };
})();
