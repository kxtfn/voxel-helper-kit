import { configOf } from "./config.mjs";
import { main as catalog } from "./catalog.mjs";
import { gallery } from "./gallery.mjs";

// Expand only the configured wearables. The catalog still validates the sockets.
export function outfits(cfgOrPath,set="wardrobe") {
  const cfg=configOf(cfgOrPath);
  if(!/^[a-z][a-z0-9_-]*$/i.test(set)) throw Error(cfg.file+": invalid wardrobe id "+set);
  const wardrobe=set==="wardrobe"?cfg.generation.wardrobe:cfg.generation.fittings?.[set];
  const {heroes,slots}=wardrobe??{};
  const fail=why=>{throw Error(cfg.file+": generation."+set+": "+why)};
  if(!Array.isArray(heroes)||!heroes.length||!slots||!Object.keys(slots).length)fail("expected heroes and slots");
  const jobs={};
  for(const hero of heroes){
    const base=cfg.generation.jobs[hero];
    if(base?.kind!=="loadout")fail("invalid hero "+hero);
    let variants=[{id:hero,parts:base.parts,selection:{}}];
    for(const [key,slot] of Object.entries(slots)){
      if(slot?.type==="physique"){
        if(!base.parts.some(p=>p.name===slot.target)||!Object.keys(slot.items??{}).length)fail("invalid physique selector "+key);
        variants=variants.flatMap(v=>Object.entries(slot.items).map(([profile,option])=>{
          if(!option?.title||!Object.hasOwn(cfg.generation.physiques??{},profile))fail("invalid physique "+profile);
          return {...v,id:v.id+"-"+profile,selection:{...v.selection,[key]:profile},
            parts:v.parts.map(p=>p.name===slot.target?{...p,physique:profile}:p)};
        }));
        continue;
      }
      const targets=slot?.targets??[key];
      const part=base.parts.find(p=>p.name===key);
      if(!Array.isArray(targets)||!targets.includes(key)||targets.some(t=>!base.parts.some(p=>p.name===t&&p.attach)))fail(hero+": invalid targets for "+key);
      if(!part?.attach||!slot?.items||!Object.keys(slot.items).length)fail(hero+": invalid equipment slot "+key);
      const items=Object.entries(slot.items).sort(([a],[b])=>Number(part.choices[0]===b)-Number(part.choices[0]===a));
      variants=variants.flatMap(v=>items.map(([asset,option])=>{
        if(!option?.title||!Number.isFinite(option.scale)||option.scale<=0)fail(key+": invalid title or scale for "+asset);
        const extra=option.action ? (cfg.generation.actions?.[option.action]??cfg.generation.jobs[option.action]?.extra) : v.extra;
        if(option.action && !extra?.length)fail(asset+": unknown action "+option.action);
        return {extra,id:v.id+"-"+asset,selection:{...v.selection,[key]:asset},
          parts:v.parts.map(p=>targets.includes(p.name)?{...p,choices:[asset],scale:option.scale}:p)};
      }));
    }
    for(const {id,selection,parts,extra} of variants){
      if(Object.hasOwn(jobs,id))fail("duplicate outfit "+id);
      jobs[id]={...base,extra:extra??base.extra,parts,hero,selection,category:"Примерочная"};
    }
  }
  return {...cfg,paths:{...cfg.paths,export:cfg.paths.export+"/"+set},generation:{...cfg.generation,wardrobe,jobs}};
}

export function main(argv,cfgOrPath){
  const args=argv.filter(x=>x!=="--check");
  if(args.length>1)throw Error("Usage: node tools/wardrobe.mjs [set] [--check]");
  const cfg=outfits(cfgOrPath,args[0]),check=argv.includes("--check");
  const ids=Object.keys(cfg.generation.jobs);
  catalog(check?[...ids,"--check"]:ids,cfg);
  return gallery(cfg,check,true);
}
if(process.argv[1]?.endsWith("wardrobe.mjs")){
  try{console.log(main(process.argv.slice(2)))}
  catch(e){console.error(e.message);process.exitCode=1}
}
