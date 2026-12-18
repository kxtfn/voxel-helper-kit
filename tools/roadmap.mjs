import { readFileSync } from "node:fs";
import { configOf } from "./config.mjs";
import { readText, writeOrCheck } from "./files.mjs";

export function roadmap(cfgOrPath,check=false) {
  const cfg=configOf(cfgOrPath),base=cfg.paths.export;
  const {hero,level,lineup}=cfg.generation?.roadmap??{};
  for(const [key,value] of Object.entries({hero,level,...(lineup===undefined?{}:{lineup})}))
    if(typeof value!=="string"||!/^[a-z0-9][a-z0-9_-]*$/i.test(value))throw Error("voxel.config.json: invalid generation.roadmap."+key);
  const png=path=>"data:image/png;base64,"+readFileSync(path+".png").toString("base64");
  const pictures={};
  for(const key of ["sharp","micro","soft","custom"]){
    const path=base+"/edges/"+key+"/catalog/"+hero;
    pictures[key]={image:png(path),triangles:JSON.parse(readText(path+".vhkscene")).triangles};
  }
  const plan=JSON.parse(readText(base+"/catalog/"+level+".map.json"));
  const stages=JSON.parse(readText(new URL("../docs/roadmap.json",import.meta.url)));
  const data={hero,level,lineup:lineup?png(base+"/"+lineup+"/Lineup"):null,stages,pictures,edges:cfg.edges,levelImage:png(base+"/catalog/"+level),
    levels:plan.plan.landings.length,stairs:plan.plan.stairs.length,route:plan.route.length};
  const page=readText(new URL("./roadmap.html",import.meta.url)).replace("/*DATA*/",()=>JSON.stringify(data).replaceAll("<","\\u003c"));
  const file=base+"/Roadmap.html";
  if(writeOrCheck({[file]:page},check).length&&check)throw Error("Out of date: "+file);
  return file;
}
if(process.argv[1]?.endsWith("roadmap.mjs")){
  try{console.log(roadmap(undefined,process.argv.includes("--check")))}
  catch(e){console.error(e.message);process.exitCode=1}
}
