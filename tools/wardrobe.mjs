import { configOf } from "./config.mjs";
import { main as catalog } from "./catalog.mjs";
import { gallery } from "./gallery.mjs";

// Expand only the configured wearables. The catalog still validates the sockets.
export function outfits(cfgOrPath) {
  const cfg=configOf(cfgOrPath);
  const {heroes,slots}=cfg.generation.wardrobe??{};
  const fail=why=>{throw Error(cfg.file+": generation.wardrobe: "+why)};
  if(!Array.isArray(heroes)||!heroes.length||!slots||!Object.keys(slots).length)fail("expected heroes and slots");
  const jobs={};
  for(const hero of heroes){
    const base=cfg.generation.jobs[hero];
    if(base?.kind!=="loadout")fail("invalid hero "+hero);
    let variants=[{id:hero,parts:base.parts,selection:{}}];
    for(const [key,slot] of Object.entries(slots)){
      const part=base.parts.find(p=>p.name===key);
      if(!part?.attach||!slot?.items||!Object.keys(slot.items).length)fail(hero+": invalid equipment slot "+key);
      const items=Object.entries(slot.items).sort(([a],[b])=>Number(part.choices[0]===b)-Number(part.choices[0]===a));
      variants=variants.flatMap(v=>items.map(([asset,option])=>{
        if(!option?.title||!Number.isFinite(option.scale)||option.scale<=0)fail(key+": invalid title or scale for "+asset);
        return {id:v.id+"-"+asset,selection:{...v.selection,[key]:asset},
          parts:v.parts.map(p=>p.name===key?{...p,choices:[asset],scale:option.scale}:p)};
      }));
    }
    for(const {id,selection,parts} of variants){
      if(Object.hasOwn(jobs,id))fail("duplicate outfit "+id);
      jobs[id]={...base,parts,hero,selection,category:"Примерочная"};
    }
  }
  return {...cfg,paths:{...cfg.paths,export:cfg.paths.export+"/wardrobe"},generation:{...cfg.generation,jobs}};
}

export function main(argv,cfgOrPath){
  const cfg=outfits(cfgOrPath),check=argv.includes("--check");
  const ids=Object.keys(cfg.generation.jobs);
  catalog(check?[...ids,"--check"]:ids,cfg);
  return gallery(cfg,check,true);
}
if(process.argv[1]?.endsWith("wardrobe.mjs")){
  try{console.log(main(process.argv.slice(2)))}
  catch(e){console.error(e.message);process.exitCode=1}
}
