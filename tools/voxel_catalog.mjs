import {lstatSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {configOf} from "./config.mjs";
import {sha256} from "./files.mjs";
import {loadCatalog,assetFiles} from "./catalog.mjs";
import {robloxFiles} from "./roblox.mjs";
import {desktopBounds,desktopCamera} from "./desktop_camera.mjs";
import {buildMesh} from "./scene.mjs";
import {movingBoxes} from "./orbit.mjs";
import {studioFrame} from "./studio.mjs";
import {encodePNG} from "./png.mjs";
import {draftScene,mcpDirectory} from "./voxel_drafts.mjs";

const extensions={glb:".glb",unity:".vhkscene",roblox:".rbxmx"};
const model={
  id:{type:"string",description:"Exact asset ID, not a file path."},
  draft:{type:"boolean",default:false,description:"Use an MCP draft instead of the original catalog asset."}
};
function tool(name,description,properties,required=["id"]){
  return {name,description,inputSchema:{type:"object",properties,required,additionalProperties:false},
    annotations:{readOnlyHint:name!=="voxel_export",destructiveHint:false,idempotentHint:true,openWorldHint:false}};
}
export const tools=[
  tool("voxel_list","Find catalog IDs by case-insensitive substring. Returns total, offset and IDs.",{
    query:{type:"string"},offset:{type:"integer",minimum:0,default:0},
    limit:{type:"integer",minimum:1,maximum:100,default:50}
  },[]),
  tool("voxel_inspect","Build a model and return its kind, block count, groups and animation clip names.",model),
  tool("voxel_preview","Render a model as an inline 512 × 512 PNG.",{...model,
    view:{type:"string",default:"iso",description:"iso, front, side, back or orbit:YAW:PITCH:ZOOM (degrees, pitch -89..89, zoom 0.25..6)."}
  }),
  tool("voxel_export","Write local model files and return absolute paths. Existing files are never replaced.",
    {...model,format:{type:"string",enum:Object.keys(extensions)}},["id","format"])
];

const text=value=>({content:[{type:"text",text:JSON.stringify(value)}]});

function preview(scene,view){
  const boxes=scene.restBoxes;
  const camera=desktopCamera(boxes,view,desktopBounds(scene));
  const frame=scene.motion?.length?movingBoxes(scene,0):boxes;
  const {width,height,rgba}=studioFrame(buildMesh(scene),boxes,frame,camera,{
    width:512,height:512,background:"#161c26",edges:false,shadow:false
  });
  return {content:[{type:"image",mimeType:"image/png",data:encodePNG(width,height,rgba).toString("base64")}]};
}

function exportModel(scene,catalog,format,cfg){
  const {id}=scene;
  if(!Object.hasOwn(extensions,format))throw Error(id+": unknown export format "+format);
  const outputs=[];
  if(format==="roblox"){
    outputs.push(...Object.entries(robloxFiles(scene,cfg)));
  }else{
    const {files,base}=assetFiles(id,catalog,cfg,undefined,scene);
    for(const [path,bytes] of Object.entries(files)){
      if(path.endsWith(extensions[format])||(format==="unity"&&path.endsWith(".map.json")))
        outputs.push([path.slice(base.length),bytes]);
    }
  }
  // Hash all companions together, so edits never overwrite earlier exports.
  const key=sha256(JSON.stringify(outputs.map(([suffix,bytes])=>[suffix,sha256(bytes)])));
  const dir=mcpDirectory(cfg,"exports",key);
  const files=outputs.map(([suffix,bytes])=>{
    const path=join(dir,id+suffix);
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if(!stat)writeFileSync(path,bytes,{flag:"wx"});
    else if(!stat.isFile()||stat.size!==bytes.length||!readFileSync(path).equals(bytes))
      throw Error(path+": refusing to replace an existing file");
    return path;
  });
  return text({id,format,path:join(dir,id+extensions[format]),files});
}

export async function callTool(name,args,cfgOrPath){
  const cfg=configOf(cfgOrPath);
  if(name==="voxel_list"){
    const {query="",offset=0,limit=50}=args;
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
      throw Error("voxel_list: expected offset >= 0 and limit 1..100");
    const needle=query.toLowerCase();
    const ids=loadCatalog(cfg).ids.filter(id=>id.toLowerCase().includes(needle));
    return text({total:ids.length,offset,ids:ids.slice(offset,offset+limit)});
  }
  const {id,draft=false}=args;
  if(typeof id!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)||/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(id))
    throw Error("Invalid asset ID: "+id);
  const catalog=draft?{records:{}}:loadCatalog(cfg);
  if(!draft&&!catalog.ids.includes(id))throw Error(cfg.paths.catalog+": unknown asset "+id);
  const scene=draft?draftScene(id,cfg):catalog.build(id);
  if(name==="voxel_inspect"){
    const clips=scene.clips?.map(c=>c.name)??(scene.motion?.length?[scene.clipName??"Orbit"]:[]);
    return text({id,kind:scene.kind,boxes:scene.restBoxes.length,groups:Object.keys(scene.groups),clips});
  }
  if(name==="voxel_preview")return preview(scene,args.view??"iso");
  if(name==="voxel_export")return exportModel(scene,catalog,args.format,cfg);
  throw Error("Unknown catalog tool: "+name);
}
