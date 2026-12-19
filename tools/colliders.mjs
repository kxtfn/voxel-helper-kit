import { configOf } from "./config.mjs";
import { boxCorners } from "./voxel_render.mjs";
import { groupPivot } from "./pose.mjs";

// Use the fitted rest pose before LOD reduction. Joint boxes are pivot-relative.
export function bodyColliders(scene,mode,cfgOrPath){
  const cfg=configOf(cfgOrPath),g=cfg.generation;
  const fail=why=>{throw Error(cfg.file+": "+scene.id+" / colliders: "+why)};
  if(!["capsule","joints","both"].includes(mode))fail("unknown mode "+mode);
  const parts=g.jobs?.[scene.id]?.parts;
  const host=parts?.find(p=>p.choices?.length===1&&Object.hasOwn(g.rigs??{},p.choices[0]));
  if(!host)fail("no character rig");
  const rig=g.rigs[host.choices[0]],prefix=host.name+".";
  const groups=new Set(Object.values(rig.zones).flat().map(name=>prefix+name));
  const equipment=new Set();
  for(const p of parts){
    if(p.collider===undefined)continue;
    if(!p.attach||typeof p.collider!=="boolean")fail(p.name+": expected boolean collider on an attached part");
    if(p.collider&&mode!=="capsule")equipment.add(p.name);
  }
  const bounds=new Map();
  for(const box of scene.restBoxes){
    if(!groups.has(box.group)&&!equipment.has(box.group.split(".")[0]))continue;
    if(!bounds.has(box.group))bounds.set(box.group,{lo:[Infinity,Infinity,Infinity],hi:[-Infinity,-Infinity,-Infinity]});
    const {lo,hi}=bounds.get(box.group);
    for(const p of boxCorners(box))for(let k=0;k<3;k++){
      lo[k]=Math.min(lo[k],p[k]);hi[k]=Math.max(hi[k],p[k]);
    }
  }
  const boxes=[...bounds].filter(([name])=>groups.has(name)).map(([,box])=>box);
  if(!boxes.length)fail(host.name+": no body geometry");
  const result={};
  if(mode!=="joints"){
    const core=bounds.get(prefix+rig.capsuleGroup);
    if(!core)fail(host.name+": missing or empty capsuleGroup "+rig.capsuleGroup);
    const bottom=Math.min(...boxes.map(b=>b.lo[1])),top=Math.max(...boxes.map(b=>b.hi[1]));
    const center=core.lo.map((v,k)=>(v+core.hi[k])/2);
    center[1]=(top+bottom)/2;
    const height=top-bottom,radius=Math.min(height,Math.max(core.hi[0]-core.lo[0],core.hi[2]-core.lo[2]))/2;
    result.capsule={center,height,radius};
  }
  if(mode!=="capsule"){
    result.joints=Object.fromEntries([...bounds].map(([name,{lo,hi}])=>{
      const pivot=groupPivot(scene.groups[name],scene.grid);
      return [name,{center:lo.map((v,k)=>(v+hi[k])/2-pivot[k]),size:hi.map((v,k)=>v-lo[k]),trigger:mode==="both"}];
    }));
  }
  return result;
}
