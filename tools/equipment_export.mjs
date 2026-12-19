import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { configOf } from "./config.mjs";
import { readText } from "./files.mjs";
import { assetFiles, loadCatalog } from "./catalog.mjs";
import { groupPivot } from "./pose.mjs";
import { turnY } from "./bb2glb.mjs";

function definitions(cfg){
  try {
    const data=JSON.parse(readText(cfg.paths.catalog));
    if(!data?.models||typeof data.models!=="object"||Array.isArray(data.models))
      throw Error("expected models dictionary");
    return data.models;
  } catch(error){throw Error(cfg.paths.catalog+": "+error.message)}
}

export function equipmentIds(cfgOrPath){
  const models=definitions(configOf(cfgOrPath));
  return Object.keys(models).filter(id=>models[id]?.slot!==undefined).sort();
}

// Keep slot compatibility separate from the configured, possibly paired, outfit choices.
function bindings(id,catalog,cfg){
  const result=[];
  const mount=(entry,scale=entry.scale??1)=>({
    part:entry.name,attach:entry.attach,at:entry.at??[0,0,0],yaw:entry.yaw??0,
    fit:entry.fit??[1,1,1],scale,...(entry.collider?{collider:true}:{})
  });
  for(const [job,record] of Object.entries(catalog.records)){
    if(!["loadout","assembly"].includes(record.kind))continue;
    const mounts=record.entries.filter(e=>e.attach&&e.asset===id).map(e=>mount(e));
    if(mounts.length)result.push({job,mounts});
  }
  const {wardrobe,fittings}=cfg.generation;
  for(const [set,options] of Object.entries({wardrobe,...fittings})){
    for(const [key,slot] of Object.entries(options?.slots??{})){
      if(slot.type==="physique"||!Object.hasOwn(slot.items??{},id))continue;
      const {scale,action}=slot.items[id];
      for(const job of options.heroes){
        const entries=catalog.records[job]?.entries;
        // A Studio fitting may contain only the selected outfit's job.
        if(!entries)continue;
        const mounts=(slot.targets??[key]).map(part=>{
          const entry=entries.find(e=>e.name===part&&e.attach);
          if(!entry||!Number.isFinite(scale)||scale<=0)
            throw Error(cfg.file+": "+set+"/"+job+"/"+part+": invalid mount or scale for "+id);
          return mount(entry,scale);
        });
        result.push({job,set,key,action,mounts});
      }
    }
  }
  return result;
}

// Native coordinates use each model's own grid. Engine offsets are relative
// to the exported joint pivot (the asset root for the item anchor).
export function equipmentMetadata(id,cfgOrPath,catalog,scene){
  const cfg=configOf(cfgOrPath),models=definitions(cfg);
  if(typeof id!=="string"||!Object.hasOwn(models,id)||models[id]?.slot===undefined)return null;
  catalog??=loadCatalog(cfg);
  const item=scene??catalog.build(id),def=models[id];
  const point=([x,y,z])=>({glb:turnY([x,y,z]),unity:[x,y,-z].map(n=>n*cfg.unityUnitsPerStud)});
  function sockets(asset,slot){
    const entries=Object.entries(models[asset]?.sockets??{}).filter(([,pin])=>!slot||pin?.slot===slot);
    if(!entries.length)return [];
    const host=asset===id?item:catalog.build(asset);
    return entries.map(([name,{group,slot,at}])=>{
      const pivot=groupPivot(host.groups[group],host.grid);
      const fitToBody=cfg.generation.rigs?.[asset]?.fitSlots?.includes(slot)??false;
      return {asset,name,group,slot,at,fitToBody,grid:host.grid,...point(at.map((v,k)=>v*host.grid-pivot[k]))};
    });
  }
  const at=def.anchor??[0,0,0];
  return {
    schema:1,id,slot:def.slot,grid:item.grid,assemblyGrid:cfg.defaultGrid,unityUnitsPerStud:cfg.unityUnitsPerStud,
    anchor:{at,...point(at.map(v=>v*item.grid))},sockets:sockets(id),
    compatible:Object.keys(models).sort().flatMap(asset=>sockets(asset,def.slot)),
    bindings:bindings(id,catalog,cfg)
  };
}

export function equipmentFiles(id,cfgOrPath,catalog){
  const cfg=configOf(cfgOrPath);
  catalog??=loadCatalog(cfg);
  const scene=typeof id==="string"&&catalog.ids.includes(id)?catalog.build(id):null;
  const metadata=equipmentMetadata(id,cfg,catalog,scene);
  if(!metadata)throw Error(cfg.paths.catalog+": "+id+": expected an equipment asset with a slot");
  const files={};
  for(const [path,buffer] of Object.entries(assetFiles(id,catalog,cfg,undefined,scene).files))
    files[basename(path)]=buffer;
  files[id+".equipment.json"]=Buffer.from(JSON.stringify(metadata,null,2)+"\n");
  return {metadata,files};
}

export function main(argv,cfgOrPath){
  const cfg=configOf(cfgOrPath),check=argv.includes("--check"),args=argv.filter(a=>a!=="--check");
  const all=args.length===1&&args[0]==="--all";
  if(!args.length||(!all&&args.some(a=>a.startsWith("--"))))
    throw Error("Usage: node tools/equipment_export.mjs <id ... | --all> [--check]");
  const ids=all?equipmentIds(cfg):[...new Set(args)];
  const catalog=loadCatalog(cfg),dir=cfg.paths.export+"/equipment",stale=[];
  for(const id of ids){
    for(const [name,bytes] of Object.entries(equipmentFiles(id,cfg,catalog).files)){
      const path=dir+"/"+name;
      if(existsSync(path)&&readFileSync(path).equals(bytes))continue;
      if(check){stale.push(path);continue}
      mkdirSync(dir,{recursive:true});
      writeFileSync(path,bytes);
    }
  }
  if(stale.length)throw Error("Out of date: "+stale.join(", "));
  return ids;
}

if(process.argv[1]?.endsWith("equipment_export.mjs")){
  try{console.log(main(process.argv.slice(2)).join("\n"))}
  catch(error){console.error(error.message);process.exitCode=1}
}
