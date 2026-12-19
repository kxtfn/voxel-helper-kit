import {createInterface} from "node:readline";
import {existsSync,readFileSync,renameSync,unlinkSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {configOf} from "./config.mjs";

const descriptions={
  unity_status:"Check the Voxel Helper Unity Editor connection and Play Mode state.",
  unity_refresh:"Request a refresh of the dedicated Unity check project's assets and editor scripts.",
  unity_validate:"Inspect imported Voxel Helper meshes, clips, shaders and effects.",
  unity_playtest:"Enter Play Mode in the dedicated clean test project, sample clips and effects, then exit Play Mode.",
  unity_errors:"Return recent Unity error messages from the dedicated test project."
};
const tools=Object.entries(descriptions).map(([name,description])=>({
  name,description,inputSchema:{type:"object",properties:{},additionalProperties:false},
  annotations:{readOnlyHint:!["unity_playtest","unity_refresh"].includes(name),destructiveHint:false,openWorldHint:false}
}));
let serial=0;
export function checkProject(cfgOrPath){
  return resolve(configOf(cfgOrPath).paths.export,"..","unity-release-check");
}
export async function callEditor(name,cfgOrPath){
  if(!Object.hasOwn(descriptions,name))throw Error("Unknown Unity tool");
  const project=checkProject(cfgOrPath),dir=join(project,"VhkBridge");
  const offline=()=>({connected:false,project,message:"Откройте проверочный проект в Unity Editor через Hub и дождитесь компиляции."});
  const heartbeat=join(dir,"heartbeat");
  if(!existsSync(heartbeat)||!(Math.abs(Date.now()-Number(readFileSync(heartbeat,"utf8")))<15000))return offline();
  // Only transient IPC messages have deadlines. Asset exports are untouched.
  const id=process.pid+"-"+(++serial);
  const base=join(dir,id),request=base+".request",reply=base+".reply";
  const expires=Date.now()+(name==="unity_playtest"?90000:15000);
  writeFileSync(base+".tmp",JSON.stringify({name,expires}),{flag:"wx"});
  renameSync(base+".tmp",request);
  try{
    while(Date.now()<expires){
      if(existsSync(reply))return {connected:true,project,...JSON.parse(readFileSync(reply,"utf8"))};
      if(!existsSync(request)&&!existsSync(reply))throw Error("Unity request cancelled");
      await delay(150);
    }
    throw Error("Unity Editor did not respond before timeout: "+project);
  }finally{
    for(const path of [request,reply])try{unlinkSync(path)}catch(e){if(e.code!=="ENOENT")throw e}
  }
}
// A successful Play Mode result is actionable only after Unity returns to edit mode.
export async function verifyUnity(cfgOrPath,send=callEditor){
  const invoke=async name=>{
    const r=await send(name,cfgOrPath);
    if(!r.connected||r.error||r.errors?.length)
      throw Error(name+": "+(r.message||r.error||"Unity error")+" "+(r.errors??[]).join("\n"));
    return r;
  };
  const before=await invoke("unity_status");
  if(before.playing)throw Error("Unity is already playing");
  if(!(Number(before.bridge)>=2))throw Error("Update VhkBridge.cs in the check project");
  const imported=await invoke("unity_validate");
  const waitForEdit=async()=>{
    const end=Date.now()+15000;
    while((await invoke("unity_status")).playing){
      if(Date.now()>end)throw Error("Unity did not exit Play Mode");
      await delay(250);
    }
    await invoke("unity_errors");
  };
  let play;
  try{play=await invoke("unity_playtest")}
  catch(error){
    // Retry only before any test has begun, after a script reload interrupted entry.
    if(!error.message.startsWith("unity_playtest: Play Mode entry timed out after script reload."))throw error;
    await delay(1000);
    await waitForEdit();
    play=await invoke("unity_playtest");
  }
  await waitForEdit();
  if(!play.playing||!imported.models||!imported.meshes||
    ["models","effects","meshes","clips"].some(key=>imported[key]!==play[key]))
    throw Error("Unity import and Play Mode counts do not match");
  return {...play,returnedToEditMode:true};
}
export async function verifyRelease(cfgOrPath,send=callEditor){
  const report=await verifyUnity(cfgOrPath,send);
  const missing=[];
  if(report.importChecks!==report.models)missing.push("import settings and scale (bridge 6+)");
  if(!(report.rejectedInputs>=4))missing.push("invalid hierarchy and mesh rejection");
  if(!(report.wardrobeChecks>0))missing.push("animated wardrobe swap");
  if(!(report.fitChecks>0&&report.fitChecks===report.wardrobeChecks))missing.push("BoxCollider fitting");
  if(!(report.alphaChecks>0))missing.push("particle transparency");
  if(!(Number.isSafeInteger(report.overlapChecks)&&report.overlapChecks>0&&
       report.overlapChecks===report.animatedEffects&&report.overlapChecks===report.alphaChecks))
    missing.push("particle overlap and blend order (bridge 8+)");
  if(!(report.clips>0))missing.push("animation clips");
  if(!(Number.isSafeInteger(report.lodLevels)&&report.lodLevels>=2&&report.lodLevels%2===0))missing.push("LOD pair");
  const visible=(pixels,n)=>Array.isArray(pixels)&&pixels.length===n&&pixels.every(p=>Number.isSafeInteger(p)&&p>0);
  if(!visible(report.lodPixels,report.lodLevels))missing.push("rendered LOD frames (bridge 4+)");
  if(!visible(report.autoLodPixels,report.lodLevels/2*3))missing.push("automatic LOD transitions (bridge 7+)");
  if(!(report.animatedEffects>0))missing.push("animated effect");
  if(!(report.poolChecks>0))missing.push("effect pool and light budget (bridge 5+)");
  if(!(report.eventsReceived>=3 && report.eventsReceived%3===0))missing.push("events at all three speeds");
  if(!(report.bursts>=3 && report.bursts===report.eventsReceived))missing.push("one burst per event");
  if(missing.length)throw Error(report.project+": incomplete Unity release check: "+missing.join(", "));
  return report;
}
export async function respond(message,cfgOrPath){
  const {id,method,params={}}=message??{};
  const error=(code,message)=>({jsonrpc:"2.0",id:id??null,error:{code,message}});
  if(message?.jsonrpc!=="2.0"||typeof method!=="string")return error(-32600,"Invalid request");
  if(id===undefined)return;
  const ok=result=>({jsonrpc:"2.0",id,result});
  if(method==="initialize"){
    const versions=["2025-11-25","2025-06-18","2025-03-26","2024-11-05"];
    return ok({protocolVersion:versions.includes(params?.protocolVersion)?params.protocolVersion:versions[0],
      capabilities:{tools:{}},serverInfo:{name:"voxel-helper-unity",version:"1.1.0"}});
  }
  if(method==="ping")return ok({});
  if(method==="tools/list")return ok({tools});
  if(method!=="tools/call")return error(-32601,"Unknown method");
  if(!tools.some(t=>t.name===params?.name)||Object.keys(params.arguments??{}).length)
    return error(-32602,"Expected a listed Unity tool without arguments");
  try{
    const result=await callEditor(params.name,cfgOrPath);
    return ok({content:[{type:"text",text:JSON.stringify(result)}],
      isError:!!result.error||!!result.errors?.length||(!result.connected&&params.name!=="unity_status")});
  }catch(e){return ok({isError:true,content:[{type:"text",text:e.message}]})}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const cfg=configOf();
  if(process.argv[2]){
    try{
      const result=process.argv[2]==="--release"?await verifyRelease(cfg):
        process.argv[2]==="--check"?await verifyUnity(cfg):await callEditor(process.argv[2],cfg);
      console.log(JSON.stringify(result,null,2));
      if(result.error||!result.connected||result.errors?.length)process.exitCode=1;
    }catch(error){console.error(error.message);process.exitCode=1}
  }else{
    for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
      let response;
      try{response=await respond(JSON.parse(line),cfg)}
      catch{response={jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse error"}}}
      if(response)process.stdout.write(JSON.stringify(response)+"\n");
    }
  }
}
