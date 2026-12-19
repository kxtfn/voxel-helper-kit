import { pickCanvas,pickingData } from "./picking.mjs";
import { partEditor } from "./parts.mjs";
import { bodyRig,customizeBody } from "./physique.mjs";
import { clearance } from "./quality.mjs";
import { intersections } from "./intersections.mjs";
import { normalizePreset } from "./studio_preset.mjs";
import { equipmentMetadata } from "./equipment_export.mjs";
import { robloxFiles } from "./roblox.mjs";
import { Worker } from "node:worker_threads";
import { main as mapEditor } from "./dungeon_editor.mjs";
import { editor as effectsEditor } from "./effect_editor.mjs";
import { angleAt } from "./keyframes.mjs";
import { mountTimeline } from "./timeline.mjs";
import { transferPose } from "./pose_transfer.mjs";
import { configureGrips,mountGrips } from "./grips.mjs";
import { applyEvents } from "./events.mjs";
import { auditAnimations } from "./animation_audit.mjs";
import { bodyColliders } from "./colliders.mjs";
import { styles,styleScene } from "./styles.mjs";
import { sprite } from "./loot.mjs";
import { encodePNG } from "./png.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync,existsSync } from "node:fs";
import { basename,join } from "node:path";
import { configOf } from "./config.mjs";
import { assetFiles,loadCatalog } from "./catalog.mjs";
import { outfits,cycleGear } from "./wardrobe.mjs";
import { VIEWS } from "./art_preview.mjs";
import { readText,writeOrCheck } from "./files.mjs";

const pages=["Gallery.html","DungeonEditor.html","BuildingEditor.html","Effects.html","loot/Loot.html","Roadmap.html"];
export function studioPresets(cfgOrPath){
  const cfg=configOf(cfgOrPath);
  return (cfg.generation.studioPresets??[]).map(({title,file})=>{
    if(!/^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.preset\.json$/i.test(file))throw Error(cfg.file+": invalid preset "+file);
    try{return {title,value:normalizePreset(JSON.parse(readText(join(cfg.root,file))))}}
    catch(error){throw Error(file+": "+error.message)}
  });
}
export function inventory(cfgOrPath,presets=studioPresets(cfgOrPath)){
  const cfg=configOf(cfgOrPath),g=cfg.generation;
  const models=JSON.parse(readText(cfg.paths.catalog)).models;
  const catalog=loadCatalog(cfg);
  const items=catalog.ids.filter(id=>!id.endsWith("-pose")).map(id=>{
    const job=g.jobs?.[id],model=models[id];
    return {id,body:bodyRig(id,cfg),colorways:Object.entries(job?.colorways??{}).map(([id,c])=>({id,title:c.title})),view:job?.preview?.view,title:job?.title??id,type:job?.category??job?.kind??model?.kind??"layout",seed:job?.seed};
  });
  const fittings=Object.fromEntries(Object.entries({wardrobe:g.wardrobe,...g.fittings})
    .filter(([,v])=>v).map(([k,v])=>[k,{heroes:v.heroes,slots:Object.entries(v.slots).map(([key,s])=>
      ({key,title:s.title,type:s.type,options:Object.entries(s.items).map(([id,item])=>({id,title:item.title}))}))}]));
  const bodyNames=Object.fromEntries(Object.values(fittings).flatMap(f=>f.slots.filter(s=>s.type==="physique")
    .flatMap(s=>s.options.map(o=>[o.id,o.title]))));
  const profiles=Object.entries(styles(cfg)).map(([id,p])=>({id,title:p.title}));
  return {items,presets,fittings,profiles,materials:cfg.materials,bodyNames,physiques:g.physiques,edges:cfg.edges,initial:g.studioInitial??g.roadmap?.hero??items[0].id};
}

