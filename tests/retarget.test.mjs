import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {mannequinFile,tempProject,removeProject,nearList,runIn} from "./support.mjs";
import {groupTransforms,sampleClip} from "../tools/pose.mjs";
import {retargetClip,main} from "../tools/retarget.mjs";

const source={groups:{torso:{parent:"Root"},arm:{parent:"torso"},hand:{parent:"arm"}}};
const target={groups:{base:{parent:"Root"},spacer:{parent:"base"},end:{parent:"spacer"}}};
const key=(T,X=0,Y=0,Z=0)=>({T,X,Y,Z,Interp:"linear"});
const clip={Length:1,Loop:false,Tracks:{
  torso:{Rot:[key(0),key(1,0,45,65)],Pos:[key(0),key(1,1,2,3)]},
  arm:{Rot:[key(0),key(.375,35,0,15),key(1,40,0,30)],Pos:[key(0),key(1,0,3,0)]},
  hand:{Rot:[key(0),key(1,0,-15,0)]}
},Events:[{T:.375,Name:"cue"}]};

test("Retarget bakes skipped ancestors and compensates the target parent at every sample",()=>{
  const before=structuredClone(clip);
  for(const joints of [{torso:"base",hand:"end"},{hand:"base",arm:"end"},{hand:"end"}]){
    const result=retargetClip(clip,source,target,{joints,translationScale:2,fps:4});
    assert.deepEqual(result.Events,clip.Events);
    assert.notEqual(result.Events,clip.Events);
    assert.deepEqual(result.Tracks.end.Rot.map(k=>k.T),[0,.25,.375,.5,.75,1]);
    for(const {T} of result.Tracks.end.Rot){
      const a=groupTransforms(source,clip,T,2),b=groupTransforms(target,result,T);
      for(const [src,dest] of Object.entries(joints))nearList(b.get(dest),a.get(src),1e-8,dest+" @ "+T);
    }
  }
  assert.deepEqual(clip,before);
});

test("Retarget retains rest pivots and tracks rotations across positive and negative gimbal lock",()=>{
  const dest={groups:{end:{pivot:[5,7,9],parent:"Root"}}};
  for(const sign of [-1,1]){
    const input={Length:1,Loop:false,Tracks:{torso:{Rot:[key(0,20,80*sign,30),key(1,20,100*sign,30)]}}};
    const result=retargetClip(input,source,dest,{joints:{torso:"end"},fps:4});
    assert.equal(result.Tracks.end.Pos,undefined);
    for(const {T} of result.Tracks.end.Rot){
      nearList(groupTransforms(dest,result,T).get("end").slice(3),groupTransforms(source,input,T).get("torso").slice(3));
      nearList(sampleClip(result,T).get("end").rot,[20,(80+20*T)*sign,30]);
    }
  }
});

test("Retarget rejects unknown or duplicate bindings, broken chains and unsupported interpolation",()=>{
  const run=(joints,src=source,c=clip)=>retargetClip(c,src,target,{joints});
  assert.throws(()=>run({unknown:"base"}),/unknown source/);
  assert.throws(()=>run({arm:"tip"}),/unknown target/);
  assert.throws(()=>run({arm:"base",hand:"base"}),/duplicate target/);
  assert.throws(()=>run({arm:"base"},{groups:{arm:{parent:"gone"}}}),/arm.*invalid parent/);
  assert.throws(()=>run({arm:"base"},{groups:{arm:{parent:"hand"},hand:{parent:"arm"}}}),/cycle/);
  const input=structuredClone(clip);
  input.Tracks.arm.Rot[0].Interp="step";
  assert.throws(()=>run({arm:"base"},source,input),/arm.*unsupported interpolation step/);
});

test("Retarget CLI loads existing clips, keeps loops, checks output and writes Luau or JSON",t=>{
  const files={"plan.json":JSON.stringify({joints:{Body:"Body",Head:"Head"}})};
  for(const arch of ["biped","critter"])files["art/anims/"+arch+".bbmodel"]=readFileSync(mannequinFile(arch));
  for(const clipFormat of ["json","luau"]){
    const root=tempProject("retarget",files,{clipFormat});
    t.after(()=>removeProject(root));
    const args=["mannequin_biped","mannequin_critter","Idle",root+"/plan.json"];
    const file=root+"/out/anims/retarget/mannequin_critter/mannequin_biped/Idle."+clipFormat;
    assert.throws(()=>main([...args,"--check"],root),/Out of date/);
    assert.equal(existsSync(file),false);
    const result=runIn(root,"retarget.mjs",...args);
    assert.equal(result.status,0,result.stderr);
    main([...args,"--check"],root);
    const text=readFileSync(file,"utf8");
    if(clipFormat==="json"){
      const out=JSON.parse(text);
      assert.equal(out.Loop,true);
      assert.deepEqual([...sampleClip(out,0)],[...sampleClip(out,out.Length)]);
    }else assert.match(text,/Loop = true/);
    writeFileSync(file,"manual edit");
    assert.throws(()=>main([...args,"--check"],root),/Out of date/);
    assert.equal(readFileSync(file,"utf8"),"manual edit");
  }
});
