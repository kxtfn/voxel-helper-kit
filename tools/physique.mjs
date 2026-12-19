import { groupParent, groupPivot } from "./pose.mjs";
import { configOf } from "./config.mjs";

// Socket offsets already follow the body. Apply its outer dimensions to fitted
// slots as well, in the item's local frame, preserving authored fit and scale.
export function equipmentFit(host,pin,fit,yaw,cfgOrPath){
  const rig=configOf(cfgOrPath).generation.rigs?.[host.asset];
  if(!rig?.fitSlots?.includes(pin.slot))return fit;
  return fit.map((factor,axis)=>{
    const k=yaw%180&&axis!==1?2-axis:axis;
    return factor*(pin.stretch?.[k]??1)*host.fit[k]*host.factor;
  });
}

export function bodyRig(id,cfgOrPath){
  const {generation:g,file}=configOf(cfgOrPath);
  const job=g.jobs?.[id],limits=g.bodyEditor;
  if(!limits||job?.kind!=="loadout")return;
  const part=job.parts.find(p=>p.choices?.length===1&&Object.hasOwn(g.rigs??{},p.choices[0]));
  if(!part)return;
  const {min,max,labels}=limits;
  if(!Number.isFinite(min)||!Number.isFinite(max)||min<=0||min>1||max<1)
    throw Error(file+": generation.bodyEditor: invalid min/max");
  const keys=Object.keys(g.rigs[part.choices[0]].zones);
  const zones=keys.map(key=>({key,title:labels?.[key]??key}));
  const profiles=Object.entries(g.physiques??{}).filter(([,p])=>keys.every(k=>Object.hasOwn(p,k))
    &&Object.keys(p).length===keys.length).map(([name])=>name);
  return {target:part.name,zones,profiles,min,max,base:part.physique};
}

// Only modify the private generation copy used by a single Studio build.
export function customizeBody(id,body,cfgOrPath){
  const cfg=configOf(cfgOrPath),g=cfg.generation,rig=bodyRig(id,cfg);
  const fail=why=>{throw Error(cfg.file+": "+id+" / body: "+why)};
  if(!rig)fail("no editable rig");
  const {profile,scales}=body??{};
  if(!scales||typeof scales!=="object"||Array.isArray(scales))fail("expected zone scales");
  if(profile!==undefined&&(!rig.profiles.includes(profile)||rig.base&&profile!==rig.base))fail("incompatible profile "+profile);
  const base=g.physiques?.[profile??rig.base];
  const resolved=Object.fromEntries(rig.zones.map(({key})=>[key,[...(base?.[key]??[1,1,1])]]));
  for(const [zone,values] of Object.entries(scales)){
    if(!Object.hasOwn(resolved,zone)||!Array.isArray(values)||values.length!==3)fail("invalid zone "+zone);
    for(const [i,n] of values.entries()){
      if(n===null)continue;
      if(!Number.isFinite(n)||n<rig.min||n>rig.max)fail(zone+"."+"XYZ"[i]+" outside "+rig.min+".."+rig.max);
      resolved[zone][i]=n;
    }
  }
  const name="studio-"+id;
  g.physiques={...g.physiques,[name]:resolved};
  g.jobs[id].parts.find(p=>p.name===rig.target).physique=name;
}

// Stretch each joint's local frame about its pivot. The pivot itself follows its parent.
export function physique(recipe, def, profile, fail) {
  const {zones,scales,fitSlots,floorSocket}=profile??{};
  if(!Array.isArray(fitSlots)||!zones||!scales)fail("expected zones, scales and fitSlots");
  const factors=new Map(),offsets=new Map();
  for(const [key,names] of Object.entries(zones)){
    const scale=scales[key];
    if(!Array.isArray(names)||!Array.isArray(scale)||scale.length!==3||
       !scale.every(v=>Number.isFinite(v)&&v>0))fail("invalid zone "+key);
    for(const name of names){
      if(!Object.hasOwn(recipe.groups,name)||factors.has(name))fail("unknown or repeated group "+name);
      factors.set(name,scale);
    }
  }
  for(const key of Object.keys(scales))if(!Object.hasOwn(zones,key))fail("unknown zone "+key);
  for(const slot of fitSlots)if(!Object.values(def.sockets??{}).some(s=>s.slot===slot))fail("unknown slot "+slot);
  const factor=name=>factors.get(name)??[1,1,1];
  let lift=0;
  function point(name,p){
    if(!offsets.has(name)){
      const pivot=groupPivot(recipe.groups[name],1);
      const parent=groupParent(recipe,name);
      const target=parent?point(parent,pivot):pivot;
      offsets.set(name,target.map((v,k)=>v-pivot[k]*factor(name)[k]));
    }
    return p.map((v,k)=>v*factor(name)[k]+offsets.get(name)[k]+(k===1?lift:0));
  }
  for(const name of Object.keys(recipe.groups))point(name,[0,0,0]);
  const pin=def.sockets?.[floorSocket];
  if(!Object.hasOwn(def.sockets??{},floorSocket))fail("missing floor socket "+floorSocket);
  lift=pin.at[1]-point(pin.group,pin.at)[1];
  const sockets=Object.fromEntries(Object.entries(def.sockets).map(([key,s])=>
    [key,{...s,at:point(s.group,s.at),stretch:fitSlots.includes(s.slot)?factor(s.group):undefined}]));
  const groups=Object.fromEntries(Object.entries(recipe.groups).map(([key,g])=>
    [key,{...g,pivot:point(key,groupPivot(g,1))}]));
  function resize(box){
    const scale=factor(box.group);
    const pos=point(box.group,box.cf.slice(0,3).map(v=>v/recipe.grid));
    return {...box,cf:[...pos.map(v=>v*recipe.grid),...box.cf.slice(3)],
      size:box.size.map((v,k)=>v*scale[box.shape==="cylinder"&&k<2?1-k:k])};
  }
  return {groups,sockets,resize,factor};
}
