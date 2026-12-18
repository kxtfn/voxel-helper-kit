import { configOf } from "./config.mjs";
import { readText, writeOrCheck } from "./files.mjs";
import { preview, ribbon, triangles } from "./effect_preview.mjs";
import { movingBoxes } from "./orbit.mjs";
import { studioFrame } from "./studio.mjs";
import { encodePNG } from "./png.mjs";
import { camera } from "./voxel_render.mjs";

export function editorData(cfgOrPath){
  const cfg=configOf(cfgOrPath),specs=JSON.parse(readText(cfg.paths.effects));
  const size=448,items=[];
  for(const [id,spec] of Object.entries(specs)){
    if(!spec.cue)continue;
    const {scene,mesh,view,point,duration}=preview(id,cfg);
    const count=Math.ceil(duration*spec.fps);
    const frames=Array.from({length:count},(_,i)=>{
      const boxes=movingBoxes(scene,duration*i/count);
      const img=studioFrame(mesh,scene.restBoxes,boxes,view,{width:size,height:size,edges:false,
        shadow:false,background:"#141D30"});
      return encodePNG(size,size,img.rgba).toString("base64");
    });
    const path=Array.from({length:count*4+1},(_,i)=>point(duration*i/(count*4)));
    items.push({id,duration,frames,path,camera:camera(view,size,size)});
  }
  if(!items.length)throw Error(cfg.paths.effects+": no effect with a cue");
  return {size,items,specs,cfg:{defaultGrid:cfg.defaultGrid,unityUnitsPerStud:cfg.unityUnitsPerStud,paths:{effects:"effects.json"}}};
}

export function editorPage(data){
  const source=file=>readText(new URL(file,import.meta.url));
  const engine=["aura.mjs","effect_geometry.mjs"].map(file=>source(file)
    .replace(/^import .*$/gm,"").replaceAll("export function ","function ")).join("\n");
  const script=[engine,triangles.toString(),ribbon.toString()].join("\n").replaceAll("\r\n","\n");
  return source("effect_editor.html").replace("/*ENGINE*/",()=>script)
    .replace("/*DATA*/",()=>JSON.stringify(data).replaceAll("<","\\u003c"));
}

export function editor(cfgOrPath,check=false){
  const cfg=configOf(cfgOrPath),file=cfg.paths.export+"/Effects.html";
  const changed=writeOrCheck({[file]:editorPage(editorData(cfg))},check);
  if(check&&changed.length)throw Error("Out of date: "+file);
  return file;
}
if(process.argv[1]?.endsWith("effect_editor.mjs")){
  try{console.log(editor(undefined,process.argv.includes("--check")))}
  catch(e){console.error(e.message);process.exitCode=1}
}
