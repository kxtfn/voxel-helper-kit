import {fileURLToPath} from "node:url";
import {configOf} from "./config.mjs";
import {readText,writeOrCheck} from "./files.mjs";
import {inspectPlan,planDungeon} from "./dungeon.mjs";
import {main as catalog} from "./catalog.mjs";
import {buildingEntries,buildingPlan} from "./building.mjs";
import {generationRandom} from "./generation.mjs";
import {fnv1a32} from "./colors.mjs";

export function main(argv,cfgOrPath,options={}){
  const cfg=configOf(cfgOrPath),check=argv.includes("--check");
  const args=argv.filter(x=>x!=="--check"),[id,flag,file]=args;
  if(options.perJob&&!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id))throw Error(cfg.file+": invalid map id "+id);
  const job=cfg.generation?.jobs?.[id];
  const building=job?.kind==="building";
  if((!building&&job?.kind!=="dungeon") || !(args.length===1 || (args.length===3&&flag==="--build")))
    throw Error(cfg.file+": expected dungeon or building id [--build plan.json] [--check]");
  const models=building?Object.keys(JSON.parse(readText(cfg.paths.catalog)).models):[];
  const seed=fnv1a32(job.seed);
  function validate(plan){
    if(!building)return inspectPlan(plan);
    if(!Number.isSafeInteger(job.seed))throw Error("expected integer seed");
    const known=Object.fromEntries(models.map(name=>[name,true]));
    return buildingEntries({...job,plan},known,generationRandom(seed),why=>{throw Error(why)}).plan;
  }
  if(file){
    let plan;
    try{
      const data=JSON.parse(readText(file));
      plan=data.plan??data;
      validate(plan);
    }catch(e){throw Error(file+": "+e.message);}
    const generation={...cfg.generation,jobs:{...cfg.generation.jobs,[id]:{...job,plan}}};
    return catalog([id,...(check?["--check"]:[])],{...cfg,generation,paths:{...cfg.paths,export:cfg.paths.export+"/custom"}});
  }
  try{validate(building?job.plan:job.plan??planDungeon(job))}
  catch(error){throw Error(cfg.file+": generation.jobs."+id+": "+error.message)}
  const functions=building?[generationRandom,buildingPlan,buildingEntries]:[planDungeon,inspectPlan];
  const template=building?"./building_editor.html":"./dungeon_editor.html";
  const html=readText(fileURLToPath(new URL(template,import.meta.url)))
    .replace("/*PLANNER*/",()=>functions.join("\n").replace(/\r\n/g,"\n"))
    .replace("/*JOB*/",()=>JSON.stringify(building?{id,job,models,seed}:{id,job}).replaceAll("<","\\u003c"));
  const path=options.perJob?cfg.paths.export+"/maps/"+id+".html":
    cfg.paths.export+(building?"/BuildingEditor.html":"/DungeonEditor.html");
  if(writeOrCheck({[path]:html},check).length&&check)throw Error("Out of date: "+path);
  return path;
}
if(process.argv[1]?.endsWith("dungeon_editor.mjs")){
  try{const path=main(process.argv.slice(2));if(path)console.log(path);}
  catch(e){console.error(e.message);process.exitCode=1;}
}
