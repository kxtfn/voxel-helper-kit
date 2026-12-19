import test from "node:test";
import assert from "node:assert/strict";
import { hdRecipe, RULES, nearList } from "./support.mjs";
import { eulerQuaternion, movingBoxes, quaternionKeys } from "../tools/orbit.mjs";
import { posedBoxes } from "../tools/pose.mjs";
import { auditAnimations } from "../tools/animation_audit.mjs";
import { toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";

const identity = [0,0,0,1];
const negate = q => q.map(v => -v);
const key = ([X,Y,Z]) => [{T:0,X,Y,Z}];

test("Compound quaternion tracks reproduce the Euler pose at nested pivots", () => {
  const scene = hdRecipe();
  scene.restBoxes = posedBoxes(scene);
  const angles = {Body:[23,-71,45], Legs:[-37,90,117]};
  const shift = [1,2,-3];
  scene.motion = Object.entries(angles).map(([group,rot]) => ({
    group, times:[0,1], holdEnd:true, quaternions:[identity,eulerQuaternion(rot)],
    ...(group === "Body" ? {deltas:[[0,0,0],shift]} : {})
  }));
  const clip = {Length:1, Tracks:{
    Body:{Rot:key(angles.Body),Pos:key(shift)}, Legs:{Rot:key(angles.Legs)}
  }};
  const expected = posedBoxes(scene,clip);
  movingBoxes(scene,2).forEach(({cf},i) => nearList(cf,expected[i].cf,1e-10));
});

test("SLERP follows the shortest arc at constant speed even with opposite key signs", () => {
  const scene = hdRecipe();
  scene.restBoxes = posedBoxes(scene);
  const end = eulerQuaternion([0,0,160]);
  scene.motion = [{group:"Body",times:[0,.8,1],quaternions:[identity,negate(end),end]}];
  for (const [t,z] of [[.2,40],[.9,160],[1,0]]) {
    const expected = posedBoxes(scene,{Length:1, Tracks:{Body:{Rot:key([0,0,z])}}});
    movingBoxes(scene,t).forEach(({cf},i) => nearList(cf,expected[i].cf,1e-10));
  }
});

test("GLB and Unity preserve combined channels, handedness and continuous signs", () => {
  const scene = hdRecipe(), cfg = {...RULES,unityUnitsPerStud:2.4};
  const q = eulerQuaternion([60,20,-45]), [x,y,z,w] = q;
  const motion = [{group:"Body",times:[0,.4,1],quaternions:[identity,negate(q),identity],
    deltas:[[0,0,0],[1,2,-3],[0,0,0]]}];
  scene.clips = [{name:"Turn",loop:true,motion}];
  const unity = unityScene(scene,cfg), track = unity.clips[0].tracks[0];
  nearList(track.rotations,[...identity,-x,-y,z,w,...identity]);
  assert.deepEqual(track.times,track.rotationTimes);
  const glb = toGLB(scene);
  assert.equal(auditAnimations(glb,unity,"sample",cfg).animations[0].channels.length,2);
  assert.deepEqual(motion[0].quaternions[1],negate(q));
});

test("Quaternion export rejects invalid rotations and collapsed float times by joint", () => {
  const track = {group:"Body",times:[0,1],quaternions:[identity,identity]};
  const keys = patch => quaternionKeys({...track,...patch},v=>v);
  for (const q of [[0,0,0,0],[0,0,0,2],[0,0,NaN,1],[0,0,1]])
    assert.throws(() => keys({quaternions:[identity,q]}),/Body.*unit.*key 1/);
  assert.throws(() => keys({times:[0,1,1+1e-9],quaternions:[identity,identity,identity]}),/Body.*time.*key 2/);
  assert.throws(() => keys({quaternions:[identity]}),/Body.*quaternion/);
  assert.throws(() => keys({degrees:[0,90]}),/Body.*degrees/);
});
