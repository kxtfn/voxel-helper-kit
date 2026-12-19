import test from "node:test";
import assert from "node:assert/strict";
import { hdRecipe, RULES } from "./support.mjs";
import { auditAnimations } from "../tools/animation_audit.mjs";
import { toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";

const cfg={...RULES,unityUnitsPerStud:2.4};
const audit=(glb,unity)=>auditAnimations(glb,unity,"sample",cfg);
function fixture(){
  const scene=hdRecipe(),group="Body",times=[0,.45,.9];
  const motion=[
    {group,times,deltas:[[0,0,0],[1,2,-3],[0,0,0]]},
    {group,times,direction:[0,1,0],degrees:[0,80,0]}
  ];
  scene.clips=[{name:"Turn",loop:false,motion,events:[{name:"Step",percent:50,time:.45}]}];
  return {glb:toGLB(scene),unity:unityScene(scene,cfg),motion};
}

test("Animation audit accepts static, legacy and multi-channel exports in different coordinate systems",()=>{
  const {glb,unity,motion}=fixture(),scene=hdRecipe();
  assert.equal(audit(toGLB(scene),unityScene(scene,cfg)).animations,undefined);
  scene.motion=motion;
  assert.equal(audit(toGLB(scene),unityScene(scene,cfg)).animations[0].name,"Orbit");
  unity.clips[0].tracks[0].rotations=unity.clips[0].tracks[0].rotations.map(n=>-n);
  assert.equal(audit(glb,unity).animations[0].extras.events[0].name,"Step");
});

test("Animation audit identifies broken Unity channels, timings, loop mode and markers",()=>{
  const {glb,unity}=fixture();
  const broken=(edit,error)=>{
    const copy=structuredClone(unity);
    edit(copy.clips[0].tracks[0],copy.clips[0]);
    assert.throws(()=>audit(glb,copy),error);
  };
  broken(track=>track.positions[3]+=1,/sample: Turn: Body\/translation: value differs at key 1/);
  broken(track=>track.rotations[5]*=-1,/Body\/rotation: value differs at key 1/);
  broken(track=>track.rotationTimes=[0,.5,.9],/Body\/rotation: .*time at key 1/);
  broken(track=>track.positions.pop(),/key count/);
  broken(track=>{delete track.positions;delete track.times},/GLB channel Body\/translation/);
  broken((_,clip)=>clip.loop=true,/loop mode/);
  broken((_,clip)=>clip.events[0].time=.4,/event 0/);
  broken((_,clip)=>delete clip.events,/event count/);
});

test("Animation audit reads binary key values and rejects corrupted GLB samples and duration bounds",()=>{
  const {glb,unity}=fixture(),json=audit(glb,unity);
  const sampler=json.animations[0].samplers[1];
  const offset=index=>28+glb.readUInt32LE(12)+json.bufferViews[json.accessors[index].bufferView].byteOffset;
  const broken=Buffer.from(glb);
  broken.writeFloatLE(.25,offset(sampler.output));
  assert.throws(()=>audit(broken,unity),/Body\/rotation: non-unit quaternion/);
  const times=Buffer.from(glb);
  times.writeFloatLE(.8,offset(sampler.input)+8);
  unity.clips[0].tracks[0].rotationTimes=[0,.45,.8];
  assert.throws(()=>audit(times,unity),/duration bounds/);
  assert.throws(()=>audit(glb.subarray(0,-1),unity),/sample: invalid GLB header/);
});

test("Loop audit checks the seam even if both exporters agree on the same broken pose",()=>{
  const {motion}=fixture(),scene=hdRecipe();
  scene.clips=[{name:"Loop",loop:true,motion}];
  const check=()=>audit(toGLB(scene),unityScene(scene,cfg));
  motion[0].deltas[2][1]=.5;
  assert.throws(check,/Loop: Body\/translation: loop seam/);
  motion[0].deltas[2][1]=0;
  motion[1].degrees=[-180,0,180];
  assert.doesNotThrow(check);
  motion[1].degrees[2]=179;
  assert.throws(check,/Loop: Body\/rotation: loop seam/);
  scene.clips[0].loop=false;
  assert.doesNotThrow(check);
});
