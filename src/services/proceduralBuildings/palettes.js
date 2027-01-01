'use strict';

// 对外保留 CSS 色值供后台色卡使用。结构生成不读取色值、不因换色推进随机数。
function swatch(name, wall, roof, timber, accent, linen) {
  return { name, wall, roof, timber, accent, linen };
}

const palettes = {
  jiangnan: [
    swatch('松绿瓦', '#f2d5a7', '#316663', '#81432f', '#cf5740', '#ffedc2'),
    swatch('赤陶瓦', '#f3e0c8', '#a74a38', '#674230', '#388679', '#ffe2a7'),
    swatch('青灰瓦', '#e1e4d6', '#3b496b', '#3e4665', '#d78b2e', '#fff1c9'),
    swatch('紫棕瓦', '#ebc9bc', '#724659', '#593d41', '#668557', '#ffe7c7')
  ],
  european: [
    swatch('砖红', '#ffe1ae', '#a74f3b', '#514240', '#376d5b', '#fff0ce'),
    swatch('海港', '#f1b794', '#365971', '#3d3b45', '#ab493c', '#fff5db'),
    swatch('鼠尾草', '#b7c7ac', '#614850', '#554642', '#2c615d', '#fcf4da'),
    swatch('薰衣草', '#d4bfd1', '#49455e', '#3d3945', '#a56045', '#fff1d8')
  ],
  modern: [
    swatch('原木', '#edeae1', '#48565d', '#a0643c', '#348577', '#fff8e8'),
    swatch('奶油', '#f4dbc1', '#735642', '#855e50', '#bb583e', '#fff2dc'),
    swatch('雾蓝', '#c1d1d5', '#31465b', '#475a65', '#dd9348', '#f4f8fc'),
    swatch('冷灰', '#686e74', '#26303b', '#b2895b', '#5ac9b5', '#f2f0e1')
  ],
  future: [
    swatch('冰蓝', '#344969', '#14243d', '#58718f', '#44f6fd', '#d0f9ff'),
    swatch('紫晶', '#443665', '#1c1939', '#845d8b', '#fc73bb', '#f9def8'),
    swatch('琥珀', '#564648', '#221e2a', '#a88166', '#ffaf42', '#fff0be'),
    swatch('极光', '#1f4850', '#101d2a', '#48757b', '#49f4a2', '#dcfff1')
  ]
};

function colors({ style, palette }) {
  const p = {};
  for (const [key, hex] of Object.entries(palettes[style][palette])) {
    if (key !== 'name') p[key] = parseInt(hex.slice(1), 16);
  }
  p.glass = { jiangnan: 0x55808b, european: 0x5c7889, modern: 0x548294, future: 0x10273a }[style];
  p.frame = style === 'european' ? p.linen : style === 'jiangnan' ? p.timber : p.roof;
  p.stone = style === 'future' ? p.timber : 0x988b7d;
  p.gold = style === 'future' ? p.accent : 0xf8bd57;
  return p;
}

module.exports = { palettes, colors };
