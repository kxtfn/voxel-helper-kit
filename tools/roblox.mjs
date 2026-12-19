import { configOf } from "./config.mjs";
import { readText, writeOrCheck } from "./files.mjs";
import { groupParent, groupPivot } from "./pose.mjs";
import { hexToRGB } from "./voxel_render.mjs";
import { loadCatalog } from "./catalog.mjs";
import { distantScene } from "./lod.mjs";
import { partEditor } from "./parts.mjs";

const patterns=new Map([["brushed","Metal"],["weave","Fabric"],["leather","Leather"],
  ["wood","Wood"],["stone","Slate"],["polished","Glass"]]);
const native=new Map([["metal","Metal"],["ice","Ice"],["neon","Neon"]]);
const vec=(v,n=3)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite);
const xml=text=>text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");

// The scene and CFrame both use studs, row-major rotation and forward -Z.
// Only pivots are in grid coordinates. Do not apply either GLB or Unity conversion.
export function robloxScene(scene,cfgOrPath,parts=[]){
  const cfg=configOf(cfgOrPath),grid=scene.grid??cfg.defaultGrid;
  const fail=reason=>{throw Error("Roblox / "+scene.id+": "+reason)};
  if(!(Number.isFinite(grid)&&grid>0))fail("invalid grid in studs");
  if(!scene.restBoxes?.length)fail("no blocks");
  const warnings=new Set(),joints=[],visited=new Set(),visiting=new Set();
  function visit(name){
    if(visited.has(name))return;
    if(visiting.has(name))fail(name+": joint cycle");
    visiting.add(name);
    const group=scene.groups[name],parent=groupParent(scene,name);
    if(parent)visit(parent);
    const pivot=groupPivot(group,grid);
    if(!vec(pivot))fail(name+": invalid pivot");
    joints.push({name,parent,pivot});
    visiting.delete(name);visited.add(name);
  }
  for(const name of Object.keys(scene.groups).sort())visit(name);
  function block(b,index){
    const part=parts[b.pick?.part],name=part?.name??b.name??b.group+"#"+(index+1);
    const reject=why=>fail(b.group+"/"+name+": "+why);
    if(!visited.has(b.group))reject("unknown joint");
    if(!vec(b.cf,12)||!vec(b.size)||b.size.some(n=>n<=0))reject("invalid CFrame or size");
    const shape=b.shape??"box",finish=b.finish??{};
    const opacity=finish.opacity??(b.material==="ice" ? .75 : 1);
    if(!Number.isFinite(opacity)||opacity<0||opacity>1)reject("invalid opacity");
    if(!["box","wedge","corner","cylinder"].includes(shape))reject("unsupported shape "+shape);
    const size=b.size.slice();
    if(shape==="cylinder")size[1]=size[2]=Math.min(size[1],size[2]);
    if(b.tex||b.finish)warnings.add("Surface maps are approximated with part colours and native materials.");
    if(finish.bevel)warnings.add("Bevels are replaced by sharp edges.");
    if(b.material&&!native.has(b.material))warnings.add("Unsupported material "+b.material+" uses a native fallback.");
    const material=b.material==="neon"?"Neon":patterns.get(finish.pattern)??native.get(b.material)??
      (finish.metal>=.5?"Metal":"SmoothPlastic");
    let rgb=hexToRGB(b.color);
    if(finish.tint&&finish.mix!=null){
      const tint=hexToRGB(finish.tint);
      rgb=rgb.map((v,k)=>Math.round(v+(tint[k]-v)*finish.mix));
    }
    return {name,group:b.group,size,cf:b.cf,shape,rgb,material,opacity,slot:b.slot,source:part?.key};
  }
  const blocks=scene.restBoxes.map(block);
  const low=distantScene(scene,cfg);
  const lod=low?{screen:low.screen,blocks:low.restBoxes.map(block)}:undefined;
  const source=scene.clips??(scene.motion?.length?[{name:scene.clipName??"Orbit",loop:true,motion:scene.motion}]:[]);
  const names=new Set();
  const clips=source.map(({name,loop=true,motion,events=[]})=>{
    const reject=reason=>fail(name+": "+reason);
    if(!name||names.has(name))reject("invalid or duplicate clip");
    names.add(name);
    const duration=motion[0]?.times?.at?.(-1);
    if(!Number.isFinite(duration)||duration<=0)reject("invalid clip duration");
    const tracks=new Map();
    for(const {group,times,degrees,direction,quaternions,deltas} of motion){
      if(!visited.has(group)||(!degrees&&!deltas&&!quaternions)||!Array.isArray(times)||times.length<2||times[0]!==0||
          times.some((t,i)=>!Number.isFinite(t)||(i&&t<=times[i-1])))reject(group+": invalid key times or joint");
      const track=tracks.get(group)??{group};
      if(degrees){
        if(track.rotation||!vec(direction)||!vec(degrees,times.length))reject(group+": invalid rotation");
        track.rotation={times,axis:direction,values:degrees};
      }
      if(quaternions!==undefined){
        if(track.rotation||!Array.isArray(quaternions)||quaternions.length!==times.length||
           !quaternions.every(q=>vec(q,4)&&Math.abs(Math.hypot(...q)-1)<=1e-5))
          reject(group+": invalid or duplicate quaternion rotation");
        track.rotation={times,quaternions:true,values:quaternions};
      }
      if(deltas){
        if(track.position||deltas.length!==times.length||!deltas.every(v=>vec(v)))reject(group+": invalid position");
        track.position={times,values:deltas};
      }
      tracks.set(group,track);
    }
    return {name,loop,duration,tracks:[...tracks.values()],events};
  });
  if(scene.colliders)warnings.add("Colliders are opt-in. Pass {colliders=true} to Build to enable them.");
  return {schema:1,id:scene.id,grid,units:"stud",joints,blocks,lod,clips,
    colliders:scene.colliders,combat:scene.combat,warnings:[...warnings]};
}

