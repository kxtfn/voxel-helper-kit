// The native client reads UTF-8, top-down Win32 pixels or pixels followed by a VSP1 mesh.
import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {configOf} from "./config.mjs";
import {assetFiles, loadCatalog} from "./catalog.mjs";
import {partEditor} from "./parts.mjs";
import {robloxFiles} from "./roblox.mjs";
import {desktopCamera,desktopBounds,parseView} from "./desktop_camera.mjs";
import {faceLight,renderTriangles} from "./voxel_render.mjs";
import {buildMesh} from "./scene.mjs";
import {movingBoxes} from "./orbit.mjs";
import {studioPolygons} from "./studio.mjs";
import {applyDesktopAnimation} from "./desktop_animation.mjs";
import {previewMaterials} from "./desktop_material.mjs";

const extensions = {glb:".glb", unity:".vhkscene", roblox:".rbxmx"};

// A compact posed mesh lets the native window orbit without spawning a process per mouse move.
function spinMesh(polygons,camera){
  const count=polygons.reduce((n,f)=>n+f.p.length-2,0);
  const bytes=Buffer.alloc(24+40*count);
  bytes.write("VSP1");
  let at=4;
  for(const v of [...camera.target,camera.distance,50])at=bytes.writeFloatLE(v,at);
  for(const {p,n,texture,uv,neon,opacity} of polygons){
    const {width,height,rgba}=texture;
    const center=(axis,size)=>Math.max(0,Math.min(size-1,
      Math.floor(uv.reduce((s,v)=>s+v[axis],0)*size/uv.length)));
    const offset=4*(center(1,height)*width+center(0,width));
    const light=texture.lit?1:faceLight(n,neon);
    for(let i=1;i<p.length-1;i++){
      for(const point of [p[0],p[i],p[i+1]])for(const v of point)at=bytes.writeFloatLE(v,at);
      for(let j=0;j<3;j++)bytes[at++]=Math.min(255,Math.round(rgba[offset+j]*light));
      bytes[at++]=Math.round(255*(opacity??1));
    }
  }
  return bytes;
}

function preview(scene, view, parts, edited, {pick,selected,time,frames,interactive}) {
  const name=time?.[0]??frames?.[0];
  const clip=scene.clips?.find(c=>c.name===name)??(!scene.clips&&scene.motion?.length&&
    (scene.clipName??"Orbit")===name?{motion:scene.motion,loop:true}:null);
  if(name!==undefined&&!clip)throw Error(scene.id+": unknown clip "+name);
  const duration=clip?.motion[0].times.at(-1);
  const seconds=Number(time?.[1]??0);
  if(time&&(!time[1].trim()||!Number.isFinite(seconds)||seconds<0||seconds>duration+1e-6))
    throw Error(name+": expected time between 0 and "+duration+" seconds");
  const pose=clip?{...scene,motion:clip.motion}:scene;
  const animated=clip||scene.clipName;
  const bounds=desktopBounds(animated?pose:{restBoxes:scene.restBoxes});
  const camera=desktopCamera(scene.restBoxes,view,bounds);
  const mesh=buildMesh(scene);
  if(edited.size)previewMaterials(scene,mesh,edited,camera);
  const outlineFaces=new Set();
  if(selected)mesh.faces.forEach(({box},i)=>{
    if(parts[scene.restBoxes[box].pick?.part]?.key===selected)outlineFaces.add(i);
  });
  let geometry;
  const draw=t=>{
    const polygons=studioPolygons(mesh,scene.restBoxes,animated?movingBoxes(pose,t):scene.restBoxes);
    if(interactive)geometry=spinMesh(polygons,camera);
    return renderTriangles(polygons,camera,{
      width:512,height:512,background:"#161c26",edges:false,shadow:false,bloom:true,pick,outlineFaces,
    });
  };
  if(frames){
    const count=Number(frames[1]),stride=512*512*4;
    const buffer=Buffer.alloc(count*stride);
    for(let i=0;i<count;i++)
      bgra(draw(duration*i/(clip.loop?count:count-1)).rgba).copy(buffer,i*stride);
    return buffer;
  }
  const {rgba,face}=draw(time?Math.min(seconds,duration):0);
  if(pick) return (parts[scene.restBoxes[mesh.faces[face]?.box]?.pick?.part]?.key??"")+"\n";
  return interactive?Buffer.concat([bgra(rgba),geometry]):bgra(rgba);
}

function bgra(rgba){
  const pixels = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let i=0; i<pixels.length; i+=4) {
    const r = pixels[i];
    pixels[i] = pixels[i+2];
    pixels[i+2] = r;
    pixels[i+3] = 255;
  }
  return pixels;
}

function readDraft(file){
  try{return readFileSync(file,"utf8")}
  catch(e){if(e.code==="ENOENT")return "";throw e}
}

