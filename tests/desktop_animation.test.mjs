import test from "node:test";
import assert from "node:assert/strict";
import {applyDesktopAnimation} from "../tools/desktop_animation.mjs";
import {applyEvents} from "../tools/events.mjs";

const apply=(scene,edits=[])=>applyDesktopAnimation(scene,edits,assert.fail);
const edit=(index,times,values,name="Once")=>["@edit",name,String(index),times,values];
const motion=()=>[
  {group:"Body",direction:[0,-1,0],times:[0,1,2],degrees:[0,60,0]},
  {group:"Body",times:[0,2],deltas:[[0,0,0],[0,0,0]]}
];
function fixture(){
  const first={name:"Once",motion:motion(),loop:false};
  const scene={clips:[first,{name:"Idle",motion:motion(),loop:true}],motion:first.motion};
  applyEvents(scene,[{clip:"Once",name:"Tap",percent:25}]);
  return scene;
}

test("Desktop timeline preserves source keys and retimes events with both channels",()=>{
  const scene=fixture(),baseline=structuredClone(scene);
  const {rows,saved}=apply(scene);
  assert.equal(saved,"");
  assert.deepEqual(scene,baseline);
  assert.ok(rows.startsWith("@clip\tOnce\t0\n@track\tOnce\t0\tBody\tdegrees\t0,1,2\t0,60,0\n"+
    "@track\tOnce\t1\tBody\tdeltas\t0,2\t0,0,0,0,0,0\n@clip\tIdle\t1\n"));
  const changes=[edit(1,"0,4","0,0,0,3,-2,1"),edit(0,"0,1.50,4","0,90,-40"),edit(0,"0,1,2","0,60,0","Idle")];
  const result=apply(scene,changes);
  assert.equal(result.rows,rows);
  assert.equal(result.saved,"@edit\tOnce\t0\t0,1.5,4\t0,90,-40\n@edit\tOnce\t1\t0,4\t0,0,0,3,-2,1\n");
  assert.equal(scene.motion,scene.clips[0].motion);
  assert.deepEqual(scene.motion[0].direction,[0,-1,0]);
  assert.deepEqual(scene.motion[1].deltas,[[0,0,0],[3,-2,1]]);
  assert.ok(scene.motion.every(t=>t.holdEnd));
  assert.deepEqual(scene.clips[0].events,[{name:"Tap",percent:25,time:1}]);
  assert.deepEqual(scene.clips[1],baseline.clips[1]);
  const reopened=fixture();
  assert.deepEqual(apply(reopened,result.saved.trimEnd().split("\n").map(l=>l.split("\t"))),result);
  assert.deepEqual(reopened,scene);
});

test("Desktop standalone orbit keeps its original single-clip export shape",()=>{
  assert.deepEqual(apply({}),{rows:"",saved:""});
  const scene={motion:[motion()[1]]};
  const result=apply(scene,[edit(0,"0,.5,1","0,0,0,1,2,3,0,0,0","Orbit")]);
  assert.ok(result.rows.startsWith("@clip\tOrbit\t1\n"));
  assert.deepEqual(scene.motion[0].deltas[1],[1,2,3]);
  assert.equal(scene.clips,undefined);
  assert.equal(scene.motion[0].holdEnd,undefined);
});

test("Invalid native edits never partially update other channels or clips",()=>{
  const first=edit(0,"0,2","0,40");
  for(const [bad,reason] of [
    [first,/duplicate/],
    [edit(9,"0,2","0,40"),/unknown/],
    [edit(0,"0,2","0,40","Missing"),/unknown/],
    [edit(1,"0,3","0,0,0,1,2,3"),/duration/],
    [edit(1,"0,2","0,0,0"),/values/],
    [edit(1,"0,2","0,0,0,1,2,"),/decimal/],
    [edit(1,"0,2","0,0,0,1,2,1e50"),/decimal/],
    [edit(0,"0,1,1.000000001,2","0,0,0,0","Idle"),/Float32/],
    [edit(0,"1,2","0,0","Idle"),/Float32/],
    [edit(0,"0,1,2","10,-179,10","Idle"),/180/],
    [edit(0,"0,2","0,1","Idle"),/loop/],
    [edit(1,"0,2","0,0,0,1,0,0","Idle"),/loop/]
  ]){
    const scene=fixture();
    assert.throws(()=>apply(scene,[first,bad]),reason);
    assert.deepEqual(scene,fixture());
  }
});
