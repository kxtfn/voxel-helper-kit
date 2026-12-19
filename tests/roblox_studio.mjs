import {spawn} from "node:child_process";
import {readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {setTimeout as delay} from "node:timers/promises";

// One connection per run, including the optional full catalog check.
export async function withStudio(run){
  const channel=spawn(process.env.VHK_STUDIO_MCP,[],{
    windowsHide:true,stdio:["pipe","pipe","inherit"],timeout:180000
  });
  let failure;
  channel.on("error",err=>{failure=err});
  channel.stdin.on("error",err=>{failure=err});
  const lines=createInterface({input:channel.stdout})[Symbol.asyncIterator]();
  let id=0;
  const send=message=>channel.stdin.write(JSON.stringify({jsonrpc:"2.0",...message})+"\n");
  async function request(method,params){
    send({id:++id,method,params});
    for(;;){
      const line=await lines.next();
      if(line.done)throw failure??Error("StudioMCP closed while running "+method);
      const msg=JSON.parse(line.value);
      if(msg.id!==id)continue;
      if(msg.error)throw Error(method+": "+msg.error.message);
      return msg.result;
    }
  }
  async function call(name,args={}){
    const result=await request("tools/call",{name,arguments:args});
    const output=result.content.map(part=>part.text).join("\n");
    if(result.isError)throw Error(name+": "+output);
    return JSON.parse(output);
  }
  try{
    await request("initialize",{protocolVersion:"2025-03-26",capabilities:{},
      clientInfo:{name:"Voxel Helper tests",version:"1.0"}});
    send({method:"notifications/initialized"});
    let {studios}=await call("list_roblox_studios");
    if(!studios.length){
      await delay(3500);
      ({studios}=await call("list_roblox_studios"));
    }
    const available=studios.filter(s=>s.mode==="Edit"&&!s.file&&!s.persistedToCloud&&!Number(s.placeId||0));
    if(available.length!==1)throw Error("Expected one unsaved Roblox Studio test place in Edit mode");
    const template=readFileSync(new URL("./roblox_studio.luau",import.meta.url),"utf8");
    return await run(async files=>{
      const reports=[];
      for(const source of [files[".luau"].toString(),importModule(files[".rbxmx"].toString())]){
        const code=template.replace("-- EMBED",()=>source);
        reports.push(await call("execute_luau",{studio_id:available[0].id,datamodel_type:"Edit",code}));
      }
      return reports;
    });
  }finally{
    channel.stdin.end();
    channel.kill();
  }
}

// Only pass the in-memory outputs of robloxFiles, never an arbitrary user module.
function importModule(xml){
  let eq="=";
  while(xml.includes("]"+eq+"]"))eq+="=";
  return `local bytes=buffer.fromstring([${eq}[${xml}]${eq}])
local instances=game:GetService("SerializationService"):DeserializeInstancesAsync(bytes)
local item=instances[1]
assert(#instances==1 and item:IsA("ModuleScript") and item.Parent==nil)
local ok,result=pcall(require,item)
item:Destroy()
if not ok then error(result) end
return result`;
}
