import { pickCanvas,pickingData } from "./picking.mjs";
import { partEditor } from "./parts.mjs";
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

const pages=["Gallery.html","DungeonEditor.html","Effects.html","loot/Loot.html","Roadmap.html"];
export function inventory(cfgOrPath){
  const cfg=configOf(cfgOrPath),g=cfg.generation;
  const models=JSON.parse(readText(cfg.paths.catalog)).models;
  const catalog=loadCatalog(cfg);
  const items=catalog.ids.filter(id=>!id.endsWith("-pose")).map(id=>{
    const job=g.jobs?.[id],model=models[id];
    return {id,colorways:Object.entries(job?.colorways??{}).map(([id,c])=>({id,title:c.title})),view:job?.preview?.view,title:job?.title??id,type:job?.category??job?.kind??model?.kind??"layout",seed:job?.seed};
  });
  const fittings=Object.fromEntries(Object.entries({wardrobe:g.wardrobe,...g.fittings})
    .filter(([,v])=>v).map(([k,v])=>[k,{heroes:v.heroes,slots:Object.entries(v.slots).map(([key,s])=>
      ({key,title:s.title,options:Object.entries(s.items).map(([id,item])=>({id,title:item.title}))}))}]));
  const presets=(g.studioPresets??[]).map(({title,file})=>{
    if(!/^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.preset\.json$/i.test(file))throw Error(cfg.file+": invalid preset "+file);
    return {title,value:JSON.parse(readText(join(cfg.root,file)))};
  });
  return {items,presets,fittings,edges:cfg.edges,initial:g.studioInitial??g.roadmap?.hero??items[0].id};
}

export function buildVariant(params,cfgOrPath){
  let cfg=configOf(cfgOrPath);
  const {id,view,mode,detail,bevel,seed,set,selection}=params??{};
  const fail=why=>{throw Error("Studio / "+id+": "+why)};
  if((view!=="portrait"&&!VIEWS.includes(view))||!["sharp","micro","custom","soft"].includes(mode))fail("invalid view or edges");
  if(detail!=null&&(!Number.isFinite(detail)||detail<0||detail>1))fail("invalid detail");
  if(["micro","custom"].includes(mode)&&(!Number.isFinite(bevel)||bevel<0||bevel>=1))fail("invalid bevel");
  if(typeof id!=="string"||!loadCatalog(cfg).ids.includes(id))fail("unknown asset");
  const finishes=structuredClone(cfg.finishes);
  if(detail!=null)for(const slots of Object.values(finishes))for(const finish of Object.values(slots))finish.detail=detail;
  const edges={...cfg.edges,mode};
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
  const colors=generation.jobs?.[id]?.colorways??{};
  if(params.colorway&&!Object.hasOwn(colors,params.colorway))fail("unknown colorway");
  const tones=colors[params.colorway]?.tones;
  if(tones&&Object.values(tones).some(v=>typeof v!=="string"||!/^#[0-9a-f]{6}$/i.test(v)))fail("invalid colorway");
  const editor=partEditor(params.edits,fail,tones);
  const {files,base,blocks,scene:source,mesh}=assetFiles(key,loadCatalog(cfg,editor.transform,editor.trace),cfg,view);
  const {parts,sources}=editor.finish();
  for(const [name,text] of sources)files[name+".bbt"]=Buffer.from(text);
  const loot=cfg.generation.loot;
  if(loot){
    const size=loot.size;
    if(!Number.isInteger(size)||size<=0||size>4096)fail("invalid icon size");
    const rotation=loot.items?.find(i=>i.id===id)?.rotation;
    files[base+".icon.png"]=encodePNG(size,size,sprite(source,rotation,size,mesh));
  }
  const scene=JSON.parse(files[base+".vhkscene"].toString());
  return {id:key,parts,blocks,geometry:pickingData(source,mesh),triangles:scene.triangles,clips:scene.clips?.map(c=>c.name)??[],
    files:Object.fromEntries(Object.entries(files).map(([name,bytes])=>[basename(name),bytes.toString("base64")]))};
}

export function workbench(cfgOrPath,check=false){
  const cfg=configOf(cfgOrPath),file=cfg.paths.export+"/Studio.html";
  const page=readText(new URL("workbench.html",import.meta.url)).replace("/*CYCLE*/",()=>cycleGear.toString().replaceAll("\r\n","\n")).replace("/*PICKER*/",()=>pickCanvas.toString().replaceAll("\r\n","\n")).replace("/*DATA*/",()=>
    JSON.stringify({...inventory(cfg),viewer:readText(new URL("gallery.html",import.meta.url)).replace("/*SLOTS*/","null")}).replaceAll("<","\\u003c"));
  if(writeOrCheck({[file]:page},check).length&&check)throw Error("Out of date: "+file);
  return file;
}

export function serve(cfgOrPath){
  const cfg=configOf(cfgOrPath),page=workbench(cfg);
  const allowed=new Map(pages.map(name=>["/"+name,cfg.paths.export+"/"+name]));
  allowed.set("/",page);
  for(const id of loadCatalog(cfg).ids)for(const ext of [".png",".glb",".vhkscene"]){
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
      if(req.method==="GET"&&allowed.has(req.url)){
        const path=allowed.get(req.url);
        if(!existsSync(path))return send(404,"Build this export first");
        return send(200,readFileSync(path),path.endsWith(".html")?"text/html; charset=utf-8":path.endsWith(".png")?"image/png":"application/octet-stream");
      }
      if(req.method!=="POST"||req.url!=="/build")return send(404,"Unknown route");
      if(req.headers.origin!=="http://"+host||req.headers["content-type"]!=="application/json")return send(403,"Local requests only");
      let text="";
      req.setEncoding("utf8");
      for await(const chunk of req){text+=chunk;if(text.length>65536)return send(413,"Preset too large")}
      send(200,JSON.stringify(buildVariant(JSON.parse(text),cfg)),"application/json");
    }catch(error){send(400,error.message)}
  });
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
