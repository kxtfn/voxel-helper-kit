import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {angleAt} from "../tools/keyframes.mjs";
import {transferPose} from "../tools/pose_transfer.mjs";

const arm={group:"host.Arm",axis:"x",keys:[[0,0],[25,30],[75,-30]],interpolation:"linear"};
const pose=(angle,axis="x",group=arm.group)=>({group,axis,angle});

test("A pose edits only changed joints, inserts neutral starts and preserves input arrays",()=>{
  const tracks=[structuredClone(arm)],source=[pose(24),pose(-12,"z","hand"),pose(0,"y","neutral")];
  const patch=transferPose(tracks,50,false,source,angleAt);
  assert.deepEqual(patch,[
    {...arm,keys:[[0,0],[25,30],[50,24],[75,-30]]},
    {group:"hand",axis:"z",keys:[[0,0],[50,-12]],interpolation:"smooth"}
  ]);
  patch[0].keys[0][1]=99;
  assert.deepEqual(tracks,[arm]);
  assert.deepEqual(transferPose(tracks,50,false,[pose(0,"y")],angleAt),[]);
  assert.deepEqual(transferPose(tracks,25,false,[pose(30)],angleAt),[]);
  assert.deepEqual(transferPose([],0,true,[pose(10)],angleAt)[0].keys,[[0,10]]);
  assert.deepEqual(transferPose(tracks,100,false,[pose(20)],angleAt)[0].keys.at(-1),[100,20]);
});

test("A different axis can replace an isolated rotation, but not change another pose",()=>{
  const only={...arm,keys:[[0,0],[25,30]]};
  const [changed]=transferPose([only],25,true,[pose(30,"z")],angleAt);
  assert.deepEqual(changed,{...only,axis:"z"});
  const [reset]=transferPose([arm],25,true,[pose(0,"z")],angleAt);
  assert.deepEqual(reset,{...arm,keys:[[0,0],[25,0],[75,-30]]});
  assert.throws(()=>transferPose([arm],25,true,[pose(10,"x","other"),pose(45,"y")],angleAt),/host.Arm/);
});

test("Embedded pose transfer validates timing, duplicates and malformed tracks",()=>{
  const embedded=runInNewContext("("+transferPose.toString()+")");
  assert.equal(embedded([arm],50,false,[pose(23)],angleAt)[0].keys[2][1],23);
  for(const p of [-1,20.5,100,101])assert.throws(()=>embedded([arm],p,true,[pose(1)],angleAt));
  for(const invalid of [[pose(NaN)],[pose(181)],[pose(45,"w")],[pose(5),pose(6)]])
    assert.throws(()=>embedded([arm],25,false,invalid,angleAt),/host.Arm/);
  for(const keys of [[],[[1,0]],[[0,0],[0,30]],[[0,200]]])
    assert.throws(()=>embedded([{...arm,keys}],25,false,[pose(2)],angleAt),/host.Arm/);
});
