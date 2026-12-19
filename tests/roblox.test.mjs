import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { KIT,PROBE_BBT,tempProject,removeProject,nearList } from "./support.mjs";
import { loadCatalog } from "../tools/catalog.mjs";
import { applyEvents } from "../tools/events.mjs";
import { groupPivot } from "../tools/pose.mjs";
import { robloxScene,robloxFiles,main } from "../tools/roblox.mjs";

function project(t){
  const pose={seconds:2,joints:{Head:{axis:"x",angles:[0,80]}}};
  const catalog={
    models:{probe:{kind:"prop",file:"probe.bbt"}},
    layouts:{posed:[{name:"host",asset:"probe",pose,yaw:90}]},
    animationSets:{actor:{layout:"posed",clips:[{name:"Once",loop:false}]}}
  };
  const still={kind:"assembly",seed:1,parts:[{name:"host",choices:["probe"]}],
    lod:{fill:.9,minVolume:1,screen:.2}};
  const root=tempProject("roblox",{
    "art/catalog.json":JSON.stringify(catalog),"art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{generation:{jobs:{still}},targets:{unity:{unitsPerStud:3}}});
  t.after(()=>removeProject(root));
  return root;
}

test("Roblox uses stud-space pivots, placements and axes; exports LOD and custom Studio clips",t=>{
  const root=project(t),track={group:"host.Body",axis:"z",keys:[[0,-5],[100,90]],interpolation:"linear"};
  const custom=[{clip:"Added",seconds:3,loop:false}];
  const scene=loadCatalog(root,undefined,undefined,[{clip:"Added",tracks:[track]}],custom).build("still");
  applyEvents(scene,[{name:"Contact",clip:"Added",percent:50}]);
  const data=robloxScene(scene,root);
  assert.equal(data.units,"stud");
  assert.equal(data.lod.screen,.2);
  for(const [i,block] of data.blocks.entries()){
    assert.deepEqual(block.cf,scene.restBoxes[i].cf);
    assert.deepEqual(block.size,scene.restBoxes[i].size);
  }
  for(const joint of data.joints){
    nearList(joint.pivot,groupPivot(scene.groups[joint.name],scene.grid));
    if(joint.parent)assert.ok(data.joints.findIndex(j=>j.name===joint.parent)<data.joints.indexOf(joint));
  }
  const [clip]=data.clips;
  assert.equal(clip.loop,false);
  assert.equal(clip.duration,3);
  assert.deepEqual(clip.events,[{name:"Contact",percent:50,time:1.5}]);
  const rotation=clip.tracks[0].rotation;
  assert.deepEqual(rotation.axis,[0,0,1]);
  assert.equal(rotation.values.at(-1),90);
  const posed=loadCatalog(root).build("posed");
  assert.deepEqual(robloxScene(posed,root).clips[0].tracks[0].rotation.axis,posed.motion[0].direction);
});

test("Roblox keeps native shape semantics and rejects invalid dimensions with context",t=>{
  const root=project(t),scene=loadCatalog(root).build("probe");
  const [a,b,c,d]=scene.restBoxes;
  Object.assign(a,{material:"neon",shape:"corner"});
  Object.assign(b,{shape:"wedge",material:"ice"});
  Object.assign(c,{shape:"cylinder",size:[3,2,1]});
  Object.assign(d,{pick:{part:0},finish:{pattern:"wood",tint:"#FF0000",mix:1,bevel:.1,opacity:.35}});
  const data=robloxScene(scene,root,[{name:"eye",key:"probe/Head/eye"}]);
  assert.equal(data.blocks[0].material,"Neon");
  assert.equal(data.blocks[1].material,"Ice");
  assert.equal(data.blocks[1].opacity,.75);
  assert.equal(data.blocks[3].opacity,.35);
  assert.deepEqual(data.blocks[2].size,[3,1,1]);
  assert.deepEqual(c.size,[3,2,1]);
  assert.deepEqual(data.blocks[3].rgb,[255,0,0]);
  assert.equal(data.blocks[3].material,"Wood");
  assert.equal(data.blocks[3].source,"probe/Head/eye");
  assert.ok(data.warnings.some(w=>w.includes("Bevels")));
  d.finish.opacity=1.1;
  assert.throws(()=>robloxScene(scene,root),/invalid opacity/);
  d.finish.opacity=0;
  a.size=[1,0,1];
  assert.throws(()=>robloxScene(scene,root),/probe: .*invalid CFrame or size/);
});

test("RBXMX and Luau carry equivalent inert data across XML and long-string boundaries",t=>{
  const root=project(t),scene=loadCatalog(root).build("actor");
  const name=']===] ]=] </string> & " 🐾'.repeat(2200);
  applyEvents(scene,[{name,clip:"Once",percent:25}]);
  const files=robloxFiles(scene,root);
  assert.deepEqual(files,robloxFiles(scene,root));
  const xml=files[".rbxmx"].toString();
  const chunks=[...xml.matchAll(/<string name="Value">([^<]+)<\/string>/g)];
  assert.ok(chunks.length>1);
  const data=JSON.parse(chunks.map(m=>m[1]).join("").replaceAll("&gt;",">").replaceAll("&lt;","<").replaceAll("&amp;","&"));
  const code=files[".luau"].toString();
  const match=code.match(/local payload = \[(=+)\[(.*)\]\1\]/);
  assert.ok(match&&!match[2].includes("]"+match[1]+"]"));
  assert.deepEqual(data,JSON.parse(match[2]));
  assert.equal(data.clips[0].events[0].name,name);
  assert.match(xml,/class="ModuleScript"/);
  assert.doesNotMatch(xml,/class="Script"/);
});

test("Roblox CLI checks for stale output without replacing user changes",t=>{
  const root=project(t),path=root+"/out/export/roblox/actor.luau";
  main(["--all"],root);
  main(["actor","--check"],root);
  writeFileSync(path,"user content");
  assert.throws(()=>main(["actor","--check"],root),/Out of date.*actor.luau/);
  assert.equal(readFileSync(path,"utf8"),"user content");
  assert.throws(()=>main(["../actor"],root),/Usage/);
});

test("RBXMX keeps Unicode event labels XML-safe and bounds payload chunks in UTF-8 bytes",t=>{
  const root=project(t),scene=loadCatalog(root).build("actor");
  const name="\ufffe\uffff"+"Метка ⭐\u{1f4a1}".repeat(9000);
  applyEvents(scene,[{name,clip:"Once",percent:50}]);
  const files=robloxFiles(scene,root);
  const xml=files[".rbxmx"].toString();
  assert.ok(!/[\ufffe\uffff]/.test(xml),"XML 1.0 disallows literal U+FFFE and U+FFFF");
  const chunks=[...xml.matchAll(/<string name="Value">([^<]+)<\/string>/g)]
    .map(m=>m[1].replaceAll("&gt;",">").replaceAll("&lt;","<").replaceAll("&amp;","&"));
  assert.ok(chunks.length>1&&chunks.every(chunk=>Buffer.byteLength(chunk)<=48000));
  assert.equal(JSON.parse(chunks.join("")).clips[0].events[0].name,name);
});

function quaternionClip(group){
  return {name:"XYZW",loop:false,motion:[{group,times:[0,1,2],
    quaternions:[[0,0,0,1],[-.5,-.5,-.5,-.5],[.5,.5,.5,.5]],
    deltas:[[0,0,0],[1,2,3],[1,2,3]]}]};
}

test("Roblox preserves joint XYZW and translation keys and rejects ambiguous or invalid rotations",t=>{
  const root=project(t),scene=loadCatalog(root).build("probe");
  scene.clips=[quaternionClip("Head")];
  const [input]=scene.clips[0].motion;
  const [track]=robloxScene(scene,root).clips[0].tracks;
  assert.deepEqual(track.rotation,{times:input.times,quaternions:true,values:input.quaternions});
  assert.deepEqual(track.position,{times:input.times,values:input.deltas});
  const keys=input.quaternions;
  for(const quaternions of [keys.slice(1),...[[0,0,0,0],[0,0,1,1],[0,0,1],[0,0,0,NaN]].map(q=>[q,...keys.slice(1)])]){
    input.quaternions=quaternions;
    assert.throws(()=>robloxScene(scene,root),/XYZW: Head: .*quaternion/);
  }
  Object.assign(input,{quaternions:keys,degrees:[0,0,0],direction:[0,1,0]});
  assert.throws(()=>robloxScene(scene,root),/XYZW: Head: .*duplicate/);
});

// Optional native execution: the normal Node suite needs no installed Luau runtime.
function runtimeFiles(t){
  const root=project(t),scene=loadCatalog(root).build("actor");
  scene.id="still";
  scene.clips.push({...scene.clips[0],name:"Loop",loop:true});
  scene.clips.push(quaternionClip("host.Head"));
  applyEvents(scene,[
    {name:"Start",clip:"Loop",percent:0},{name:"A",clip:"Loop",percent:50},
    {name:"B",clip:"Loop",percent:50},{name:"End",clip:"Once",percent:100}
  ]);
  for(const [i,shape] of ["wedge","corner","cylinder"].entries())scene.restBoxes[i].shape=shape;
  // At scale 1.25, rounding all three components in Lune exceeds 1e-5 in Euclidean distance.
  scene.restBoxes[0].size=[.0925,.0925,.0925];
  return {root,files:robloxFiles(scene,root)};
}

if(process.env.VHK_STUDIO_MCP) test("Roblox Studio imports both formats with native shapes, quaternion clips and LOD",async t=>{
  const {withStudio}=await import("./roblox_studio.mjs");
  const {files}=runtimeFiles(t);
  const reports=await withStudio(check=>check(files));
  assert.equal(reports.length,2);
  for(const report of reports){
    assert.equal(report.id,"still");
    assert.equal(report.clips,3);
    assert.equal(report.steps,180);
    assert.equal(report.quaternions,1);
    assert.ok(report.lodBlocks>0);
    for(const shape of ["box","corner","wedge","cylinder"])assert.ok(report.shapes[shape]>0,shape);
  }
});

if(process.env.VHK_STUDIO_MCP && process.env.VHK_STUDIO_CATALOG==="1")
test("Roblox Studio imports each catalog entry as RBXMX and Luau outside the DataModel",async t=>{
  const {withStudio}=await import("./roblox_studio.mjs");
  const {partEditor}=await import("../tools/parts.mjs");
  const edit=partEditor([],msg=>{throw Error(msg)});
  const catalog=loadCatalog(KIT,edit.transform,edit.trace);
  const totals={imports:0,blocks:0,clips:0,steps:0,lod:0};
  await withStudio(async check=>{
    for(const id of catalog.ids){
      try{
        const scene=catalog.build(id);
        const files=robloxFiles(scene,KIT,edit.finish().parts);
        const reports=await check(files);
        const stable=reports.map(({buildMs,...values})=>values);
        assert.deepEqual(stable[0],stable[1]);
        for(const report of reports){
          assert.equal(report.id,id);
          assert.equal(report.blocks,scene.restBoxes.length);
          totals.imports++;
          if(report.lodBlocks)totals.lod++;
          for(const key of ["blocks","clips","steps"])totals[key]+=report[key];
        }
      }catch(e){throw Error(id+": "+e.message,{cause:e})}
    }
  });
  assert.ok(catalog.ids.length);
  assert.equal(totals.imports,catalog.ids.length*2);
  t.diagnostic(JSON.stringify(totals));
});

if(process.env.VHK_LUNE) test("Lune imports RBXMX and Luau, preserves local scale and dispatches events through pauses",t=>{
  const {root,files}=runtimeFiles(t);
  for(const [ext,bytes] of Object.entries(files))writeFileSync(root+"/probe"+ext,bytes);
  const result=spawnSync(process.env.VHK_LUNE,["run","-"],{
    cwd:root,input:readFileSync(new URL("./roblox_runtime.luau",import.meta.url)),encoding:"utf8",timeout:20000
  });
  assert.equal(result.status,0,result.stderr||result.error?.message);
  assert.match(result.stdout,/passed both/);
});
