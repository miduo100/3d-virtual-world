(() => {
  'use strict';
  const api=window.CodeShelf ||= {};
  // These line drawings identify a category, never execute the block to draw a list item.
  const art={
    arrow:['#3363c9','#85baf7','M8 14 27 32 8 50H21L40 32 21 14ZM35 14 54 32 35 50H44L62 32 44 14Z'],
    castle:['#6850c2','#b19cff','M9 54V26L6 22V12H12V17H17V12H23V22L20 26V31H44V26L41 22V12H47V17H52V12H58V22L55 26V54H39V45A7 7 0 0 0 25 45V54ZM27 30V16L32 9 37 16V30M14 34V38M50 34V38'],
    building:['#306eab','#79c0ea','M6 48 28 59 58 45 36 34ZM14 43V24L28 30V50ZM28 50V30L39 24V45ZM23 20V12L38 6 51 12V42L44 45M38 23V18L51 12M23 12 38 18M14 24 24 19 39 24M19 32V35M23 34V37'],
    light:['#b87310','#ffbd57','M26 44C25 34 16 35 16 24A16 16 0 0 1 48 24C48 35 39 35 38 44ZM26 49H38M29 54H35M32 44V31L26 26M32 31 38 25M5 24H10M54 24H59M9 8 13 12M51 12 55 8'],
    effect:['#8251bf','#df98fd','M29 11Q31 30 50 33Q31 35 29 54Q27 35 8 33Q27 30 29 11ZM49 6Q50 14 58 15Q50 16 49 24Q48 16 40 15Q48 14 49 6ZM10 13V21M6 17H14M49 46V56M44 51H54'],
    plant:['#178764','#73ce8c','M32 7 48 28H41L54 46H10L23 28H16ZM32 58V23M23 34 32 40 42 33M24 58H40'],
    prop:['#1a829b','#7fdbde','M9 40 32 29 55 40 32 52ZM9 40V46L32 58 55 46V40M32 52V58M19 14 32 7 45 14 32 21ZM19 14V29L32 36 45 29V14M32 21V36'],
    bike:['#317e9b','#7ecfe5','M24 42A10 10 0 1 1 4 42A10 10 0 1 1 24 42ZM60 42A10 10 0 1 1 40 42A10 10 0 1 1 60 42ZM14 42 26 24H44L32 42ZM32 42 23 17M18 17H28M50 42 42 13H49'],
    cloud:['#416cb3','#8bbdff','M16 44A10 10 0 0 1 15 24A16 16 0 0 1 46 22A11 11 0 0 1 48 44ZM25 24 19 30 25 36M38 24 44 30 38 36M34 22 30 38'],
    other:['#596d9e','#a3b7df','M22 17 7 32 22 47M42 17 57 32 42 47M37 10 27 54']
  };
  api.fallback=(b)=>{
    const key=[['arrow',/箭头|arrow/i],['castle',/城堡|宫殿|castle/i],['light',/灯|light/i],
      ['bike',/自行车|bike/i],['cloud',/云|cloud/i]].find(([,r])=>r.test(b.name))?.[0]||b.category;
    const [ink,tint,d]=art[key]||art.other;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const path=document.createElementNS(svg.namespaceURI,'path');
    svg.setAttribute('viewBox','0 0 64 64');
    svg.setAttribute('aria-hidden','true');
    svg.classList.add('cs-glyph');
    svg.style.color=ink;
    path.setAttribute('d',d);
    path.setAttribute('fill',tint);
    path.setAttribute('fill-opacity','.35');
    svg.append(path);
    return svg;
  };
})();