const finishKeys=["metal","rough","opacity","wear","detail","bevel"];
function edits(text,file){
  const patches=new Map(),finishes=new Map(),tracks=[];
  if(text.trim())text.replace(/\r?\n$/,"").split(/\r?\n/).forEach((line,i)=>{
    const fields=line.split("\t"),key=fields[0],color=fields[7];
    if(key==="@edit"){tracks.push(fields);return}
    if(key==="@finish"){
      const part=fields[1];
      if(fields.length!==8||!part||finishes.has(part))throw Error(file+":"+(i+1)+": invalid or duplicate finish "+part);
      const finish={};
      finishKeys.forEach((field,k)=>{
        const value=fields[k+2];
        if(value==="-")return;
        if(!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))
          throw Error(file+":"+(i+1)+": "+part+": invalid "+field);
        finish[field]=Number(value);
      });
      finishes.set(part,finish);
      return;
    }
    if(fields.length!==8||!key||fields.slice(1,7).some(v=>!/^[-+]?\d+$/.test(v))||
        !/^(?:-|#[a-f0-9]{6})$/i.test(color))
      throw Error(file+":"+(i+1)+": expected part key, six integers and #RRGGBB or -");
    if(patches.has(key))throw Error(file+":"+(i+1)+": duplicate part "+key);
    patches.set(key,{key,xyz:fields.slice(1,7).map(Number),...(color!=="-"&&{color:color.toUpperCase()})});
  });
  for(const [key,finish] of finishes)patches.set(key,{...patches.get(key),key,finish});
  return {patches,tracks,finishes};
}

function saveDraft(folder,file,text){
  if(!text){rmSync(file,{force:true});return}
  mkdirSync(folder,{recursive:true});
  const tmp=file+"."+process.pid+".tmp";
  writeFileSync(tmp,text,{flag:"wx"});
  try{renameSync(tmp,file)}finally{rmSync(tmp,{force:true})}
}

export function desktop(argv, cfgOrPath, input="") {
  const cfg = configOf(cfgOrPath);
  const draft=argv.at(-1)==="--draft";
  const args=draft?argv.slice(0,-1):argv.slice();
  const interactive=args[0]==="interactive";
  if(interactive)args[0]="preview";
  const selected=args[0]==="preview"&&args.length>=5&&args.at(-2)==="--selected"?args.splice(-2)[1]:undefined;
  const timeAt=args[0]==="preview"?3:args[0]==="pick"?5:null;
  const time=timeAt&&args.length===timeAt+3&&args[timeAt]==="--time"?args.splice(timeAt).slice(1):undefined;
  const [command,id,view,x,y] = args;
  if (command==="list" && argv.length===1)
    return loadCatalog(cfg).ids.map(key=>key+"\n").join("");
  const pick=command==="pick",frames=command==="frames",isPreview=command==="preview"||pick||frames;
  if ((isPreview ? args.length!==(pick||frames?5:3)
                : args.length!==2||!(Object.hasOwn(extensions,command)||["save","reset","parts"].includes(command)))||
      (command==="save"&&!draft)||(draft&&["parts","reset"].includes(command)))
    throw Error("desktop.mjs: list | parts|reset ID | save ID --draft | preview|interactive ID VIEW [--time CLIP SECONDS] [--selected KEY] | pick ID VIEW X Y [--time CLIP SECONDS] | frames ID VIEW CLIP COUNT | glb|unity|roblox ID [--draft]");
  if(isPreview)parseView(view);
  if(frames&&(!/^\d+$/.test(y)||Number(y)<2||Number(y)>32))throw Error(id+": expected 2..32 frames");
  if(pick&&[x,y].some(v=>!/^\d+$/.test(v)||Number(v)>511))throw Error(id+": expected pixel coordinates 0..511");
  const folder = resolve(cfg.paths.export,"desktop");
  const target = resolve(folder,id);
  const file=target+".parts.tsv";
  // Source transforms run lazily on build, after catalog validation.
  let editor;
  const catalog=loadCatalog(cfg,(...a)=>editor.transform(...a),(...a)=>editor.trace(...a));
  if(!catalog.ids.includes(id))throw Error(cfg.paths.catalog+": unknown asset "+id);
  if(command==="reset"){saveDraft(folder,file,"");return file+"\n"}
  const {patches,tracks,finishes}=edits(draft?input:readDraft(file),draft?id:file);
  const fail=reason=>{throw Error(id+": "+reason)};
  editor = partEditor([...patches.values()],fail);
  const scene = catalog.build(id);
  const {parts}=editor.finish();
  const animation=applyDesktopAnimation(scene,tracks,fail);
  if (isPreview){
    const edited=new Set();
    parts.forEach(({key},i)=>{if(finishes.has(key))edited.add(i)});
    return preview(scene,view,parts,edited,{pick:pick?[Number(x),Number(y)]:undefined,selected,time,frames:frames?[x,y]:undefined,interactive});
  }
  if(command==="parts"||command==="save"){
    let rows="",saved="";
    for(const {key,xyz,color,neon,canBevel} of parts){
      const patch=patches.get(key);
      const values=patch?[...(patch.xyz??xyz),patch.color??"-"]:[];
      if(patch)saved+=[key,...values].join("\t")+"\n";
      rows+=[key,...xyz,color??"-",...values].join("\t")+"\n";
      if(neon||!canBevel)rows+=["@limits",key,neon?"neon":"flat"].join("\t")+"\n";
      if(patch?.finish){
        const line=["@finish",key,...finishKeys.map(k=>patch.finish[k]??"-")].join("\t")+"\n";
        rows+=line;saved+=line;
      }
    }
    if(command==="parts")return rows+animation.rows+animation.saved;
    saveDraft(folder,file,saved+animation.saved);
    return file+"\n";
  }
  const outputs = {};
  if (command==="roblox") {
    Object.assign(outputs,robloxFiles(scene,cfg,parts));
  } else {
    // Keep catalog LOD companions and map metadata in sync with the primary file.
    const {files,base} = assetFiles(id,catalog,cfg,undefined,scene);
    for (const [file,bytes] of Object.entries(files)) {
      if (file.endsWith(extensions[command]) || (command==="unity" && file.endsWith(".map.json")))
        outputs[file.slice(base.length)] = bytes;
    }
  }
  mkdirSync(folder,{recursive:true});
  for (const [suffix,bytes] of Object.entries(outputs)) writeFileSync(target+suffix,bytes);
  return target+extensions[command]+"\n";
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { process.stdout.write(desktop(process.argv.slice(2),undefined,process.argv.at(-1)==="--draft"?readFileSync(0,"utf8"):"")); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
