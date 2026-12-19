// Bake a bb2anim clip onto another hierarchy. Keep the target's rest pivots.
import {resolve,dirname} from "node:path";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {configOf} from "./config.mjs";
import {loadHelpers} from "./art_preview.mjs";
import {readText,luauModule,writeOrCheck} from "./files.mjs";
import {IDENTITY,groupParent,groupTransforms,mulCF,posedBoxes,gridOf} from "./pose.mjs";
import {exportMotion} from "./retarget_motion.mjs";
import {buildMesh} from "./scene.mjs";
import {toGLB} from "./bb2glb.mjs";
import {unityScene} from "./bb2unity.mjs";
import {auditAnimations} from "./animation_audit.mjs";
import {robloxFiles} from "./roblox.mjs";

const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const positive=x=>Number.isFinite(x)&&x>0;
const degrees=rad=>rad*180/Math.PI;
const nearest=(a,prev)=>a+360*Math.round((prev-a)/360);

// Rz * Ry * Rx has two regular branches. Follow the previous key to avoid
// introducing a 180-degree flip when a joint passes through vertical.
function angles(m,prev){
  const c=Math.hypot(m[3],m[6]);
  const y=degrees(Math.atan2(-m[9],c));
  if(c<1e-10){
    const z=prev[2];
    const x=degrees(Math.atan2(-m[8],m[7]))+Math.sign(y)*z;
    return [nearest(x,prev[0]),nearest(y,prev[1]),z];
  }
  const x=degrees(Math.atan2(m[10],m[11])),z=degrees(Math.atan2(m[6],m[3]));
  const unwrap=v=>v.map((a,i)=>nearest(a,prev[i]));
  const dist=v=>v.reduce((sum,a,i)=>sum+(a-prev[i])**2,0);
  const a=unwrap([x,y,z]),b=unwrap([x+180,180-y,z+180]);
  return dist(a)<=dist(b)?a:b;
}

function relative(parent,world){
  const [x,y,z,a,b,c,d,e,f,g,h,i]=parent;
  return mulCF([0,0,0,a,d,g,b,e,h,c,f,i],
    [world[0]-x,world[1]-y,world[2]-z,...world.slice(3)]);
}

function skeleton(recipe,label){
  const groups=recipe?.groups;
  if(!object(groups))throw Error(label+": expected recipe groups");
  const parents=new Map();
  for(const [name,group] of Object.entries(groups)){
    if(!name||name==="Root"||!object(group))throw Error(label+"/"+name+": invalid joint");
    const p=group.parent;
    if(p!=null&&p!=="Root"&&(!Object.hasOwn(groups,p)||p===name))
      throw Error(label+"/"+name+": invalid parent "+p);
    parents.set(name,groupParent(recipe,name));
  }
  for(const start of parents.keys()){
    const seen=new Set();
    for(let n=start;n;n=parents.get(n)){
      if(seen.has(n))throw Error(label+"/"+n+": joint cycle");
      seen.add(n);
    }
  }
  return parents;
}

function sampleTimes(clip,source,fps){
  if(!positive(clip?.Length)||typeof clip.Loop!=="boolean"||!object(clip.Tracks))
    throw Error("clip: expected Length, Loop and Tracks from bb2anim");
  const times=new Set([0,clip.Length]);
  for(const [name,track] of Object.entries(clip.Tracks)){
    if(!source.has(name)||!object(track))throw Error(name+": unknown source joint or invalid track");
    for(const [channel,keys] of Object.entries(track)){
      if(!["Rot","Pos"].includes(channel)||!Array.isArray(keys))
        throw Error(name+": unsupported channel "+channel);
      let prev=-1;
      for(const k of keys){
        if(!k||![k.T,k.X,k.Y,k.Z].every(Number.isFinite)||k.T<0||k.T<=prev||k.T>clip.Length)
          throw Error(name+"/"+channel+": invalid key at "+k?.T);
        if(!["linear","catmullrom"].includes(k.Interp))
          throw Error(name+"/"+channel+": unsupported interpolation "+k.Interp);
        times.add(k.T);
        prev=k.T;
      }
    }
  }
  const frames=Math.ceil(clip.Length*fps);
  if(!Number.isSafeInteger(frames)||frames>1e6)throw Error("clip: too many samples, reduce fps");
  for(let i=1;i<frames;i++)times.add(i/fps);
  return [...times].sort((a,b)=>a-b);
}

const key=(T,[X,Y,Z])=>({T,X,Y,Z,Interp:"linear"});

