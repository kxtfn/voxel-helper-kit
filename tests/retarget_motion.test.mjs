import test from "node:test";
import assert from "node:assert/strict";
import { hdRecipe, nearList, RULES } from "./support.mjs";
import { retargetClip } from "../tools/retarget.mjs";
import { exportMotion } from "../tools/retarget_motion.mjs";
import { toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";
import { auditAnimations } from "../tools/animation_audit.mjs";

const key = (T,X=0,Y=0,Z=0) => ({T,X,Y,Z,Interp:"linear"});
const clip = {Length:1.2,Loop:false,Tracks:{Body:{
  Rot:[key(0),key(.6,90,90,0),key(1.2,90,90,90)],
  Pos:[key(0),key(.6,1,2,-3),key(1.2,1,2,3)]
}},Events:[{T:1.2,Name:"End"},{T:.6,Name:"Step"}]};

test("Baked offsets and local rotations share keys and pass GLB/Unity audit",()=>{
  const scene = hdRecipe();
  const baked = retargetClip(clip,scene,scene,{joints:{Body:"Body"},fps:5});
  const before = structuredClone(baked);
  const result = exportMotion("Turn",baked,RULES);
  assert.deepEqual(baked,before);
  assert.deepEqual(result.events,[{name:"Step",time:.6,percent:50},{name:"End",time:1.2,percent:100}]);
  const [track] = result.motion;
  assert.equal(track.holdEnd,true);
  assert.equal(track.times.at(-1),clip.Length);
  const i = track.times.indexOf(.6);
  nearList(track.quaternions[i],[.5,.5,-.5,.5]);
  nearList(track.deltas[i],[1,2,-3]);
  scene.clips = [result];
  const data = auditAnimations(toGLB(scene),unityScene(scene),"Turn");
  assert.equal(data.animations[0].channels.length,2);
});

test("Float32 collisions retain endpoints and matching poses with continuous signs",()=>{
  const times = [0,1e-49,.5,.50000001,.99999999,1];
  const Rot = times.map((t,i)=>key(t,[0,45,95,330,380,360][i]));
  const Pos = times.map((t,i)=>key(t,i));
  const [track] = exportMotion("Turn",{Length:1,Loop:false,Tracks:{Body:{Rot,Pos}}}).motion;
  assert.deepEqual(track.times,[0,.50000001,1]);
  assert.deepEqual(track.deltas.map(d=>d[0]),[0,3,5]);
  nearList(track.quaternions[1],[-Math.sin(Math.PI/12),0,0,Math.cos(Math.PI/12)]);
  nearList(track.quaternions[2],[0,0,0,1]);
});

test("Full rotations close with either quaternion sign and exclude duplicate loop markers",()=>{
  const Rot = [0,1,2,3,4].map(t=>key(t,t*90));
  const loop = {Length:4,Loop:true,Tracks:{Body:{Rot}}};
  const [track] = exportMotion("Spin",loop).motion;
  assert.equal(track.deltas,undefined);
  nearList(track.quaternions.at(-1),[0,0,0,-1]);
  const events = (...times)=>exportMotion("Spin",{...loop,Events:times.map(T=>({T,Name:"Cue"}))});
  assert.throws(()=>events(3.99999999),/Spin.*loop endpoint/);
  assert.throws(()=>events(.5,.50000001),/Spin.*duplicate event/);
  assert.throws(()=>events(-1),/Spin.*event time/);
  Rot.at(-1).X = 330;
  assert.throws(()=>exportMotion("Spin",loop),/Spin: Body.*loop seam/);
});

test("Malformed baked channels report the clip and joint",()=>{
  const invalid = (edit,pattern)=>{
    const copy = structuredClone(clip);
    edit(copy.Tracks.Body);
    assert.throws(()=>exportMotion("Turn",copy),pattern);
  };
  invalid(t=>t.Pos[1].T=.2,/Turn: Body.*position/);
  invalid(t=>t.Rot[1].Z=Infinity,/Turn: Body.*rotation/);
  invalid(t=>t.Rot.at(-1).T=1,/Turn: Body.*spanning/);
  assert.throws(()=>exportMotion("Turn",{...clip,Length:1e-50}),/Turn.*Length/);
});
