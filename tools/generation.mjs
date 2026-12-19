import { terraceEntries } from "./terraces.mjs";
import { dungeonEntries } from "./dungeon.mjs";
import { buildingEntries } from "./building.mjs";
import { configOf } from "./config.mjs";
import { fnv1a32 } from "./colors.mjs";
import { distributionMask } from "./distribution.mjs";

// Shared with the offline building planner.
export function generationRandom(state){
  return n=>{
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return Math.floor(state*n/4294967296);
  };
}

// A job uses its own stream, independent of other jobs and dictionary order.
export function generateLayouts(data,cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const { models, layouts, animationSets } = data;
  const dict = obj=>obj && typeof obj==="object" && !Array.isArray(obj);
  const { jobs={},styles={} } = cfg.generation ?? {};
  if (!dict(jobs) || !dict(styles)) throw new Error(cfg.file+": generation expects jobs and styles dictionaries");
  const records = {};
  const has = (obj,key) => typeof key==="string" && Object.hasOwn(obj,key);
  const reserved = new Set([...Object.keys(models),...Object.keys(layouts),...Object.keys(animationSets)].map(s=>s.toLowerCase()));
  for (const [id,job] of Object.entries(jobs)) {
    const fail = why=>{ throw new Error(cfg.file+": generation.jobs."+id+": "+why); };
    if (!job || !Number.isSafeInteger(job.seed)) fail("expected integer seed");
    const next=generationRandom(fnv1a32(job.seed));
    const pick = (items,label) => {
      if (!Array.isArray(items) || !items.length) fail("expected choices for "+label);
      return items[next(items.length)];
    };
    const reserve = key=>{
      if (!/^[a-z0-9][a-z0-9_-]*$/i.test(key) || reserved.has(key.toLowerCase())) fail("invalid or duplicate output "+key);
      reserved.add(key.toLowerCase());
    };
    reserve(id);
    if(job.distribution!==undefined&&!["distribution","ruins"].includes(job.kind))
      fail("distribution requires a distribution or ruins job");
    if(job.kind==="distribution"){
      if(!Array.isArray(job.choices)||!job.choices.length||job.choices.some(k=>!has(models,k)))
        fail("choices must list existing modules");
      if(job.batch!==undefined&&typeof job.batch!=="boolean")fail("batch must be boolean");
      const cells=distributionMask(job,generationRandom,fail)();
      if(!cells.length)fail("distribution: no eligible cells for a nonempty layout");
      const entries=cells.map(({x,y,z,index})=>{
        const draw=generationRandom(fnv1a32(job.seed+"/module/"+x+"/"+z));
        return {name:"cell"+index,asset:job.choices[draw(job.choices.length)],at:[x*job.step,y,z*job.step],yaw:90*draw(4)};
      });
      layouts[id]=entries;
      records[id]={kind:job.kind,batch:job.batch,seed:job.seed,entries};
      continue;
    }
    if(job.kind==="assembly"){
      if(!Array.isArray(job.parts)||!job.parts.length)fail("expected assembly parts");
      const entries=job.parts.map(part=>{
        if(!dict(part))fail("invalid assembly part");
        const {choices,...entry}=part;
        const asset=pick(choices,entry.name);
        if(choices.some(key=>!has(models,key)))fail("unknown asset for "+entry.name);
        return {...entry,asset};
      });
      layouts[id]=entries;
      records[id]={kind:job.kind,seed:job.seed,entries};
      continue;
    }
    if(job.kind==="dungeon"||job.kind==="terraces"||job.kind==="building") {
      const create=job.kind==="building"?buildingEntries:job.kind==="terraces"?terraceEntries:dungeonEntries;
      const room=create(job,models,next,fail);
      if (job.batch!==undefined && typeof job.batch!=="boolean") fail("batch must be boolean");
      layouts[id]=room.entries;
      records[id]={kind:job.kind,batch:job.batch,seed:job.seed,...room};
      continue;
    }
    if (job.kind==="ruins") {
      const {cells,step,floor,height,decor,spacing} = job;
      if (!Number.isSafeInteger(cells) || cells<1 || cells>10000 || !Number.isFinite(step) || step<=0 ||
          !Number.isFinite(height) || !Number.isSafeInteger(spacing) || spacing<1 || !has(models,floor) ||
          !Array.isArray(decor) || !decor.length || decor.some(k=>!has(models,k))) fail("invalid floor, cells, step, height, spacing or decor");
      // Grow a connected floor, leaving every interior tile free of props.
      const tiles = new Map(), frontier = new Map([["0,0",[0,0]]]);
      const neighbours = (x,z)=>[[x+1,z],[x-1,z],[x,z+1],[x,z-1]];
      while (tiles.size<cells) {
        const [key,[x,z]] = [...frontier][next(frontier.size)];
        frontier.delete(key);
        tiles.set(key,[x,z]);
        for (const p of neighbours(x,z)) if (!tiles.has(String(p))) frontier.set(String(p),p);
      }
      const entries = [];
      let index = 0;
      for (const [x,z] of tiles.values()) {
        entries.push({name:"tile"+index,asset:floor,at:[x*step,0,z*step],yaw:90*next(4)});
        if ((x || z) && neighbours(x,z).some(p=>!tiles.has(String(p))) && next(spacing)===0)
          entries.push({name:"decor"+index,asset:pick(decor,"decor"),at:[x*step,height,z*step],yaw:90*next(4)});
        index++;
      }
      if (job.batch !== undefined && typeof job.batch !== "boolean") fail("batch must be boolean");
      if(job.distribution===undefined)layouts[id]=entries;
      else {
        const select=distributionMask(job,generationRandom,fail);
        const candidates=new Map(entries.filter(e=>e.name.startsWith("decor")).map(e=>
          [[Math.round(e.at[0]/step),Math.round(e.at[2]/step)].join(","),e]));
        const keep=new Set(select(({x,z})=>candidates.has(x+","+z)).map(({x,z})=>candidates.get(x+","+z)));
        layouts[id]=entries.filter(e=>e.name.startsWith("tile")||keep.has(e));
      }
    } else if (job.kind==="loadout") {
      const { base, parts, rarity, extra=[] } = job;
      if (!has(cfg.rarities,rarity) || !has(styles,rarity)) fail("unknown rarity "+rarity);
      if (!Array.isArray(parts) || !parts.length || parts.some(p=>!dict(p)) || !Array.isArray(extra)) fail("expected parts and extra arrays");
      const style = styles[rarity];
      const colors = pick(style?.palettes,"palettes");
      if (!colors || typeof colors!=="object" || Array.isArray(colors)) fail("invalid palette");
      const entries = parts.map(({choices,dyed,...part})=>{
        if (!Array.isArray(choices) || choices.some(asset=>!has(models,asset))) fail("unknown asset for "+part.name);
        return {...part,asset:pick(choices,part.name),...(dyed?{colors}:{} )};
      });
      for (const part of [...entries]) {
        const addon = style.addons?.[part.asset];
        if (addon) {
          if (!Array.isArray(addon.choices) || addon.choices.some(k=>!has(models,k))) fail("unknown addon for "+part.asset);
          entries.push({name:part.name+"Trim",asset:pick(addon.choices,"addon"),
            attach:part.name+"."+addon.socket,scale:part.scale,colors});
        }
      }
      if (base===undefined && !extra.length) layouts[id] = entries;
      else {
        const key = id+"-pose";
        reserve(key);
        if (base!==undefined && (!has(animationSets,base) || !Array.isArray(animationSets[base].clips))) fail("unknown animation set "+base);
        layouts[key] = entries;
        const clips = structuredClone([...(base===undefined?[]:animationSets[base].clips),...extra]);
        if(job.grounding!==undefined){
          const {clips:names,root,feet}=job.grounding??{};
          if(!Array.isArray(names)||!names.length||new Set(names).size!==names.length)
            fail("grounding.clips must list distinct clips");
          for(const name of names){
            const clip=clips.find(c=>c.name===name);
            if(!clip)fail("unknown grounding clip "+name);
            clip.ground={...clip.ground,root,feet};
          }
          for(const clip of clips)if(clip.ground)clip.ground.checkBetweenKeys=true;
        }
        for (const [clipName,changes] of Object.entries(job.overrides ?? {})) {
          const clip = clips.find(c=>c.name===clipName);
          if (!clip?.poses) fail("unknown pose clip "+clipName);
          for (const [target,joints] of Object.entries(changes)) {
            const pose = clip.poses[target];
            if (!pose?.joints) fail(clipName+": unknown pose target "+target);
            Object.assign(pose.joints,joints);
          }
        }
        animationSets[id] = {layout:key,clips};
      }
    } else fail("unknown job kind");
    records[id] = {seed:job.seed,kind:job.kind,batch:job.kind==='ruins' && job.batch,rarity:job.rarity,entries:layouts[id] ?? layouts[animationSets[id].layout]};
  }
  for (const [id,rec] of Object.entries(records)) for(const spawn of rec.spawns??[])
    if(!has(animationSets,spawn.asset)) throw new Error(cfg.file+": "+id+": unknown encounter "+spawn.asset);
  return records;
}
