import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {mannequinFile,tempProject,removeProject,nearList,runIn} from "./support.mjs";
import {loadHelpers} from "../tools/art_preview.mjs";
import {auditAnimations} from "../tools/animation_audit.mjs";
import {groupPivot,sampleClip} from "../tools/pose.mjs";
import {main} from "../tools/retarget.mjs";

function robloxPayload(base){
  const code=readFileSync(base+".luau","utf8");
  const match=code.match(/local payload = \[(=+)\[(.*)\]\1\]/);
  assert.ok(match);
  const data=JSON.parse(match[2]);
  const xml=readFileSync(base+".rbxmx","utf8");
  const chunks=[...xml.matchAll(/<string name="Value">([^<]+)<\/string>/g)];
  const json=chunks.map(m=>m[1]).join("").replaceAll("&gt;",">").replaceAll("&lt;","<").replaceAll("&amp;","&");
  assert.deepEqual(JSON.parse(json),data);
  return data;
}

function indexAt(times,t){
  const i=times.findIndex(time=>Math.abs(time-t)<1e-6);
  assert.notEqual(i,-1,"missing key at "+t);
  return i;
}

const source="mannequin_biped",target="mannequin_critter";
const plan={joints:{Body:"Body",Head:"Head"},translationScale:2};
const suffix="/retarget/"+target+"/"+source+"/Idle";

function project(t,config){
  const files={"plan.json":JSON.stringify(plan)};
  for(const arch of ["biped","critter"])files["art/anims/"+arch+".bbmodel"]=readFileSync(mannequinFile(arch));
  const root=tempProject("retarget-export",files,config);
  t.after(()=>removeProject(root));
  return {root,args:[source,target,"Idle",root+"/plan.json"]};
}

test("Retarget rejects overlapping Roblox and Luau clip paths before writing any exports",t=>{
  const {root,args}=project(t,{paths:{clips:"shared",export:"shared"},clipFormat:"luau"});
  const base=root+"/shared"+suffix;
  main(args,root);
  const original=readFileSync(base+".luau");
  for(const flags of [["--export"],["--check","--export"]]){
    assert.throws(()=>main([...args,...flags],root),/Idle\.luau.*paths\.clips.*paths\.export/);
    assert.deepEqual(readFileSync(base+".luau"),original);
    for(const ext of [".glb",".vhkscene",".rbxmx"])assert.equal(existsSync(base+ext),false);
  }
});

test("Retarget --export preserves mannequin motion across engines and checks all outputs without writing",t=>{
  const {root,args}=project(t,{
    paths:{export:"engines"},clipFormat:"json",targets:{unity:{unitsPerStud:3}}
  });
  args.push("--export");
  const base=root+"/engines"+suffix,clipFile=root+"/out/anims"+suffix+".json";
  const outputs=[clipFile,...[".glb",".vhkscene",".luau",".rbxmx"].map(ext=>base+ext)];
  const check=()=>main([...args,"--check"],root);
  assert.throws(check,/Out of date/);
  for(const path of outputs)assert.equal(existsSync(path),false,path);
  const result=runIn(root,"retarget.mjs",...args);
  assert.equal(result.status,0,result.stderr);
  const snapshot=()=>outputs.map(path=>readFileSync(path));
  const original=snapshot();
  check();

  const clip=JSON.parse(original[0]),unity=JSON.parse(original[2]),roblox=robloxPayload(base);
  auditAnimations(original[1],unity,base+".glb",root);
  for(const scene of [unity,roblox])assert.deepEqual(scene.clips.map(c=>[c.name,c.loop]),[["Idle",true]]);
  const body=unity.clips[0].tracks.find(track=>track.name==="Body");
  const head=unity.clips[0].tracks.find(track=>track.name==="Head");
  const position=roblox.clips[0].tracks.find(track=>track.group==="Body").position;
  const rotation=roblox.clips[0].tracks.find(track=>track.group==="Head").rotation;
  assert.equal(rotation.quaternions,true);
  const helpers=loadHelpers([source,target],root),recipe=helpers.get(target).recipe;
  const pivot=groupPivot(recipe.groups.Body,recipe.grid);
  const headPivot=groupPivot(recipe.groups.Head,recipe.grid);
  nearList(roblox.joints.find(j=>j.name==="Head").pivot,headPivot);
  const node=unity.nodes.find(n=>n.name==="Head");
  assert.equal(node.parent,"Body");
  nearList(node.offset,headPivot.map((v,i)=>(v-pivot[i])*(i===2?-3:3)));
  // Idle lifts Body and turns Head about Y. Unity reflects Z and uses absolute local positions.
  for(const time of [0,1.2,1.5,2.3,3]){
    const pose=sampleClip(helpers.get(source).clips.Idle,time);
    const delta=pose.get("Body").pos.map(v=>v*plan.translationScale);
    const angle=pose.get("Head").rot[1]*Math.PI/360;
    const baked=sampleClip(clip,time);
    nearList(baked.get("Body").pos,delta);
    nearList(baked.get("Head").rot,pose.get("Head").rot);
    nearList(position.values[indexAt(position.times,time)],delta);
    nearList(rotation.values[indexAt(rotation.times,time)],[0,Math.sin(angle),0,Math.cos(angle)]);
    const p=indexAt(body.times,time)*3,q=indexAt(head.rotationTimes,time)*4;
    nearList(body.positions.slice(p,p+3),pivot.map((v,i)=>(v+delta[i])*(i===2?-3:3)));
    nearList(head.rotations.slice(q,q+4),[0,-Math.sin(angle),0,Math.cos(angle)]);
  }

  for(const [i,path] of outputs.entries()){
    const changed=Buffer.from(original[i]);
    changed[changed.length-1]^=1;
    writeFileSync(path,changed);
    assert.throws(check,e=>/Out of date/.test(e.message)&&e.message.includes(path.split("/").at(-1)));
    assert.deepEqual(readFileSync(path),changed);
    main(args,root);
    assert.deepEqual(snapshot(),original);
  }
});
