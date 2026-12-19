// The native client reads a single UTF-8 response or a top-down Win32 DIB on stdout.
import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {configOf} from "./config.mjs";
import {assetFiles, loadCatalog} from "./catalog.mjs";
import {partEditor} from "./parts.mjs";
import {robloxFiles} from "./roblox.mjs";
import {viewFor} from "./art_preview.mjs";
import {buildMesh} from "./scene.mjs";
import {movingBoxes} from "./orbit.mjs";
import {studioFrame} from "./studio.mjs";

const views = {front:"front", side:"side", iso:"34", back:"rear"};
const extensions = {glb:".glb", unity:".vhkscene", roblox:".rbxmx"};

function preview(scene, view, parts, pick, selected) {
  const boxes = scene.clipName ? movingBoxes(scene, 0) : scene.restBoxes;
  const camera = viewFor(boxes, views[view]);
  const mesh=buildMesh(scene);
  const outlineFaces=new Set();
  if(selected)mesh.faces.forEach(({box},i)=>{
    if(parts[scene.restBoxes[box].pick?.part]?.key===selected)outlineFaces.add(i);
  });
  const {rgba,face} = studioFrame(mesh, scene.restBoxes, boxes, camera, {
    width:512, height:512, background:"#161c26", edges:false, shadow:false, pick, outlineFaces,
  });
  if(pick) return (parts[scene.restBoxes[mesh.faces[face]?.box]?.pick?.part]?.key??"")+"\n";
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

function edits(text,file){
  if(!text.trim())return [];
  return text.replace(/\r?\n$/,"").split(/\r?\n/).map((line,i)=>{
    const fields=line.split("\t"),key=fields[0],color=fields[7];
    if(fields.length!==8||!key||fields.slice(1,7).some(v=>!/^[-+]?\d+$/.test(v))||
        !/^(?:-|#[a-f0-9]{6})$/i.test(color))
      throw Error(file+":"+(i+1)+": expected part key, six integers and #RRGGBB or -");
    return {key,xyz:fields.slice(1,7).map(Number),...(color!=="-"&&{color:color.toUpperCase()})};
  });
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
  const selected=args[0]==="preview"&&args.length===5&&args[3]==="--selected"?args.splice(3)[1]:undefined;
  const [command,id,view,x,y] = args;
  if (command==="list" && argv.length===1)
    return loadCatalog(cfg).ids.map(key=>key+"\n").join("");
  const pick=command==="pick",isPreview=command==="preview"||pick;
  if ((isPreview ? args.length!==(pick?5:3)||!Object.hasOwn(views,view)
                : args.length!==2||!(Object.hasOwn(extensions,command)||["save","reset","parts"].includes(command)))||
      (command==="save"&&!draft)||(draft&&["parts","reset"].includes(command)))
    throw Error("desktop.mjs: list | parts|reset ID | save ID --draft | preview ID VIEW | pick ID VIEW X Y | glb|unity|roblox ID [--draft]");
  if(pick&&[x,y].some(v=>!/^\d+$/.test(v)||Number(v)>511))throw Error(id+": expected pixel coordinates 0..511");
  const folder = resolve(cfg.paths.export,"desktop");
  const target = resolve(folder,id);
  const file=target+".parts.tsv";
  // Source transforms run lazily on build, after catalog validation.
  let editor;
  const catalog=loadCatalog(cfg,(...a)=>editor.transform(...a),(...a)=>editor.trace(...a));
  if(!catalog.ids.includes(id))throw Error(cfg.paths.catalog+": unknown asset "+id);
  if(command==="reset"){saveDraft(folder,file,"");return file+"\n"}
  const changes=edits(draft?input:readDraft(file),draft?id:file);
  editor = partEditor(changes,reason=>{throw Error(id+": "+reason)});
  const scene = catalog.build(id);
  const {parts}=editor.finish();
  if (isPreview) return preview(scene,view,parts,pick?[Number(x),Number(y)]:undefined,selected);
  if(command==="parts"||command==="save"){
    const patches=new Map(changes.map(p=>[p.key,p]));
    let rows="",saved="";
    for(const {key,xyz,color} of parts){
      const patch=patches.get(key);
      const values=patch?[...patch.xyz,patch.color??"-"]:[];
      if(patch)saved+=[key,...values].join("\t")+"\n";
      rows+=[key,...xyz,color??"-",...values].join("\t")+"\n";
    }
    if(command==="parts")return rows;
    saveDraft(folder,file,saved);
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
