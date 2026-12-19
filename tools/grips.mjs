import { configOf } from "./config.mjs";
import { readText } from "./files.mjs";
import { generateLayouts } from "./generation.mjs";

// Resolve seeded choices and automatic accessories with the same code as the
// actual build. Only replace parts of the private, already fitted Studio job.
export function configureGrips(cfgOrPath,key,paramsGrips=[],fail){
  const cfg=configOf(cfgOrPath),g=cfg.generation;
  const reject=why=>{
    const message=key+" / grips: "+why;
    if(fail)fail(message);
    throw Error(cfg.file+": "+message);
  };
  if(!Array.isArray(paramsGrips))reject("expected an array");
  const job=g.jobs?.[key];
  if(!["assembly","loadout"].includes(job?.kind)||!job.parts.some(p=>p.attach)){
    if(paramsGrips.length)reject("no attached parts");
    return [];
  }
  const data=JSON.parse(readText(cfg.paths.catalog));
  data.layouts??={};
  data.animationSets??={};
  const {entries}=generateLayouts(data,{...cfg,generation:{...g,jobs:{[key]:job}}})[key];
  const reserved=new Set(entries.slice(job.parts.length).map(p=>p.attach));
  const available=[],sockets=[];
  for(const entry of entries.slice(0,job.parts.length)){
    const {name,asset,attach,at=[0,0,0],yaw=0}=entry;
    const def=data.models[asset];
    if(attach){
      const options=sockets.filter(s=>s.slot===def.slot&&!reserved.has(s.attach));
      available.push({part:name,asset,attach,at:[...at],yaw:((yaw%360)+360)%360,options});
    }
    for(const [socket,pin] of Object.entries(def.sockets??{}))
      sockets.push({attach:name+"."+socket,slot:pin.slot,group:pin.group});
  }
  const edits=new Map();
  for(const edit of paramsGrips){
    const part=edit?.part,base=available.find(p=>p.part===part);
    if(!base||edits.has(part))reject("unknown or repeated part "+part);
    const bad=why=>reject(part+": "+why);
    if(Object.keys(edit).some(k=>!["part","attach","at","yaw"].includes(k)))bad("unknown property");
    const {attach=base.attach,at=base.at,yaw=base.yaw}=edit;
    if(!base.options.some(s=>s.attach===attach))bad("incompatible socket "+attach);
    if(!Array.isArray(at)||at.length!==3||!at.every(v=>Number.isFinite(v)&&Math.abs(v)<=4096))
      bad("expected three finite offsets in [-4096,4096]");
    if(![0,90,180,270].includes(yaw))bad("expected yaw 0, 90, 180 or 270");
    edits.set(part,{attach,at:[...at],yaw});
  }
  if(edits.size){
    const occupied=new Set(reserved);
    job.parts=job.parts.map(part=>{
      if(!part.attach)return part;
      const delta=edits.get(part.name),attach=delta?.attach??part.attach;
      if(occupied.has(attach))reject(part.name+": occupied socket "+attach);
      occupied.add(attach);
      return delta?{...part,...delta}:part;
    });
  }
  return available;
}

// Embedded directly in the standalone Studio page.
export function mountGrips(journal){
  const el=id=>document.getElementById(id);
  const section=el("gripPanel"),parts=el("gripPart"),socket=el("gripSocket"),yaw=el("gripYaw");
  const axes=["X","Y","Z"].map(axis=>el("grip"+axis));
  let list=[],edits=[];
  const change=part=>edits.find(e=>e.part===part);
  const active=()=>list.find(row=>row.part===parts.value);
  function show(){
    const base=active();
    if(!base)return;
    const patch=change(base.part);
    const taken=new Set(list.filter(p=>p!==base).map(p=>change(p.part)?.attach??p.attach));
    socket.replaceChildren();
    for(const option of base.options){
      if(!taken.has(option.attach))socket.add(new Option(option.attach+" · "+option.group,option.attach));
    }
    socket.value=patch?.attach??base.attach;
    yaw.value=String(patch?.yaw??base.yaw);
    axes.forEach((field,i)=>field.value=(patch?.at??base.at)[i]);
  }
  function save(){
    const base=active();
    if(!base)return;
    const at=axes.map(field=>field.valueAsNumber);
    if(!at.every(n=>Number.isFinite(n)&&Math.abs(n)<=4096))
      throw Error(base.part+" — введите смещения от −4096 до 4096.");
    const patch={part:base.part};
    if(socket.value!==base.attach)patch.attach=socket.value;
    if(Number(yaw.value)!==base.yaw)patch.yaw=Number(yaw.value);
    if(at.some((v,i)=>v!==base.at[i]))patch.at=at;
    edits=edits.filter(e=>e.part!==base.part);
    if(Object.keys(patch).length>1){
      edits.push(patch);
      edits.sort((a,b)=>a.part<b.part?-1:a.part>b.part?1:0);
    }
    el("gripCount").textContent=edits.length?"· "+edits.length:"";
  }
  const state=()=>({part:parts.value,edits:structuredClone(edits)});
  function restore(previous){
    edits=previous.edits;
    if(list.some(p=>p.part===previous.part))parts.value=previous.part;
    section.hidden=!list.length&&!edits.length;
    show();el("gripCount").textContent=edits.length?"· "+edits.length:"";
    el("gripMessage").textContent="Пересоберите вариант для просмотра.";
  }
  function commit(action){
    const before=state();
    action();
    journal?.record("Крепления и хват",before,state(),restore);
    el("gripMessage").textContent="Пересоберите вариант для просмотра.";
  }
  parts.onchange=show;
  for(const field of [...axes,socket,yaw])field.onchange=()=>{
    try{commit(save)}
    catch(e){el("gripMessage").textContent=e.message}
  };
  el("gripClear").onclick=()=>{
    const base=active();
    if(!base)return;
    const busy=list.find(p=>p!==base&&(change(p.part)?.attach??p.attach)===base.attach);
    if(busy){
      el("gripMessage").textContent="Исходная точка занята предметом "+busy.part+". Освободите её или сбросьте все крепления.";
      return;
    }
    commit(()=>restore({part:parts.value,edits:edits.filter(e=>e.part!==parts.value)}));
  };
  el("gripClearAll").onclick=()=>{
    commit(()=>restore({part:parts.value,edits:[]}));
    el("gripMessage").textContent="Все крепления сброшены. Пересоберите вариант.";
  };
  return {
    state,restore,
    reset(presetGrips=[]){
      if(!Array.isArray(presetGrips)||presetGrips.some(e=>typeof e?.part!=="string"))
        throw Error("Некорректный список креплений в пресете.");
      list=[];edits=structuredClone(presetGrips);
      parts.replaceChildren();section.hidden=!edits.length;
      el("gripControls").hidden=true;
      el("gripCount").textContent=edits.length?"· "+edits.length:"";
      el("gripMessage").textContent="Соберите вариант для настройки креплений.";
    },
    load(availableGrips=[]){
      const previous=parts.value;
      list=availableGrips;
      section.hidden=!list.length&&!edits.length;
      el("gripControls").hidden=!list.length;
      parts.replaceChildren();
      for(const row of list)parts.add(new Option(row.part+" · "+row.asset,row.part));
      if(list.length)parts.value=list.find(p=>p.part===previous)?.part??list[0].part;
      el("gripMessage").textContent="";
      show();
    },
    value(){
      save();
      return edits.length?structuredClone(edits):undefined;
    }
  };
}
