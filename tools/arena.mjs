import { readFileSync, readdirSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configOf } from "./config.mjs";
import { readText } from "./files.mjs";

export function arena(cfgOrPath,check=false){
  const cfg=configOf(cfgOrPath),base=cfg.paths.export;
  const settings=cfg.generation.arena,dir=base+"/Arena";
  const fail=msg=>{throw Error(cfg.file+": generation.arena: "+msg)};
  const {hero,boss,effects,unity,distance,reach}=settings??{};
  if(!Array.isArray(effects)||!effects.length||![hero,boss,...effects].every(k=>typeof k==="string"&&/^[a-z][a-z0-9_-]*$/i.test(k))||
    ![distance,reach].every(n=>Number.isFinite(n)&&n>0)||!/^\d+\.\d+\.\d+f\d+$/.test(unity))fail("invalid actors, effects, dimensions or Unity version");
  const files=new Map();
  function include(source,name){
    const bytes=readFileSync(source);
    files.set("Assets/"+name,bytes);
    return JSON.parse(bytes.toString("utf8"));
  }
  const actors=new Map([hero,boss].map(id=>[id,include(base+"/catalog/"+id+".vhkscene",id+".vhkscene")]));
  const {set,variant,groups}=settings.outfit??{};
  if(![set,variant].every(k=>typeof k==="string"&&/^[a-z][a-z0-9_-]*$/i.test(k))||
     !Array.isArray(groups)||!groups.length||new Set(groups).size!==groups.length)fail("invalid outfit");
  const donor=include(base+"/"+set+"/catalog/"+variant+".vhkscene",variant+".vhkscene");
  for(const name of groups){
    const from=actors.get(hero).nodes.find(n=>n.name===name),to=donor.nodes.find(n=>n.name===name);
    if(!from||!to?.parts?.length||from.parent!==to.parent||JSON.stringify(from.offset)!==JSON.stringify(to.offset))
      fail(variant+" incompatible socket "+name);
  }
  const combat=actors.get(hero).combat;
  if(!combat?.combo?.length)fail(hero+" missing combat profile");
  let radius;
  const bound=new Set();
  for(const id of effects){
    const effect=include(base+"/effects/"+id+".vhkfx",id+".vhkfx"),cue=effect.cue;
    const target=effect.warningFrames?boss:hero,actor=actors.get(target);
    if(cue?.scene!==target||!actor.clips.some(c=>c.name===cue.clip)||!actor.nodes.some(n=>n.name===cue.group))
      fail(id+" missing actor, clip or attachment");
    if(effect.warningFrames){
      if(radius!==undefined)fail("expected one warning");
      radius=JSON.parse(readText(cfg.paths.effects))[id].radius*cfg.defaultGrid*cfg.unityUnitsPerStud;
    }else{
      if(!combat.combo.some(c=>c.clip===cue.clip&&c.contact===cue.phase))fail(id+" contact phase mismatch");
      bound.add(cue.clip);
    }
  }
  if(!radius||combat.combo.some(c=>!bound.has(c.clip)))fail("missing boss warning or combo effects");
  function tree(folder,prefix){
    for(const entry of readdirSync(folder,{withFileTypes:true})){
      const path=folder+"/"+entry.name,key=prefix+"/"+entry.name;
      if(entry.isDirectory())tree(path,key);
      else if(entry.isFile())files.set(key,Buffer.from(readText(path)));
    }
  }
  tree(fileURLToPath(new URL("../unity",import.meta.url)),"Packages/com.kxtfn.voxel-helper");
  tree(fileURLToPath(new URL("../example/arena",import.meta.url)),"Assets");
  const json=(key,data)=>files.set(key,Buffer.from(JSON.stringify(data,null,2)+"\n"));
  json("Assets/arena.json",{...settings,radius});
  json("Packages/manifest.json",{dependencies:Object.fromEntries(["animation","particlesystem","imgui","imageconversion","jsonserialize","physics"].map(k=>["com.unity.modules."+k,"1.0.0"]))});
  files.set("ProjectSettings/ProjectVersion.txt",Buffer.from("m_EditorVersion: "+unity+"\n"));
  for(const [key,bytes] of files){
    const path=dir+"/"+key;
    if(existsSync(path)&&readFileSync(path).equals(bytes))continue;
    if(check)throw Error("Out of date: "+path);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,bytes);
  }
  return dir;
}
if(process.argv[1]?.endsWith("arena.mjs")){
  try{console.log(arena(undefined,process.argv.includes("--check")))}
  catch(e){console.error(e.message);process.exitCode=1}
}
