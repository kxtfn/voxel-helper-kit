import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {tempProject,removeProject,nearList} from "./support.mjs";
import {configOf} from "../tools/config.mjs";
import {configureGrips,mountGrips} from "../tools/grips.mjs";
import {loadCatalog} from "../tools/catalog.mjs";
import {movingBoxes} from "../tools/orbit.mjs";

function fixture(t){
  const sockets={
    left:{group:"Body",at:[-3,0,0],slot:"held"},
    right:{group:"Body",at:[3,0,0],slot:"held"},
    spare:{group:"Body",at:[0,0,4],slot:"held"},
    top:{group:"Body",at:[0,4,0],slot:"hat"}
  };
  const models={
    rig:{kind:"character",file:"rig.bbt",sockets},
    pin:{kind:"equipment",file:"pin.bbt",slot:"held",anchor:[1,0,0]}
  };
  const parts=[
    {name:"host",choices:["rig"],pose:{seconds:2,joints:{Body:{axis:"y",angles:[0,90]}}}},
    {name:"first",choices:["pin"],attach:"host.left"},
    {name:"second",choices:["pin"],attach:"host.right"}
  ];
  const bbt=id=>"model "+id+"\npalette primary #778899\ngroup Body 0 0 0\nbox Body bar 0 -1 -1 4 2 2 primary\n";
  const root=tempProject("grips",{
    "art/catalog.json":JSON.stringify({models}),"art/rig.bbt":bbt("rig"),"art/pin.bbt":bbt("pin")
  },{generation:{jobs:{assembly:{kind:"assembly",seed:1,parts}}}});
  t.after(()=>removeProject(root));
  return configOf(root);
}

test("Grip follows its new socket and rotates about the anchor within a moving parent",t=>{
  const cfg=fixture(t),copy=structuredClone(cfg);
  const params=[{part:"first",attach:"host.spare",yaw:90,at:[0,.5,0]}];
  const rows=configureGrips(copy,"assembly",params);
  assert.equal(rows[0].attach,"host.left");
  assert.deepEqual(rows[0].options.map(x=>x.attach),["host.left","host.right","host.spare"]);
  const scene=loadCatalog(copy).build("assembly"),g=scene.grid;
  const center=seconds=>movingBoxes(scene,seconds).find(b=>b.group==="first.Body").cf.slice(0,3).map(v=>v/g);
  nearList(center(0),[0,.5,3]);
  nearList(center(1),[3,.5,0]);
  assert.equal(cfg.generation.jobs.assembly.parts[1].attach,"host.left");
  assert.deepEqual(copy.generation.jobs.assembly.parts[2],cfg.generation.jobs.assembly.parts[2]);
});

test("Bad grips fail atomically and equivalent socket swaps work",t=>{
  const cfg=fixture(t),job=cfg.generation.jobs.assembly,original=structuredClone(job);
  for(const patch of [{attach:"host.right"},{attach:"host.top"},{attach:"absent.x"},
      {at:[0,1]},{at:[0,1,Infinity]},{yaw:45},{part:"host"},{scale:3}]){
    assert.throws(()=>configureGrips(cfg,"assembly",[{part:"first",...patch}]),/assembly .*grips/);
    assert.deepEqual(job,original);
  }
  assert.throws(()=>configureGrips(cfg,"assembly",[{part:"first"},{part:"first"}]),/repeated/);
  configureGrips(cfg,"assembly",[{part:"first",attach:"host.right"},{part:"second",attach:"host.left"}]);
  assert.equal(job.parts[1].attach,"host.right");
  assert.equal(job.parts[2].attach,"host.left");
});

test("Studio mount filters occupied sockets and round-trips edits and resets",t=>{
  const rows=configureGrips(fixture(t),"assembly");
  class Element{
    constructor(){this.value="";this.items=[]}
    get valueAsNumber(){return Number(this.value)}
    replaceChildren(){this.items=[];this.value=""}
    add(option){this.items.push(option)}
  }
  const ids={},document={getElementById:id=>ids[id]??=new Element()};
  const ui=runInNewContext("("+mountGrips.toString()+")()",{
    document,structuredClone,Option:class{constructor(title,value){this.value=value}}
  });
  ui.reset();ui.load(rows);
  assert.equal(ui.value(),undefined);
  assert.deepEqual(ids.gripSocket.items.map(o=>o.value),["host.left","host.spare"]);
  ids.gripSocket.value="host.spare";ids.gripX.value="1.5";ids.gripYaw.value="270";ids.gripX.onchange();
  const saved=ui.value();
  assert.deepEqual(saved,[{part:"first",attach:"host.spare",at:[1.5,0,0],yaw:270}]);
  ui.reset(saved);ui.load(rows);
  assert.equal(ids.gripSocket.value,"host.spare");
  assert.equal(ids.gripX.valueAsNumber,1.5);
  ids.gripPart.value="second";ids.gripPart.onchange();
  assert.deepEqual(ids.gripSocket.items.map(o=>o.value),["host.left","host.right"]);
  ids.gripClearAll.onclick();
  assert.equal(ui.value(),undefined);
});