export function retargetClip(clip,source,target,plan,cfgOrPath){
  configOf(cfgOrPath);
  const from=skeleton(source,"source"),to=skeleton(target,"target");
  if(!object(plan?.joints)||!Object.keys(plan.joints).length)throw Error("joints: expected a source-to-target mapping");
  const {fps=30,translationScale=1}=plan;
  if(!positive(fps)||!positive(translationScale))throw Error("fps and translationScale must be positive");
  const mapping=new Map();
  for(const [src,dest] of Object.entries(plan.joints)){
    if(!from.has(src))throw Error(src+": unknown source joint");
    if(!to.has(dest))throw Error(src+": unknown target joint "+dest);
    if(mapping.has(dest))throw Error(dest+": duplicate target joint");
    mapping.set(dest,src);
  }
  const times=sampleTimes(clip,from,fps);
  const names=[...mapping.keys()].sort();
  const ancestors=new Map();
  for(const name of names){
    let parent=to.get(name);
    while(parent&&!mapping.has(parent))parent=to.get(parent);
    ancestors.set(name,mapping.get(parent));
  }
  // Accumulate only animation offsets and rotations, excluding source bone lengths.
  const rig={groups:Object.fromEntries([...from].map(([n,p])=>[n,{parent:p??"Root",pivot:[0,0,0]}]))};
  const Tracks=Object.fromEntries(names.map(n=>[n,{Rot:[],Pos:[]}]));
  for(const t of times){
    const world=groupTransforms(rig,clip,t,translationScale);
    for(const n of names){
      const m=relative(world.get(ancestors.get(n))??IDENTITY,world.get(mapping.get(n)));
      const track=Tracks[n],prev=track.Rot.at(-1);
      const rot=angles(m,prev?[prev.X,prev.Y,prev.Z]:[0,0,0]);
      if(!m.every(Number.isFinite)||!rot.every(Number.isFinite))throw Error(n+": nonfinite transform at "+t);
      track.Rot.push(key(t,rot));
      track.Pos.push(key(t,m));
    }
  }
  for(const track of Object.values(Tracks))
    if(track.Pos.every(k=>Math.hypot(k.X,k.Y,k.Z)<1e-12))delete track.Pos;
  return {Length:clip.Length,Loop:clip.Loop,Tracks,Events:structuredClone(clip.Events??[])};
}

export function retargetFiles(recipe,name,clip,cfgOrPath){
  const cfg=configOf(cfgOrPath);
  const scene={...recipe,grid:gridOf(recipe),restBoxes:posedBoxes(recipe,null,0,1),
    clips:[exportMotion(name,clip,cfg)]};
  const mesh=buildMesh(scene),glb=toGLB(scene,{mesh}),unity=unityScene(scene,cfg,mesh);
  auditAnimations(glb,unity,recipe.id+"/"+name,cfg);
  return {".glb":glb,".vhkscene":Buffer.from(JSON.stringify(unity)+"\n"),...robloxFiles(scene,cfg)};
}

export function main(argv,cfgOrPath,report=()=>{}){
  const cfg=configOf(cfgOrPath);
  const [source,target,name,path,...flags]=argv;
  const check=flags.includes("--check");
  if(!path||new Set(flags).size!==flags.length||flags.some(v=>!["--check","--export"].includes(v))||
    ![source,target,name].every(v=>/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(v)))
    throw Error("Usage: node tools/retarget.mjs SOURCE TARGET CLIP plan.json [--export] [--check]");
  const helpers=loadHelpers([source,target],cfg);
  const src=helpers.get(source),dest=helpers.get(target);
  if(!Object.hasOwn(src.clips??{},name))throw Error(source+": unknown clip "+name);
  let clip;
  try{
    clip=retargetClip(src.clips[name],src.recipe,dest.recipe,JSON.parse(readText(path)),cfg);
  }catch(e){throw Error(path+": "+e.message)}
  const json=cfg.clipFormat==="json";
  if(!json)for(const n of Object.keys(clip.Tracks))
    if(n.startsWith("_"))throw Error(path+": Luau serializer omits joint "+n+"; use JSON");
  const file=resolve(cfg.paths.clips,"retarget",target,source,name+"."+cfg.clipFormat);
  const text=json?JSON.stringify(clip,null,1)+"\n":luauModule(["Retargeted "+source+" / "+name+" to "+target],clip);
  const outputs=new Map();
  if(flags.includes("--export")){
    const base=resolve(cfg.paths.export,"retarget",target,source,name);
    if(file.toLowerCase()===(base+".luau").toLowerCase())
      throw Error(file+": clip and Roblox module require separate paths.clips and paths.export");
    for(const [ext,data] of Object.entries(retargetFiles(dest.recipe,name,clip,cfg)))
      outputs.set(base+ext,data);
  }
  const changed=writeOrCheck({[file]:text},check);
  for(const [out,data] of outputs){
    try{if(readFileSync(out).equals(data))continue}
    catch(e){if(e.code!=="ENOENT")throw e}
    changed.push(out);
    if(!check){
      mkdirSync(dirname(out),{recursive:true});
      writeFileSync(out,data);
    }
  }
  if(check&&changed.length)throw Error("Out of date: "+changed.join(", "));
  for(const out of outputs.keys())report(out);
  return file;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{console.log(main(process.argv.slice(2),undefined,console.log))}
  catch(e){console.error(e.message);process.exitCode=1}
}
