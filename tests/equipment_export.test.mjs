import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PROBE_BBT, tempProject, removeProject, nearList, runIn } from "./support.mjs";
import { configOf } from "../tools/config.mjs";
import { buildVariant } from "../tools/workbench.mjs";
import { equipmentFiles, equipmentIds, equipmentMetadata, main } from "../tools/equipment_export.mjs";

function fixture(t){
  const bbt=readFileSync(PROBE_BBT,"utf8");
  const models={
    probe:{file:"probe.bbt",kind:"character",subdivision:2,sockets:{
      right:{slot:"pin",group:"Body",at:[2,8,4]},
      left:{slot:"pin",group:"Body",at:[-2,8,4]},
      other:{slot:"other",group:"Head",at:[0,1,1]}
    }},
    part:{file:"part.bbt",kind:"prop",slot:"pin",anchor:[1,2,-3],subdivision:4,
      sockets:{tip:{slot:"trim",group:"Head",at:[0,10,1]}}}
  };
  const parts=[{name:"host",choices:["probe"]},{name:"a",choices:["part"],attach:"host.right",yaw:90,collider:true},
    {name:"b",choices:["part"],attach:"host.left",at:[.25,0,0]}];
  const generation={jobs:{pair:{kind:"assembly",seed:7,parts}},rigs:{probe:{fitSlots:["pin"]}}};
  const root=tempProject("equipment",{
    "art/catalog.json":JSON.stringify({models}),"art/probe.bbt":bbt,
    "art/part.bbt":bbt.replace("model probe","model part")
  },{generation,targets:{unity:{unitsPerStud:3}}});
  t.after(()=>removeProject(root));
  return root;
}

test("Equipment uses model-specific grids for root anchors and joint-relative sockets",t=>{
  const root=fixture(t),cfg=configOf(root),unit=cfg.defaultGrid;
  assert.deepEqual(equipmentIds(root),["part"]);
  const variant=buildVariant({id:"part",view:"front",mode:"sharp",version:1},cfg);
  assert.deepEqual(JSON.parse(Buffer.from(variant.files["part.equipment.json"],"base64")),
    JSON.parse(JSON.stringify(equipmentMetadata("part",cfg))));
  assert.equal(equipmentMetadata("probe",cfg),null);
  const {metadata:m,files}=equipmentFiles("part",root);
  assert.equal(m.grid,unit/4);
  nearList(m.anchor.glb,[-unit/4,unit/2,unit*3/4]);
  nearList(m.anchor.unity,[unit*3/4,unit*3/2,unit*9/4]);
  nearList(m.sockets[0].glb,[0,unit/4,-unit/4]);
  assert.deepEqual(m.compatible.map(c=>c.name),["right","left"]);
  nearList(m.compatible[0].glb,[-unit,2*unit,-2*unit]);
  nearList(m.compatible[0].unity,[3*unit,6*unit,-6*unit]);
  assert.equal(m.bindings[0].mounts[0].yaw,90);
  assert.equal(m.bindings[0].mounts[0].collider,true);
  assert.equal(m.compatible[0].fitToBody,true);
  assert.equal(m.sockets[0].fitToBody,false);
  assert.equal(m.bindings[0].mounts[1].at[0],.25);
  assert.equal(files["part.glb"].toString("ascii",0,4),"glTF");
  assert.equal(JSON.parse(files["part.vhkscene"]).id,"part");
  assert.deepEqual(JSON.parse(files["part.equipment.json"]),JSON.parse(JSON.stringify(m)));
  assert.deepEqual(equipmentFiles("part",cfg).files,files);
  assert.throws(()=>equipmentFiles("probe",cfg),/catalog.json.*probe.*slot/);
  assert.throws(()=>equipmentFiles("../part",cfg),/catalog.json.*part.*slot/);
});

test("Equipment CLI checks binary exports and metadata without rewriting stale files",t=>{
  const root=fixture(t),base=root+"/out/export/equipment/part";
  assert.throws(()=>main(["--all","--check"],root),/Out of date/);
  assert.equal(existsSync(base+".glb"),false);
  const result=runIn(root,"equipment_export.mjs","--all");
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(main(["part","--check"],root),["part"]);
  for(const suffix of [".glb",".equipment.json"]){
    writeFileSync(base+suffix,"stale");
    assert.throws(()=>main(["part","--check"],root),error=>error.message.includes("part"+suffix));
    assert.equal(readFileSync(base+suffix,"utf8"),"stale");
    main(["part"],root);
  }
});
