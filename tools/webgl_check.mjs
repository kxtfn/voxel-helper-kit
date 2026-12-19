import {join} from "node:path";
import {configOf} from "./config.mjs";
import {readText,writeOrCheck} from "./files.mjs";
import {gallery} from "./gallery.mjs";

// Runs inside the exported viewer. Read pixels immediately after drawing:
// WebGL is allowed to discard the drawing buffer after compositing.
async function probe(){
  const results=[];
  // Keep Chromium's virtual clock from skipping over pending bitmap decodes.
  const timer=setInterval(()=>{},1);
  let current="WebGL 2";
  function frame(){
    draw(0);
    const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
    const pixels=new Uint8Array(w*h*4);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    const error=gl.getError();
    if(error||gl.isContextLost())throw Error("WebGL error "+error);
    let visible=0;
    for(let i=3;i<pixels.length;i+=4)if(pixels[i])visible++;
    if(!visible)throw Error("Empty frame");
    return {visible,pixels};
  }
  try{
    if(!gl)throw Error("No WebGL 2 context");
    canvas.style.width=canvas.style.height="320px";
    grid.checked=false;
    for(const item of items)for(const low of item.lod?[false,true]:[false]){
      current=item.id+(low?".lod1":"");
      document.title=current;
      await show(item,null,low);
      if(!draw||canvas.hidden||document.body.dataset.ready!==current)throw Error($("#hint").textContent);
      play(false);
      const {visible,pixels}=frame();
      let moved=false;
      for(let i=0;i<clips.length&&!moved;i++){
        clips.selectedIndex=i;
        position=0;
        const start=i===0?pixels:frame().pixels;
        for(const phase of [.25,.5,.75]){
          position=phase;
          if(frame().pixels.some((v,j)=>v!==start[j])){moved=true;break}
        }
      }
      results.push({id:current,visible,clips:clips.length,moved});
      if(clips.length&&!moved)throw Error("No visible animation at sampled phases");
    }
    if(!results.length)throw Error("Empty gallery");
    finish({ok:true,results});
  }catch(e){finish({ok:false,current,error:e.message,results})}
  function finish(report){
    clearInterval(timer);
    const output=document.createElement("pre");
    output.id="webgl-report";
    output.textContent=JSON.stringify(report,null,2);
    document.documentElement.replaceChildren(output);
  }
}

export function webglCheckPage(source){
  const boot='$("nav").firstChild.click();requestAnimationFrame(tick);';
  const start=source.lastIndexOf(boot);
  if(start<0)throw Error("Gallery.html: cannot find gallery startup");
  return source.slice(0,start)+"("+probe.toString().replaceAll("\r\n","\n")+")();"+source.slice(start+boot.length);
}

export function webglCheck(cfgOrPath){
  const cfg=configOf(cfgOrPath);
  const source=readText(gallery(cfg,true));
  const file=join(cfg.paths.export,"WebGLCheck.html");
  writeOrCheck({[file]:webglCheckPage(source)});
  return file;
}

if(process.argv[1]?.endsWith("webgl_check.mjs"))console.log(webglCheck());