export function buildVariant(params,cfgOrPath){
  if(params?.version!==undefined)params=normalizePreset(params);
  if(params?.checkMotion!==undefined&&typeof params.checkMotion!=="boolean")
    throw Error("Studio / "+params.id+": checkMotion must be boolean");
  let cfg=configOf(cfgOrPath);
  const {id,view,mode,detail,bevel,seed,set,selection}=params??{};
  const fail=why=>{throw Error("Studio / "+id+": "+why)};
  const profiles=styles(cfg),style=params?.style??"";
  if(typeof style!=="string"||(style&&!Object.hasOwn(profiles,style)))fail("unknown style "+style);
  if(![...VIEWS,"portrait","rear"].includes(view)||!["sharp","micro","custom","soft"].includes(mode))fail("invalid view or edges");
  if(detail!=null&&(!Number.isFinite(detail)||detail<0||detail>1))fail("invalid detail");
  if(["micro","custom"].includes(mode)&&(!Number.isFinite(bevel)||bevel<0||bevel>=1))fail("invalid bevel");
  if(typeof id!=="string"||!loadCatalog(cfg).ids.includes(id))fail("unknown asset");
  const finishes=structuredClone(cfg.finishes);
  const materials=structuredClone(cfg.materials??{});
  if(detail!=null)for(const m of Object.values(materials))m.detail=detail;
  if(detail!=null)for(const slots of Object.values(finishes))for(const finish of Object.values(slots))finish.detail=detail;
  const edges={...cfg.edges,mode};
  if(params.repairOverlaps!==undefined){
    if(typeof params.repairOverlaps!=="boolean")fail("repairOverlaps must be boolean");
    edges.repairOverlaps=params.repairOverlaps;
  }
  if(mode==="custom"||mode==="micro")edges[mode]=bevel;
  const generation=structuredClone(cfg.generation);
  if(seed!=null){
    if(!Number.isSafeInteger(seed)||!Object.hasOwn(generation.jobs??{},id))fail("invalid seed");
    generation.jobs[id].seed=seed;
  }
  cfg={...cfg,edges,finishes,generation};
  let key=id;
  if(set){
    if(typeof set!=="string"||!(set==="wardrobe"||Object.hasOwn(generation.fittings??{},set)))fail("unknown fitting");
    cfg=outfits(cfg,set,{hero:id,selection});
    key=Object.keys(cfg.generation.jobs).find(k=>{
      const v=cfg.generation.jobs[k];
      return v.hero===id&&Object.entries(v.selection).every(([s,value])=>selection?.[s]===value);
    });
    if(!key)fail("incompatible outfit");
  }
  if(params.body!==undefined)customizeBody(key,params.body,cfg);
  const availableGrips=configureGrips(cfg,key,params.grips,fail);
  const colors=generation.jobs?.[id]?.colorways??{};
  if(params.colorway&&!Object.hasOwn(colors,params.colorway))fail("unknown colorway");
  const tones=colors[params.colorway]?.tones;
  if(tones&&Object.values(tones).some(v=>typeof v!=="string"||!/^#[0-9a-f]{6}$/i.test(v)))fail("invalid colorway");
  const editor=partEditor(params.edits,fail,tones,materials);
  const catalog=loadCatalog(cfg,editor.transform,editor.trace,params.animations,params.customClips);
  const assembled=catalog.build(key);
  const animationData=catalog.animationData();
  applyEvents(assembled,params.events,fail);
  const {parts,sources}=editor.finish();
  const source=style?styleScene(assembled,profiles[style],parts,params,materials):assembled;
  if(params.colliders!==undefined&&params.colliders!=="")
    source.colliders=bodyColliders(source,params.colliders,cfg);
  const {files,base,blocks,mesh,repairs}=assetFiles(key,catalog,cfg,view,source);
  if(params.roblox!==undefined&&typeof params.roblox!=="boolean")fail("roblox must be boolean");
  if(params.roblox)for(const [ext,bytes] of Object.entries(robloxFiles(source,cfg,parts)))files[base+ext]=bytes;
  const equipment=equipmentMetadata(key,cfg,undefined,source);
  if(equipment)files[base+".equipment.json"]=Buffer.from(JSON.stringify(equipment,null,2)+"\n");
  for(const [name,text] of sources)files[name+".bbt"]=Buffer.from(text);
  const loot=cfg.generation.loot;
  if(loot){
    const size=loot.size;
    if(!Number.isInteger(size)||size<=0||size>4096)fail("invalid icon size");
    const rotation=loot.items?.find(i=>i.id===id)?.rotation;
    files[base+".icon.png"]=encodePNG(size,size,sprite(source,rotation,size,mesh));
  }
  const scene=JSON.parse(files[base+".vhkscene"].toString());
  const overlaps=params.checkMotion&&animationData.length?intersections(source,params.animations,cfg,parts):[];
  if(params.checkMotion&&animationData.length)
    files[base+".intersections.json"]=Buffer.from(JSON.stringify({id:key,overlaps},null,2)+"\n");
  if(animationData.length){
    auditAnimations(files[base+".glb"],scene,base,cfg);
    if(files[base+".lod1.vhkscene"])
      auditAnimations(files[base+".lod1.glb"],JSON.parse(files[base+".lod1.vhkscene"]),base+".lod1",cfg);
  }
  const check=cfg.generation.jobs?.[key]?.clearance;
  const collisions=check&&source.clips?.length?clearance(source,check).filter(hit=>hit.belowFloor):[];
  const colliderCount=Number(!!source.colliders?.capsule)+Object.keys(source.colliders?.joints??{}).length;
  return {id:key,parts,blocks,repairs,collisions,overlaps,colliderCount,availableGrips,animationData,groups:Object.keys(source.groups),
    geometry:pickingData(source,mesh),triangles:scene.triangles,clips:animationData.map(c=>c.clip),
    files:Object.fromEntries(Object.entries(files).map(([name,bytes])=>[basename(name),bytes.toString("base64")]))};
}

export function workbench(cfgOrPath,check=false,presets){
  const cfg=configOf(cfgOrPath),file=cfg.paths.export+"/Studio.html";
  const data=inventory(cfg,presets);
  const maps=Object.entries(cfg.generation.jobs??{}).filter(([,job])=>["building","dungeon"].includes(job.kind));
  const links=[["Gallery.html","3D-галерея"],["Effects.html","Эффекты"],["loot/Loot.html","Иконки"],
    ...maps.map(([id,job])=>["maps/"+id+".html",(job.kind==="building"?"Здание · ":"Карта · ")+id]),
    ["Roadmap.html","План"]];
  const nav=links.filter(([path])=>existsSync(join(cfg.paths.export,path)))
    .map(([path,label])=>'<a href="'+path+'">'+label+'</a>').join("");
  const page=readText(new URL("workbench.html",import.meta.url))
    .replace("<!--PAGES-->",()=>nav)
    .replace("<!--GRIPS-->",()=>readText(new URL("grips.html",import.meta.url)))
    .replace("<!--TIMELINE-->",()=>readText(new URL("timeline.html",import.meta.url)))
    .replace("/*EDITORS*/",()=>[mountGrips,mountTimeline,angleAt,transferPose,normalizePreset].map(fn=>fn.toString().replaceAll("\r\n","\n")).join("\n"))
    .replace("/*CYCLE*/",()=>cycleGear.toString().replaceAll("\r\n","\n")).replace("/*PICKER*/",()=>pickCanvas.toString().replaceAll("\r\n","\n")).replace("/*DATA*/",()=>
    JSON.stringify({...data,viewer:readText(new URL("gallery.html",import.meta.url)).replace("/*SLOTS*/","null")}).replaceAll("<","\\u003c"));
  if(writeOrCheck({[file]:page},check).length&&check)throw Error("Out of date: "+file);
  return file;
}

export function serve(cfgOrPath){
  const cfg=configOf(cfgOrPath);
  const ids=loadCatalog(cfg).ids;
  effectsEditor(cfg);
  let task=null,status={running:false},cancel;
  function startProject(preset){
    cancel=new Int32Array(new SharedArrayBuffer(4));
    const worker=new Worker(new URL("./project_build.mjs",import.meta.url),{
      workerData:{task:"studio-project",cfg,preset,cancel},execArgv:[]});
    task=worker;status={running:true,step:"Подготовка"};
    worker.on("message",data=>{
      status={...data,running:!data.result&&!data.error};
      if(data.result)allowed.set("/manifest.json",join(data.result.folder,"manifest.json"));
    });
    worker.on("error",error=>{status={running:false,error:error.message}});
    worker.on("exit",code=>{
      if(status.running)status={running:false,error:"Сборка прервана, код "+code};
      task=null;
    });
  }
  const allowed=new Map(pages.map(name=>["/"+name,cfg.paths.export+"/"+name]));
  for(const [id,job] of Object.entries(cfg.generation.jobs??{})){
    if(!["building","dungeon"].includes(job.kind))continue;
    const path=cfg.paths.export+"/maps/"+id+".html";
    mapEditor([id],cfg,{perJob:true});
    allowed.set("/maps/"+id+".html",path);
  }
  allowed.set("/",workbench(cfg));
  for(const id of ids)for(const ext of [".png",".glb",".vhkscene"]){
    const name="/catalog/"+id+ext;
    allowed.set(name,cfg.paths.export+name);
  }
  const server=createServer(async(req,res)=>{
    const host="127.0.0.1:"+server.address().port;
    const send=(status,body,type="text/plain")=>{
      res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY"});
      res.end(body);
    };
    if(req.headers.host!==host)return send(403,"Invalid host");
    try{
      if(req.method==="GET"&&req.url==="/project")return send(200,JSON.stringify(status),"application/json");
      if(req.method==="GET"&&allowed.has(req.url)){
        const path=allowed.get(req.url);
        if(!existsSync(path))return send(404,"Build this export first");
        return send(200,readFileSync(path),path.endsWith(".html")?"text/html; charset=utf-8":path.endsWith(".json")?"application/json":path.endsWith(".png")?"image/png":"application/octet-stream");
      }
      if(req.method!=="POST"||!["/build","/project","/project/cancel"].includes(req.url))return send(404,"Unknown route");
      if(req.headers.origin!=="http://"+host||req.headers["content-type"]!=="application/json")return send(403,"Local requests only");
      let text="";
      req.setEncoding("utf8");
      for await(const chunk of req){text+=chunk;if(text.length>1048576)return send(413,"Preset too large")}
      if(req.url==="/project/cancel"){
        if(task)Atomics.store(cancel,0,1);
        return send(200,JSON.stringify(status),"application/json");
      }
      if(req.url==="/project"){
        if(task)return send(409,"Сборка уже выполняется");
        const {preset}=JSON.parse(text);
        startProject(preset?normalizePreset(preset):null);
        return send(202,JSON.stringify(status),"application/json");
      }
      send(200,JSON.stringify(buildVariant(JSON.parse(text),cfg)),"application/json");
    }catch(error){send(400,error.message)}
  });
  server.on("close",()=>{if(task)Atomics.store(cancel,0,1)});
  return server;
}
if(process.argv[1]?.endsWith("workbench.mjs")){
  if(process.argv.includes("--serve")){
    const server=serve();
    server.listen(0,"127.0.0.1",()=>{
      const url="http://127.0.0.1:"+server.address().port+"/";
      console.log(url+"  (Ctrl+C to stop)");
      if(process.platform==="win32"&&process.argv.includes("--open"))
        spawn("rundll32.exe",["url.dll,FileProtocolHandler",url],{windowsHide:true,stdio:"ignore"})
          .on("error",()=>console.log("Open the address above in your browser."));
    });
  }else console.log(workbench(undefined,process.argv.includes("--check")));
}
