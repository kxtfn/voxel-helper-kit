// The editor uses real exported polygons, but keeps source indices out of game files.
export function pickingData(scene,mesh){
  const handles=[],ids=new Map(),vertices=[];
  const low=[Infinity,Infinity,Infinity],high=low.map(v=>-v);
  for(const face of mesh.faces){
    const box=scene.restBoxes[face.box],p=box.pick;
    const key=[p.part,p.copy,p.mirror,p.instance].join("/");
    if(!ids.has(key)){
      ids.set(key,handles.length);
      handles.push({...p,lo:low.map(()=>Infinity),hi:low.map(()=>-Infinity)});
    }
    const index=ids.get(key),handle=handles[index];
    const gain=box.material==="neon"?1.5:.72+.25*face.n[1]-.12*face.n[2]-.1*face.n[0];
    const rgb=parseInt(box.color.slice(1),16);
    const color=[16,8,0].reduce((c,k)=>(c<<8)|Math.min(255,Math.round(((rgb>>k)&255)*gain)),0);
    vertices.push(index,color,face.world.length);
    for(const point of face.world)for(let k=0;k<3;k++){
      const n=point[k];
      vertices.push(Math.round(n*1e6)/1e6);
      handle.lo[k]=Math.min(handle.lo[k],n);
      handle.hi[k]=Math.max(handle.hi[k],n);
      low[k]=Math.min(low[k],n);
      high[k]=Math.max(high[k],n);
    }
  }
  for(const h of handles){
    h.center=h.lo.map((v,k)=>(v+h.hi[k])/2);
    delete h.lo;delete h.hi;
  }
  return {handles,vertices,center:low.map((v,k)=>(v+high[k])/2),extent:Math.max(...low.map((v,k)=>high[k]-v))};
}

