'use strict';

module.exports = function fence(k, {height:h,length:L,variant}) {
  const {colors:[frame,body,trim,accent], level,random} = k;
  const wood = variant==='wood', stone=variant==='stone';
  const t = Math.min(0.2,h*0.112);
  const cap = t*(stone?1.92:1.54);
  const count = Math.max(1,Math.round(L/(1.55+random()*0.42)));
  const span = (L-cap)/count;
  const left = (cap-L)/2;
  const upright = (stone?1.47:1)*t;
  const fill = span-upright;
  const low = (0.15+random()*0.075)*h;
  const high = (0.662+random()*0.081)*h;
  const countFill = Math.max(2,Math.min(stone?4:6,Math.round(fill/(0.225+random()*0.072))));
  const step = fill/countFill;
  const col = Math.min(step*(wood?0.625:stone?0.44:0.17),t*(wood?1.22:stone?0.97:0.352));

  for(let i=0;i<=count;i++){
    const x = left+span*i;
    k.box(wood?body:frame,x,0.455*h,0,upright,h*0.91,upright);
    if(level || stone)k.box(frame,x,0.066*h,0,cap,0.132*h,cap);
    k.box(wood?frame:body,x,0.916*h,0,cap,h*0.058,cap);
    if(stone){
      k.box(trim,x,0.9725*h,0,upright*1.04,h*0.055,upright*1.04);
      if(level){
        for(const s of [-1,1])k.box(body,x,0.512*h,s*upright/2,upright*0.75,h*0.62,0.035*t);
      }
    } else {
      k.drum(wood?trim:accent,x,0.9725*h,0,cap*0.68,0.055*h,0.1,4,{y:Math.PI/4});
    }
    if(level===2)k.box(wood?frame:accent,x,0.846*h,0,upright*1.17,h*0.028,upright*1.17);
  }

  for(let i=0;i<count;i++){
    const x=left+span*(i+0.5);
    if(stone){
      k.box(frame,x,low/2,0,fill,low,t);
      k.box(trim,x,low,0,fill,0.064*h,1.22*t);
      k.box(body,x,high,0,fill,0.086*h,t);
      k.box(trim,x,high+h*0.055,0,fill,0.045*h,t*1.13);
    }else{
      for(const y of [low,high]){
        k.box(frame,x,y,wood?-0.155*t:0,fill,0.068*h,0.57*t);
      }
    }
    if(level && !wood && !stone)k.box(body,x,high-0.115*h,0,fill,0.026*h,0.41*t);

    for(let j=0;j<countFill;j++){
      const px=x+step*(j+0.5-countFill/2);
      if(wood){
        const top=h*(0.875-0.076*Math.sin((j+0.5)*Math.PI/countFill));
        k.box(j%2?trim:body,px,(top+0.067*h)/2,0.27*t,col,top-0.067*h,0.4*t);
        // The axis of the triangular prism follows the thickness of the board.
        k.drum(j%2?trim:body,px,top+0.022*h,0.27*t,col/Math.sqrt(3),0.4*t,1,3,{x:-Math.PI/2},0.044*h);
        if(level)for(const y of (level===2?[low,high]:[high])){
          k.drum(frame,px,y,0.475*t,0.073*t,0.05*t,1,6,{x:Math.PI/2});
        }
      }else if(stone){
        const mid=(low+high)/2;
        k.box(body,px,mid,0,col*0.68,high-low,col*0.68);
        if(level) {
          k.drum(body,px,low+h*0.134,0,col*0.7,h*0.214,0.46,8);
          k.drum(trim,px,high-h*0.101,0,col*0.35,h*0.132,1.9,8);
        }
        if(level===2)k.drum(trim,px,low+h*0.24,0,col*0.46,h*0.047,1,8);
      }else{
        k.box(body,px,0.447*h,0,col,h*0.72,col);
        k.drum(accent,px,0.857*h,0,col*1.08,h*0.116,0,4,{y:Math.PI/4});
        if(level)k.box(trim,px,0.79*h,0,col*1.6,h*0.027,col*1.6);
        if(level===2) {
          const d=Math.min(step*0.45,0.081*h);
          k.box(accent,px,(low+high)/2,0,d,d,col*1.23,{z:Math.PI/4});
        }
      }
    }
  }
};
