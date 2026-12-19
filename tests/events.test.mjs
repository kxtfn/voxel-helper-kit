import test from "node:test";
import assert from "node:assert/strict";
import { hdRecipe } from "./support.mjs";
import { buildMesh } from "../tools/scene.mjs";
import { applyEvents } from "../tools/events.mjs";
import { fromGLB, toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";

const motion = seconds => [{
  group:"Body", times:[0,seconds/2,seconds], direction:[1,0,0], degrees:[0,10,0]
}];
const clips = () => [
  {name:"A",loop:true,motion:motion(2)},
  {name:"B",loop:false,motion:motion(3)}
];
const marker = (clip,name,percent) => ({clip,name,percent});

test("Event exports share labels, phases and final clip times independent of input order",()=>{
  const scene={...hdRecipe(),clips:clips()};
  scene.clips[0].motion=motion(4);
  const mesh=buildMesh(scene);
  const input=[marker("B","конец",100),marker("A","b",12.5),marker("A"," a ",12.5),marker("A","b",0)];
  applyEvents(scene,input);
  const bytes=toGLB(scene,{mesh});
  const glb=fromGLB(bytes).json.animations,unity=unityScene(scene,undefined,mesh);
  assert.deepEqual(glb[0].extras,{loop:true,events:[
    {name:"b",percent:0,time:0},{name:"a",percent:12.5,time:.5},{name:"b",percent:12.5,time:.5}
  ]});
  assert.deepEqual(glb[1].extras,{loop:false,events:[{name:"конец",percent:100,time:3}]});
  for(const [index,clip] of unity.clips.entries())assert.deepEqual(clip.events,glb[index].extras.events);
  applyEvents(scene,[...input].reverse());
  assert.deepEqual(toGLB(scene,{mesh}),bytes);
  assert.deepEqual(unityScene(scene,undefined,mesh),unity);
});

test("Single motion keeps legacy exports unless a marker requires a named clip",()=>{
  const scene={...hdRecipe(),motion:motion(1.5)};
  const mesh=buildMesh(scene),before=toGLB(scene,{mesh});
  applyEvents(scene,[]);
  assert.equal(scene.clips,undefined);
  assert.equal(unityScene(scene,undefined,mesh).schema,1);
  assert.deepEqual(toGLB(scene,{mesh}),before);
  applyEvents(scene,[marker("Orbit","tick",50)]);
  const unity=unityScene(scene,undefined,mesh);
  assert.equal(unity.schema,2);
  assert.equal(unity.clips[0].events[0].time,.75);
  assert.deepEqual(fromGLB(toGLB(scene,{mesh})).json.animations[0].extras.events,unity.clips[0].events);
  const named={motion:motion(2),clipName:"Track"};
  applyEvents(named,[marker("Track","tick",25)]);
  assert.equal(named.clips[0].name,"Track");
});

test("Invalid animation markers fail atomically with the clip name and index",()=>{
  const scene={clips:clips()},good=marker("B","valid",0);
  for(const bad of [
    null,marker("missing","x",0),marker("A","",25),marker("B","a\nb",20),
    marker("B"," valid ",0),...[100,-1,101,"5",NaN,Infinity].map(p=>marker("A","x",p))
  ]){
    assert.throws(()=>applyEvents(scene,[good,bad]),/events\[1\] \//);
    assert.deepEqual(scene.clips,clips());
  }
  assert.throws(()=>applyEvents(scene,{}),/array/);
  assert.throws(()=>applyEvents({},[good]),/B: unknown clip/);
  assert.throws(()=>applyEvents({clips:[{name:"B",motion:motion(0)}]},[good]),/B: missing clip duration/);
});