// Self-contained for embedding into the offline workbench, no browser dependencies until mounted.
export function pickCanvas(canvas,model,onPick,onMove){
  const ctx=canvas.getContext("2d");
  const width=canvas.width,height=canvas.height;
  const pixels=ctx.createImageData(width,height),rgba=pixels.data;
  const depth=new Float32Array(width*height),owner=new Int32Array(depth.length);
  const {handles,vertices,center,extent}=model;
  const colors=["#cf3541","#08735d","#315ac0"];
  let yaw=.65,pitch=.38,zoom=1,selected=-1,drag=null,pan=[0,0],tools=[];
  const shifts=handles.map(()=>[0,0,0]);
  function triangle(a,b,c,id,color){
    const x0=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0]))),x1=Math.min(width-1,Math.ceil(Math.max(a[0],b[0],c[0])));
    const y0=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1]))),y1=Math.min(height-1,Math.ceil(Math.max(a[1],b[1],c[1])));
    const dx=b[0]-a[0],dy=b[1]-a[1],ex=c[0]-a[0],ey=c[1]-a[1],area=dx*ey-dy*ex;
    if(Math.abs(area)<1e-8)return;
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      const px=x+.5-a[0],py=y+.5-a[1];
      const u=(px*ey-py*ex)/area,v=(py*dx-px*dy)/area;
      if(u<0||v<0||u+v>1)continue;
      const z=a[2]+u*(b[2]-a[2])+v*(c[2]-a[2]),n=y*width+x;
      if(depth[n]>=z)continue;
      owner[n]=id;depth[n]=z;
      rgba[4*n]=color>>16;rgba[4*n+1]=(color>>8)&255;rgba[4*n+2]=color&255;rgba[4*n+3]=255;
    }
  }
  function draw(){
    const scale=zoom*width*.67/extent;
    const co=Math.cos(yaw),si=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
    function project(x,y,z){
      const front=si*x-co*z;
      return [(co*x+si*z)*scale,(sp*front-cp*y)*scale,cp*front+sp*y];
    }
    const delta=handles.map((h,i)=>h.center.map((_,k)=>shifts[i].reduce((v,n,j)=>v+n*h.axes[j][k],-center[k])));
    const point=(d,x,y,z)=>{
      const p=project(x+d[0],y+d[1],z+d[2]);
      p[0]+=width/2+pan[0];p[1]+=height/2+pan[1];
      return p;
    };
    rgba.fill(0);depth.fill(-Infinity);owner.fill(-1);
    let at=0;
    while(at<vertices.length){
      const id=vertices[at++],color=vertices[at++],count=vertices[at++];
      let first,previous;
      for(let j=0;j<count;j++){
        const p=point(delta[id],vertices[at++],vertices[at++],vertices[at++]);
        if(!j)first=p;
        if(j>=2)triangle(first,previous,p,id,color);
        previous=p;
      }
    }
    tools=[];
    if(selected>=0)for(let n=0;n<owner.length;n++)if(owner[n]===selected){
      const edge=owner[n-1]!==selected||owner[n+1]!==selected||owner[n-width]!==selected||owner[n+width]!==selected;
      for(let k=0;k<3;k++)rgba[4*n+k]=edge?[0,255,225][k]:rgba[4*n+k]*.75+[0,56,48][k];
    }
    ctx.putImageData(pixels,0,0);
    if(selected<0)return;
    const h=handles[selected],p=point(delta[selected],...h.center);
    ctx.font="bold 17px sans-serif";ctx.textAlign="center";ctx.textBaseline="middle";
    for(const [k,axis] of h.axes.entries()){
      const [x,y]=project(...axis),len=Math.hypot(x,y);
      if(len<.1)continue;
      const a=p[0]+x/len*80,b=p[1]+y/len*80;
      tools.push({k,x:a,y:b,vx:x,vy:y});
      ctx.beginPath();ctx.moveTo(p[0],p[1]);ctx.lineTo(a,b);
      ctx.strokeStyle="#fff";ctx.lineWidth=7;ctx.stroke();
      ctx.strokeStyle=colors[k];ctx.lineWidth=4;ctx.stroke();
      ctx.beginPath();ctx.arc(a,b,15,0,Math.PI*2);ctx.fillStyle=colors[k];ctx.fill();
      ctx.fillStyle="#fff";ctx.fillText("XYZ"[k],a,b);
    }
  }
  function position(e){
    const rect=canvas.getBoundingClientRect();
    return [(e.clientX-rect.left)*width/rect.width,(e.clientY-rect.top)*height/rect.height];
  }
  function shift(k,n){
    const h=handles[selected];
    handles.forEach((g,i)=>{if(g.part===h.part&&g.copy===h.copy)shifts[i][k]=n});
  }
  canvas.onpointerdown=e=>{
    if(drag||e.button>1)return;
    const [x,y]=position(e);
    const tool=tools.find(t=>Math.hypot(t.x-x,t.y-y)<21);
    drag={x,y,tool,yaw,pitch,pan,move:e.shiftKey||e.button===1,uid:e.pointerId,
      start:tool?shifts[selected][tool.k]:0,distance:0};
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove=e=>{
    if(!drag||e.pointerId!==drag.uid)return;
    const [x,y]=position(e),dx=x-drag.x,dy=y-drag.y,t=drag.tool;
    if(t){
      drag.distance=Math.round((dx*t.vx+dy*t.vy)/(t.vx*t.vx+t.vy*t.vy));
      shift(t.k,drag.start+drag.distance);
    }else if(drag.move)pan=[drag.pan[0]+dx,drag.pan[1]+dy];
    else{
      yaw=drag.yaw-dx/110;pitch=Math.max(-1.5,Math.min(1.5,drag.pitch+dy/110));
    }
    draw();
  };
  canvas.onpointerup=e=>{
    if(!drag||e.pointerId!==drag.uid)return;
    const d=drag;drag=null;
    const [x,y]=position(e);
    if(d.tool){
      if(d.distance&&!onMove(handles[selected],d.tool.k,d.distance))shift(d.tool.k,d.start);
    }else if(!d.move&&Math.hypot(x-d.x,y-d.y)<5){
      selected=owner[Math.floor(y)*width+Math.floor(x)]??-1;
      if(selected>=0)onPick(handles[selected]);
    }
    draw();
  };
  canvas.onpointercancel=canvas.onlostpointercapture=()=>{
    if(drag?.tool)shift(drag.tool.k,drag.start);
    drag=null;draw();
  };
  canvas.onwheel=e=>{
    e.preventDefault();
    const [x,y]=position(e),next=Math.max(.4,Math.min(18,zoom*Math.exp(-e.deltaY*.001)));
    pan=pan.map((v,i)=>v+([x-width/2,y-height/2][i]-v)*(1-next/zoom));
    zoom=next;draw();
  };
  draw();
  return {
    reset(){zoom=1;yaw=.65;pitch=.38;pan=[0,0];draw()},
    sync(part,copy,changes){
      if(handles[selected]?.part!==part||handles[selected].copy!==copy)
        selected=handles.findIndex(h=>h.part===part&&h.copy===copy);
      handles.forEach((h,i)=>{shifts[i]=changes(h.part,h.copy)});
      draw();
    }
  };
}
