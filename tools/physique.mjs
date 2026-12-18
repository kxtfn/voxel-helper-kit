import { groupParent, groupPivot } from "./pose.mjs";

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
