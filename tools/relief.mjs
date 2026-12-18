import { dirname, join } from "node:path";
import { configOf } from "./config.mjs";
import { parseBBT } from "./bbgen.mjs";
import { readText, writeOrCheck } from "./files.mjs";

// A stamp is a pixel mask extruded along its third axis. Merge equal spans vertically.
export function stamp(layer,ink,fail){
  const {name,at,rows,axes="xyz",unit=1,group="Body"}=layer??{};
  const axis=[...axes].map(a=>"xyz".indexOf(a));
  if(!/^[a-z][a-z0-9_]*$/i.test(name??"")||!Array.isArray(at)||at.length!==3||!at.every(Number.isSafeInteger)||
     axis.length!==3||new Set(axis).size!==3||axis.includes(-1)||!Number.isSafeInteger(unit)||unit<1)
    fail("invalid name, position, axes or unit");
  if(!Array.isArray(rows)||!rows.length||rows.length>256||rows.some(r=>typeof r!=="string"||r.length>256))fail("invalid mask");
  const boxes=[];
  let previous=new Map();
  for(const [j,row] of rows.entries()){
    const current=new Map();
    for(let i=0;i<row.length;){
      const key=row[i],start=i++;
      while(row[i]===key)i++;
      if(key===".")continue;
      if(!Object.hasOwn(ink,key))fail("row "+(j+1)+": unknown color "+key);
      const [tone,depth,tag=""]=ink[key];
      if(!Number.isSafeInteger(depth)||depth<1||typeof tone!=="string")fail("invalid ink "+key);
      const id=start+"/"+i+"/"+key;
      const merged=previous.get(id);
      if(merged){merged.pos[axis[1]]-=unit;merged.size[axis[1]]+=unit;current.set(id,merged);continue}
      const pos=[...at],size=[];
      pos[axis[0]]+=start*unit;pos[axis[1]]+=(rows.length-1-j)*unit;
      pos[axis[2]]-=depth;
      size[axis[0]]=(i-start)*unit;size[axis[1]]=unit;size[axis[2]]=depth;
      const box={pos,size,tone,tag};
      current.set(id,box);boxes.push(box);
    }
    previous=current;
  }
  return boxes.map(({pos,size,tone,tag},i)=>["box",group,name+"_"+i,...pos,...size,tone,tag].join(" ").trim());
}

export function relief(cfgOrPath,check=false){
  const cfg=configOf(cfgOrPath),dir=dirname(cfg.paths.catalog);
  const file=cfg.generation.reliefs;
  if(!file)throw Error(cfg.file+": generation.reliefs is missing");
  const data=JSON.parse(readText(join(dir,file))),files={};
  for(const [id,layers] of Object.entries(data.templates)){
    if(!/^[a-z][a-z0-9_-]*$/i.test(id))throw Error(file+": invalid template "+id);
    const lines=["model "+id,"palette "+data.palette,"group Body 0 0 0"];
    for(const [i,layer] of layers.entries()){
      const fail=msg=>{throw Error(file+": "+id+" layer "+(i+1)+" "+layer?.name+": "+msg)};
      if(typeof layer==="string")lines.push(layer);
      else lines.push(...stamp(layer,{...data.ink,...layer?.ink},fail));
    }
    const text=lines.join("\n")+"\n";
    parseBBT(text,id+".bbt");
    files[join(dir,id+".bbt")]=text;
  }
  const changed=writeOrCheck(files,check);
  if(check&&changed.length)throw Error("Out of date: "+changed.join(", "));
  return Object.keys(files);
}
if(process.argv[1]?.endsWith("relief.mjs")){
  try{console.log(relief(undefined,process.argv.includes("--check")).join("\n"))}
  catch(e){console.error(e.message);process.exitCode=1}
}
