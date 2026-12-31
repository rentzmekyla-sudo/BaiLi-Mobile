'use strict';

// The image and its pointer listeners belong to one sheet. Release the resize
// listener both on close and when another sheet (e.g. API settings) replaces it.
let stopArtResize=null;
function detachArtZoom(){
  if(stopArtResize)stopArtResize();
  stopArtResize=null;
}
function attachArtZoom(stage,img){
  const bar=sheet.querySelector('.artZoomBar'),hint=sheet.querySelector('.artZoomHint');
  const [minus,reset,plus]=bar.querySelectorAll('button');
  const points=new Map(),maxScale=6;
  let scale=1,x=0,y=0,box,w,h,tap,lastTap;
  bar.hidden=hint.hidden=false;

  // Positions are in CSS pixels relative to the centre of the fitted picture.
  const limit=(value,extra)=>extra>0?Math.max(-extra/2,Math.min(extra/2,value)):0;
  function render(){
    x=limit(x,w*scale-box.width);
    y=limit(y,h*scale-box.height);
    img.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';
    const label=Number(scale.toFixed(2))+'×';
    if(reset.textContent!==label)reset.textContent=label;
    minus.disabled=reset.disabled=scale===1;
    plus.disabled=scale===maxScale;
    const tip=scale===1?'双指缩放 · 双击放大':'单指拖动 · 双击还原';
    if(hint.textContent!==tip)hint.textContent=tip;
  }
  function fit(){
    box=stage.getBoundingClientRect();
    const ratio=Math.min(box.width/img.naturalWidth,box.height/img.naturalHeight);
    w=img.naturalWidth*ratio;h=img.naturalHeight*ratio;
    img.style.width=w+'px';img.style.height=h+'px';
    points.clear();tap=lastTap=null;
    x=y=0;scale=1;render();
  }
  function move(next,from,to){
    // Keep the same image point under the midpoint as both fingers move.
    next=Math.min(maxScale,Math.max(1,next));
    x=to.x+(x-from.x)*next/scale;
    y=to.y+(y-from.y)*next/scale;
    scale=next;render();
  }
  const centre={x:0,y:0};
  minus.onclick=()=>move(scale/1.5,centre,centre);
  plus.onclick=()=>move(scale*1.5,centre,centre);
  reset.onclick=fit;
  const point=e=>({x:e.clientX-box.left-box.width/2,y:e.clientY-box.top-box.height/2});
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  function gesture(){
    const [a,b]=points.values();
    return b?{x:(a.x+b.x)/2,y:(a.y+b.y)/2,span:Math.max(1,distance(a,b))}:a;
  }
  stage.onpointerdown=e=>{
    if(e.button!==0||points.size>=2)return;
    stage.setPointerCapture(e.pointerId);
    const p=point(e);
    points.set(e.pointerId,p);
    if(points.size===1)tap={...p,time:e.timeStamp};
    else tap=lastTap=null;
  };
  stage.onpointermove=e=>{
    if(!points.has(e.pointerId))return;
    const before=gesture(),p=point(e);
    points.set(e.pointerId,p);
    if(tap&&distance(p,tap)>10)tap=lastTap=null;
    const after=gesture();
    move(before.span?scale*after.span/before.span:scale,before,after);
  };
  stage.onpointerup=e=>{
    if(!points.delete(e.pointerId))return;
    const p=point(e);
    if(tap&&e.timeStamp-tap.time<300&&distance(p,tap)<=10){
      if(lastTap&&e.timeStamp-lastTap.time<330&&distance(p,lastTap)<32){
        move(scale>1?1:2.5,p,p);
        lastTap=null;
      }else lastTap={...p,time:e.timeStamp};
    }else lastTap=null;
    tap=null;
  };
  stage.onlostpointercapture=stage.onpointercancel=e=>{
    if(points.delete(e.pointerId))tap=lastTap=null;
  };
  stage.oncontextmenu=e=>e.preventDefault();
  fit();
  if(window.ResizeObserver){
    const observer=new ResizeObserver(()=>{
      const rect=stage.getBoundingClientRect();
      if(rect.width!==box.width||rect.height!==box.height)fit();
    });
    observer.observe(stage);
    stopArtResize=()=>observer.disconnect();
  }else{
    window.addEventListener('resize',fit);
    stopArtResize=()=>window.removeEventListener('resize',fit);
  }
}
