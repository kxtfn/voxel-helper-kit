import { existsSync,readFileSync,writeFileSync,mkdirSync } from "node:fs";
import { outfits } from "./wardrobe.mjs";
import { loadCatalog } from "./catalog.mjs";
import { movingBoxes } from "./orbit.mjs";
import { viewFor } from "./art_preview.mjs";
import { buildMesh } from "./scene.mjs";
import { studioFrame } from "./studio.mjs";
import { encodePNG } from "./png.mjs";
import { renderRGBA } from "./voxel_render.mjs";

// Vary one selector at a time, keeping camera, ground and the other items fixed.
export function lineup(set,key,cfgOrPath,check=false){
  const cfg=outfits(cfgOrPath,set),catalog=loadCatalog(cfg);
  const jobs=Object.entries(cfg.generation.jobs),first=jobs[0][1];
  if(!Object.hasOwn(first.selection,key))throw Error(cfg.file+": unknown selector "+key);
  const frames=jobs.filter(([,job])=>job.hero===first.hero&&Object.keys(first.selection)
    .every(k=>k===key||job.selection[k]===first.selection[k])).map(([id])=>{
      const scene=catalog.build(id);
      return {scene,pose:scene.clipName?movingBoxes(scene,0):scene.restBoxes};
    });
  const w=384,h=512,width=w*frames.length;
  const camera=viewFor(frames.flatMap(f=>f.pose),"34",w/h);
  const sheet=Buffer.alloc(width*h*4);
  for(const [i,{scene,pose}] of frames.entries()){
    const mesh=buildMesh(scene),opts={width:w,height:h,edges:false};
    const image=mesh.maps?studioFrame(mesh,scene.restBoxes,pose,camera,opts):renderRGBA(pose,camera,opts);
    const pixels=Buffer.from(image.rgba);
    for(let y=0;y<h;y++)pixels.copy(sheet,4*(width*y+i*w),4*w*y,4*w*(y+1));
  }
  const bytes=encodePNG(width,h,sheet),file=cfg.paths.export+"/Lineup.png";
  if(!existsSync(file)||!readFileSync(file).equals(bytes)){
    if(check)throw Error("Out of date: "+file);
    mkdirSync(cfg.paths.export,{recursive:true});
    writeFileSync(file,bytes);
  }
  return file;
}
if(process.argv[1]?.endsWith("lineup.mjs")){
  try{console.log(lineup(process.argv[2],process.argv[3],undefined,process.argv.includes("--check")))}
  catch(e){console.error(e.message);process.exitCode=1}
}
