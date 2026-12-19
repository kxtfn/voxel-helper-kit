import {lstatSync,readFileSync,readdirSync,openSync,readSync,closeSync} from "node:fs";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
import {configOf} from "./config.mjs";
import {sha256} from "./files.mjs";

// Reuse one buffer for the entire tree, including large binary exports.
export function inventory(dir,prefix="",buffer=Buffer.allocUnsafe(256*1024)){
  const rows=[];
  for(const name of readdirSync(dir+prefix).sort()){
    const path=prefix+"/"+name;
    const info=lstatSync(dir+path);
    if(info.isDirectory())rows.push(...inventory(dir,path,buffer));
    else if(info.isFile()){
      const hash=createHash("sha256"),fd=openSync(dir+path,"r");
      let size=0;
      try{
        for(let count;(count=readSync(fd,buffer,0,buffer.length,null))>0;){
          hash.update(buffer.subarray(0,count));
          size+=count;
        }
      }finally{closeSync(fd)}
      rows.push({file:path.slice(1),size,sha256:hash.digest("hex")});
    }else throw Error(path+": unexpected entry");
  }
  return rows;
}

function differences(expected,actual){
  const left=new Map(expected.map(row=>[row.file,row]));
  const right=new Map(actual.map(row=>[row.file,row]));
  const changes={added:[],removed:[],changed:[]};
  for(const [file,row] of left){
    const other=right.get(file);
    if(!other)changes.removed.push(file);
    else if(other.size!==row.size||other.sha256!==row.sha256)changes.changed.push(file);
  }
  for(const file of right.keys())if(!left.has(file))changes.added.push(file);
  return changes;
}

// Never resolve paths read from a manifest. Walk the actual directory once.
function checkedRelease(tag,cfgOrPath){
  if(typeof tag!=="string"||!/^[a-f0-9]{20}$/.test(tag))throw Error("Invalid release ID: "+tag);
  const folder=resolve(configOf(cfgOrPath).paths.export,"releases",tag);
  const file=folder+"/manifest.json";
  if(!lstatSync(folder).isDirectory()||!lstatSync(file).isFile())throw Error(file+": expected a regular release");
  const bytes=readFileSync(file);
  if(sha256(bytes).slice(0,20)!==tag)throw Error(file+": содержимое сборки изменилось");
  const manifest=JSON.parse(bytes.toString("utf8"));
  if(manifest.schema!==1||!Array.isArray(manifest.files)||!Array.isArray(manifest.assets))
    throw Error(file+": unsupported manifest");
  const actual=inventory(folder).filter(row=>row.file!=="manifest.json");
  const diff=differences(manifest.files,actual);
  const issues=Object.entries(diff).flatMap(([kind,paths])=>paths.map(path=>kind+": "+path));
  if(issues.length||manifest.files.length!==actual.length)
    throw Error(folder+": содержимое сборки изменилось\n"+(issues.join("\n")||"duplicate manifest entry"));
  return {folder,tag,manifest,bytes:bytes.length+actual.reduce((n,f)=>n+f.size,0)};
}

export function verifyRelease(tag,cfgOrPath){
  const {folder,manifest,bytes}=checkedRelease(tag,cfgOrPath);
  return {folder,tag,assets:manifest.assets.length,files:manifest.files.length+1,bytes};
}

export function compareReleases(from,to,cfgOrPath){
  const a=checkedRelease(from,cfgOrPath),b=checkedRelease(to,cfgOrPath);
  return {from,to,byteDelta:b.bytes-a.bytes,...differences(a.manifest.files,b.manifest.files)};
}
