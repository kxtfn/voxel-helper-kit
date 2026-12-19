import {existsSync,mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from "node:fs";
import {dirname,resolve,basename} from "node:path";
import {fileURLToPath} from "node:url";
import {isMainThread,parentPort,workerData} from "node:worker_threads";
import {inventory,verifyRelease,compareReleases} from "./releases.mjs";
import {configOf} from "./config.mjs";
import {sha256,readText} from "./files.mjs";
import {assetFiles,loadCatalog} from "./catalog.mjs";
import {partEditor} from "./parts.mjs";
import {review} from "./quality.mjs";
import {equipmentMetadata} from "./equipment_export.mjs";
import {robloxFiles} from "./roblox.mjs";
import {loadEffects} from "./effects.mjs";
import {editor} from "./effect_editor.mjs";
import {gallery} from "./gallery.mjs";
import {loot} from "./loot.mjs";
import {main as mapEditor} from "./dungeon_editor.mjs";
import {buildVariant,studioPresets,workbench} from "./workbench.mjs";

const json=data=>JSON.stringify(data,null,2)+"\n";
function put(file,bytes){
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,bytes,{flag:"wx"});
}

// Build in a private sibling directory. A failed build never replaces the last release.
export function buildProject(cfgOrPath,{check=false,preset=null,progress=()=>{}}={}){
  const config=configOf(cfgOrPath),root=resolve(config.paths.export,"releases");
  const started=performance.now();
  // Validate and snapshot configured presets before starting expensive exports.
  const presets=studioPresets(config);
  mkdirSync(root,{recursive:true});
  const dir=mkdtempSync(root+"/.build-");
  const cfg={...config,paths:{...config.paths,export:dir}};
  try{
    const edit=partEditor([],why=>{throw Error(why)});
    const catalog=loadCatalog(cfg,edit.transform,edit.trace);
    const summary=[];
    let completed=0;
    for(const id of catalog.ids){
      progress({step:id,completed,total:catalog.ids.length});
      const built=assetFiles(id,catalog,cfg);
      const {files,scene,base}=built;
      for(const [path,bytes] of Object.entries(files))put(path,bytes);
      const metadata=equipmentMetadata(id,cfg,catalog,scene);
      if(metadata)put(base+".equipment.json",json(metadata));
      for(const [ext,bytes] of Object.entries(robloxFiles(scene,cfg,edit.finish().parts)))
        put(dir+"/roblox/"+id+ext,bytes);
      const report=review(id,catalog,cfg,built);
      put(dir+"/quality/"+id+".json",json(report));
      summary.push({id,blocks:report.blocks,levels:report.exports,coplanar:report.conflicts.length});
      completed++;
    }
    progress({step:"Редакторы и проверка файлов",completed,total:catalog.ids.length});
    const jobs=Object.entries(cfg.generation.jobs??{});
    if(jobs.length)gallery(cfg);
    if(cfg.generation.loot)loot(cfg);
    for(const [id,job] of jobs)if(["dungeon","building"].includes(job.kind)){
      mapEditor([id],cfg,{perJob:true});
    }
    if(existsSync(cfg.paths.effects)){
      const specs=JSON.parse(readText(cfg.paths.effects));
      if(Object.keys(specs).length){
        const fx=loadEffects(cfg);
        for(const id of fx.ids){
          if(!/^[a-zA-Z0-9_-]+$/.test(id))throw Error(cfg.paths.effects+": invalid effect id "+id);
          put(dir+"/effects/"+id+".vhkfx",json(fx.build(id)));
        }
      }
    }
    editor(cfg);
    if(preset){
      const variant=buildVariant({...preset,roblox:true},cfg);
      for(const [name,bytes] of Object.entries(variant.files))
        put(dir+"/variant/"+name,Buffer.from(bytes,"base64"));
      put(dir+"/variant/"+variant.id+".preset.json",json(preset));
    }
    workbench(cfg,false,presets);
    progress({step:"Контрольные суммы",completed,total:catalog.ids.length});
    const files=inventory(dir);
    const manifest=json({schema:1,assets:summary,files});
    put(dir+"/manifest.json",manifest);
    const tag=sha256(manifest).slice(0,20),target=resolve(root,tag);
    progress({step:"Публикация в локальную папку",completed,total:catalog.ids.length});
    if(existsSync(target))verifyRelease(tag,config);
    else if(check)throw Error("Out of date: "+target);
    else {
      try{renameSync(dir,target)}
      catch(error){
        // A concurrent identical build may have published the same release first.
        if(!existsSync(target))throw error;
        verifyRelease(tag,config);
      }
    }
    return {folder:target,tag,assets:completed,files:files.length+1,
      bytes:files.reduce((n,f)=>n+f.size,Buffer.byteLength(manifest)),
      elapsedMs:Math.round(performance.now()-started),peakKiB:process.resourceUsage().maxRSS};
  }finally{
    if(dirname(dir)===root&&basename(dir).startsWith(".build-")&&existsSync(dir))
      rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}

if(!isMainThread&&workerData?.task==="studio-project"){
  try{
    const result=buildProject(workerData.cfg,{preset:workerData.preset,progress:status=>{
      if(Atomics.load(workerData.cancel,0))throw Error("Сборка остановлена");
      parentPort.postMessage(status);
    }});
    parentPort.postMessage({result});
  }catch(error){parentPort.postMessage({error:error.message})}
}else if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=process.argv.slice(2);
    if(args.length===2&&args[0]==="--verify")console.log(json(verifyRelease(args[1])));
    else if(args.length===3&&args[0]==="--diff")console.log(json(compareReleases(args[1],args[2])));
    else if(!args.length||(args.length===1&&args[0]==="--check"))
      console.log(buildProject(undefined,{check:args.includes("--check"),progress:s=>console.log(s.completed+"/"+s.total,s.step)}));
    else throw Error("Usage: node tools/project_build.mjs [--check | --verify ID | --diff FROM TO]");
  }catch(error){console.error(error.message);process.exitCode=1}
}
