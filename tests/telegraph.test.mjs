import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {effect} from "../tools/effects.mjs";
import {editorPage} from "../tools/effect_editor.mjs";
import {RULES} from "./support.mjs";

const spec={
  kind:"telegraph",warningFrames:5,seconds:1,fps:12,radius:14,seed:77,
  colors:["#FF4230","#FFA024","#FFEEDD"],rings:2,sparks:4,shards:3,
  cue:{scene:"golem",group:"base",clip:"Quake",phase:.1,offset:[0,1,-9]}
};
const make=patch=>effect("warning",{...spec,...patch},RULES);

test("A fixed ground boundary fills before the first impact frame, in Unity units",()=>{
  const fx=make();
  assert.deepEqual(fx,make());
  assert.equal(fx.warningFrames,5);
  assert.equal(fx.frames.length,12);
  const radius=spec.radius*RULES.defaultGrid*RULES.unityUnitsPerStud;
  for(const frame of fx.frames.slice(0,5)){
    assert.equal(frame.xyz.length,frame.rgba.length*9);
    assert.ok(frame.xyz.every((n,i)=>Number.isFinite(n)&&(i%3!==1||n===0)));
    assert.ok(Math.abs(Math.max(...frame.xyz)-radius)<1e-5);
    assert.deepEqual(frame.xyz.slice(0,27),fx.frames[0].xyz.slice(0,27));
  }
  assert.notDeepEqual(fx.frames[0].xyz,fx.frames[4].xyz);
  assert.ok(fx.frames[5].xyz.some((v,i)=>i%3===1&&v>0));
  for(const frame of fx.frames)assert.ok(frame.rgba.length>0);
});

test("The warning interval needs a cue and at least two frames for each stage",()=>{
  for(const patch of [{warningFrames:1},{warningFrames:11},{warningFrames:3.5},{warningFrames:undefined},
    {cue:undefined},{rings:0},{kind:"burst"},{trail:{start:0,end:.5,width:1,seconds:.1}}])
    assert.throws(()=>make(patch),/warning: .*telegraph/);
  assert.equal(make({warningFrames:10}).frames.length,12);
  assert.throws(()=>make({fps:9000,warningFrames:8000}),/too many triangles/);
});

test("The embedded browser generator exports the same boss effect as Node",()=>{
  const source=editorPage({}).split("<script>")[1].split("const data=")[0];
  const json=runInNewContext(source+'JSON.stringify(generateEffect("warning",spec,cfg))',{spec,cfg:RULES});
  assert.equal(json,JSON.stringify(make()));
});