// Store large payloads outside ModuleScript.Source in Studio. In a Rojo project
// the same JSON is an inert long string, with a delimiter absent from the data.
export function robloxFiles(scene,cfgOrPath,parts=[]){
  const data=robloxScene(scene,cfgOrPath,parts);
  // XML 1.0 forbids these two noncharacters even inside escaped text.
  const json=JSON.stringify(data).replaceAll("\ufffe","\\ufffe").replaceAll("\uffff","\\uffff");
  const template=readText(new URL("./roblox_runtime.luau",import.meta.url));
  let eq="=";
  while(json.includes("]"+eq+"]"))eq+="=";
  const luau=template.replace("-- PAYLOAD",()=>"local payload = ["+eq+"["+json+"]"+eq+"]");
  const chunks=[],bytes=Buffer.from(json);
  let start=0;
  while(start<bytes.length){
    let end=Math.min(start+48000,bytes.length);
    // Keep every StringValue independently decodable, including split emoji.
    while(end<bytes.length&&(bytes[end]&0xc0)===0x80)end--;
    const key="Data"+(chunks.length+1);
    chunks.push('<Item class="StringValue" referent="'+key+'"><Properties><string name="Name">'+key+
      '</string><string name="Value">'+xml(bytes.toString("utf8",start,end))+'</string></Properties></Item>');
    start=end;
  }
  const source=template.replace("-- PAYLOAD",()=>
    "local chunks = {}\nfor i = 1, "+chunks.length+' do chunks[i] = script["Data" .. i].Value end\nlocal payload = table.concat(chunks)');
  const model='<roblox version="4"><Item class="ModuleScript" referent="Asset"><Properties>'+
    '<string name="Name">'+xml(scene.id)+'</string><ProtectedString name="Source">'+xml(source)+
    '</ProtectedString></Properties>'+chunks.join("")+'</Item></roblox>\n';
  return {".rbxmx":Buffer.from(model),".luau":Buffer.from(luau)};
}

export function main(argv,cfgOrPath){
  const cfg=configOf(cfgOrPath),check=argv.includes("--check"),requested=argv.filter(x=>x!=="--check");
  const editor=partEditor([],msg=>{throw Error(msg)});
  const catalog=loadCatalog(cfg,editor.transform,editor.trace);
  const ids=requested.length===1&&requested[0]==="--all"?catalog.ids:requested;
  if(!ids.length||ids.some(id=>!catalog.ids.includes(id)))
    throw Error("Usage: node tools/roblox.mjs <catalog id ... | --all> [--check] ("+ids.join(", ")+")");
  const stale=[];
  for(const id of ids){
    const scene=catalog.build(id),files=robloxFiles(scene,cfg,editor.finish().parts);
    const base=cfg.paths.export+"/roblox/"+id;
    const output=Object.fromEntries(Object.entries(files).map(([ext,bytes])=>[base+ext,bytes.toString("utf8")]));
    stale.push(...writeOrCheck(output,check));
    console.log(base+": "+scene.restBoxes.length+" blocks");
  }
  if(check&&stale.length)throw Error("Out of date: "+stale.join(", "));
}

if(process.argv[1]?.endsWith("roblox.mjs")){
  try{main(process.argv.slice(2))}
  catch(e){console.error(e.message);process.exitCode=1}
}
