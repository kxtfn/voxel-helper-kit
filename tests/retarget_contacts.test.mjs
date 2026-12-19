import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {hdRecipe,mannequinFile,tempProject,removeProject,RULES,near} from "./support.mjs";
import {retargetClip,retargetContacts,main} from "../tools/retarget.mjs";

const key=(T,Y)=>({T,X:0,Y,Z:0,Interp:"linear"});

test("Retarget contacts report a held final pose, support lift and penetration between sparse keys",()=>{
  const recipe=hdRecipe();
  const clip={Length:1,Loop:false,Tracks:{
    Legs:{Pos:[key(0,0),key(.5,.2),key(1,-.2)]},
    Head:{Pos:[key(0,0),key(1,-6)]}
  }};
  const baked=retargetClip(clip,recipe,recipe,{joints:{Legs:"Legs",Head:"Head"},fps:1},RULES);
  const before=structuredClone(baked);
  const result=retargetContacts(recipe,"Drop",baked,{},RULES);
  assert.equal(result.samples,5);
  const sole=result.groups.find(g=>g.group==="Legs");
  near(sole.start,0);
  near(sole.end,-.2);
  near(sole.minimum.gap,-.2);
  assert.equal(sole.minimum.seconds,1);
  assert.equal(sole.maximum.seconds,.5);
  assert.equal(sole.belowFloor,true);
  assert.ok(result.intersections.some(h=>h.seconds===.25&&[h.groupA,h.groupB].includes("Head")));
  assert.deepEqual(baked,before);
});

test("Retarget contact report checks the seam, a late dip and an explicit floor",()=>{
  const recipe=hdRecipe();
  const clip={Length:1,Loop:true,Tracks:{Legs:{Pos:[key(0,0),key(.999,-.25),key(1,0)]}}};
  const baked=retargetClip(clip,recipe,recipe,{joints:{Legs:"Legs"},fps:1},RULES);
  const result=retargetContacts(recipe,"Dip",baked,{contactFloor:-.125},RULES);
  const sole=result.groups.find(g=>g.group==="Legs");
  near(sole.start,.125);
  near(sole.end,sole.start);
  near(sole.minimum.gap,-.125);
  assert.equal(sole.minimum.seconds,.999);
  assert.throws(()=>retargetContacts(recipe,"Dip",baked,{contactFloor:null},RULES),/contactFloor/);
});

test("Opt-in floor correction lifts every root equally and keeps the loop seam continuous",()=>{
  const recipe=hdRecipe();
  const clip={Length:1,Loop:true,Tracks:{Legs:{Pos:[key(0,-.2),key(.5,.2),key(1,-.2)]}}};
  const plan={joints:{Legs:"Legs"},fps:2,preventFloorPenetration:true};
  const raw=retargetClip(clip,recipe,recipe,{...plan,preventFloorPenetration:false},RULES);
  assert.equal(raw.Tracks.Body,undefined);
  const baked=retargetClip(clip,recipe,recipe,plan,RULES);
  const report=retargetContacts(recipe,"Lift",baked,plan,RULES);
  assert.ok(report.groups.every(g=>!g.belowFloor));
  assert.ok(report.groups.every(g=>Math.abs(g.start-g.end)<1e-8));
  for(const [i,p] of baked.Tracks.Legs.Pos.entries()){
    near(p.Y-raw.Tracks.Legs.Pos[i].Y,baked.Tracks.Body.Pos[i].Y);
    near(baked.Tracks.Body.Pos[i].Y,i===1?0:.2);
  }
  assert.throws(()=>retargetClip(clip,recipe,recipe,{...plan,preventFloorPenetration:"yes"},RULES),/preventFloorPenetration/);
});

test("Floor correction protects a midpoint lower than both endpoint poses",()=>{
  const recipe=hdRecipe(),rot=(T,X)=>({...key(T,0),X});
  const clip={Length:1,Loop:true,Tracks:{Legs:{Rot:[rot(0,0),rot(.5,40),rot(1,0)]}}};
  const plan={joints:{Legs:"Legs"},fps:2};
  const run=flag=>retargetContacts(recipe,"Tilt",
    retargetClip(clip,recipe,recipe,{...plan,preventFloorPenetration:flag},RULES),plan,RULES);
  assert.ok(run(false).groups.find(g=>g.group==="Legs").belowFloor);
  assert.ok(run(true).groups.every(g=>!g.belowFloor));
});

test("Retarget --contacts works independently and checks stale reports without overwriting",t=>{
  const files={"plan.json":JSON.stringify({joints:{Body:"Body",Head:"Head"}})};
  for(const arch of ["biped","critter"])files["art/anims/"+arch+".bbmodel"]=readFileSync(mannequinFile(arch));
  const root=tempProject("contacts",files,{paths:{export:"engines"}});
  t.after(()=>removeProject(root));
  const args=["mannequin_biped","mannequin_critter","Idle",root+"/plan.json","--contacts"];
  const base=root+"/engines/retarget/mannequin_critter/mannequin_biped/Idle";
  const file=base+".contacts.json";
  assert.throws(()=>main([...args,"--check"],root),/contacts.json/);
  assert.equal(existsSync(file),false);
  main(args,root);
  assert.equal(existsSync(base+".glb"),false);
  const report=JSON.parse(readFileSync(file,"utf8"));
  assert.equal(report.clip,"Idle");
  assert.equal(report.loop,true);
  assert.ok(report.groups.length>0);
  main([...args,"--export"],root);
  main([...args,"--export","--check"],root);
  writeFileSync(file,"changed");
  assert.throws(()=>main([...args,"--check"],root),/contacts.json/);
  assert.equal(readFileSync(file,"utf8"),"changed");
});
