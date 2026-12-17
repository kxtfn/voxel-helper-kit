import {fileURLToPath} from "node:url";
import {configOf} from "./config.mjs";
import {readText,writeOrCheck} from "./files.mjs";
import {inspectPlan,planDungeon} from "./dungeon.mjs";
import {main as catalog} from "./catalog.mjs";

export function main(argv,cfgOrPath){
  const cfg=configOf(cfgOrPath),check=argv.includes("--check");
  const args=argv.filter(x=>x!=="--check"),[id,flag,file]=args;
  const job=cfg.generation?.jobs?.[id];
  if(job?.kind!=="dungeon" || !(args.length===1 || (args.length===3&&flag==="--build")))
    throw Error(cfg.file+": expected dungeon id [--build plan.json] [--check]");
  if(file){
    let plan;
    try{
      const data=JSON.parse(readText(file));
      plan=data.plan??data;
      inspectPlan(plan);
    }catch(e){throw Error(file+": "+e.message);}
    const generation={...cfg.generation,jobs:{...cfg.generation.jobs,[id]:{...job,plan}}};
    return catalog([id,...(check?["--check"]:[])],{...cfg,generation,paths:{...cfg.paths,export:cfg.paths.export+"/custom"}});
  }
  inspectPlan(job.plan??planDungeon(job));
  const html=readText(fileURLToPath(new URL("./dungeon_editor.html",import.meta.url)))
    .replace("/*PLANNER*/",()=>[planDungeon,inspectPlan].join("\n").replace(/\r\n/g,"\n"))
    .replace("/*JOB*/",()=>JSON.stringify({id,job}).replaceAll("<","\\u003c"));
  const path=cfg.paths.export+"/DungeonEditor.html";
  if(writeOrCheck({[path]:html},check).length&&check)throw Error("Out of date: "+path);
  return path;
}
if(process.argv[1]?.endsWith("dungeon_editor.mjs")){
  try{const path=main(process.argv.slice(2));if(path)console.log(path);}
  catch(e){console.error(e.message);process.exitCode=1;}
}
