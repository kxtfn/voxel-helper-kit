import {once} from "node:events";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {tools,callTool} from "./voxel_tools.mjs";

const versions=["2025-11-25","2025-06-18","2025-03-26","2024-11-05"];
const {version}=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const failure=(id,code,message)=>({jsonrpc:"2.0",id,error:{code,message}});

// Check the subset of JSON Schema used by the local tool definitions.
function validate(value,schema,path){
  const {type,properties={},required=[]}=schema;
  const valid=type==="object"?object(value):type==="array"?Array.isArray(value):
    type==="integer"?Number.isSafeInteger(value):type==="number"?Number.isFinite(value):typeof value===type;
  if(type&&!valid)throw Error(path+": expected "+type);
  if(schema.enum&&!schema.enum.includes(value))throw Error(path+": expected one of "+schema.enum.join(", "));
  if(type==="object"){
    for(const key of required)if(!Object.hasOwn(value,key))throw Error(path+"."+key+": required");
    for(const [key,child] of Object.entries(value)){
      if(Object.hasOwn(properties,key))validate(child,properties[key],path+"."+key);
      else if(schema.additionalProperties===false)throw Error(path+"."+key+": unexpected field");
    }
  }else if(type==="array"){
    if(value.length<schema.minItems||value.length>schema.maxItems)throw Error(path+": invalid item count");
    if(schema.items)value.forEach((v,i)=>validate(v,schema.items,path+"["+i+"]"));
  }else if(type==="string"){
    if(value.length<schema.minLength||value.length>schema.maxLength)throw Error(path+": invalid string length");
    if(schema.pattern&&!new RegExp(schema.pattern,"u").test(value))throw Error(path+": expected "+schema.pattern);
  }else if(typeof value==="number"){
    if(value<schema.minimum)throw Error(path+": minimum is "+schema.minimum);
    if(value>schema.maximum)throw Error(path+": maximum is "+schema.maximum);
  }
}

export async function respond(message,project=process.cwd()){
  const {id,method,params={}}=message??{};
  const validId=typeof id==="string"||Number.isSafeInteger(id);
  if(message?.jsonrpc!=="2.0"||typeof method!=="string"||(id!==undefined&&!validId))
    return failure(validId?id:null,-32600,"Invalid request");
  // Notifications, including notifications/initialized, never invoke tools.
  if(id===undefined)return;
  const ok=result=>({jsonrpc:"2.0",id,result});
  if(!object(params))return failure(id,-32602,"Expected params object");
  if(method==="initialize")return ok({
    protocolVersion:versions.includes(params.protocolVersion)?params.protocolVersion:versions[0],
    capabilities:{tools:{}},serverInfo:{name:"voxel-helper-kit",version}
  });
  if(method==="ping")return ok({});
  if(method==="tools/list")return ok({tools});
  if(method!=="tools/call")return failure(id,-32601,"Unknown method");
  const tool=tools.find(t=>t.name===params.name);
  if(!tool)return failure(id,-32602,"Expected a listed Voxel Helper tool");
  const {arguments:args={}}=params;
  if(!object(args))return failure(id,-32602,"Expected arguments object");
  try{
    validate(args,tool.inputSchema,tool.name);
    return ok(await callTool(tool.name,args,project));
  }catch(error){
    return ok({isError:true,content:[{type:"text",text:error.message??String(error)}]});
  }
}

async function serve(project){
  // Process requests in order so an edit is visible to the next preview or export.
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    let response;
    try{response=await respond(JSON.parse(line),project)}
    catch(error){
      response=error instanceof SyntaxError?failure(null,-32700,"Parse error"):failure(null,-32603,"Internal error");
    }
    if(response&&!process.stdout.write(JSON.stringify(response)+"\n"))await once(process.stdout,"drain");
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  const usage="Usage: node tools/voxel_mcp.mjs [--project <directory>]";
  if(args.length===1&&["--help","-h"].includes(args[0])){
    console.log(usage+"\nServe Voxel Helper tools over MCP stdio. The project defaults to the current directory.");
  }else if(args.length&&!(args.length===2&&args[0]==="--project"&&args[1].trim())){
    console.error(usage);
    process.exitCode=1;
  }else await serve(resolve(args[1]??"."));
}
