import test from "node:test";
import assert from "node:assert/strict";
import { tempProject, removeProject, nearList } from "./support.mjs";
import { loadCatalog } from "../tools/catalog.mjs";
import { movingBoxes } from "../tools/orbit.mjs";
import { fromGLB, toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";

function rig(t, axis = "x", scale = 0.5, angles = [0,90], extra = {}, clips) {
  const models = {
    rig: { kind:"prop", file:"rig.bbt", sockets:{ end:{ group:"ForearmR", slot:"pin", at:[1,0,0] } } },
    pin: { kind:"equipment", file:"pin.bbt", slot:"pin", anchor:[0,0,0] },
  };
  const pose = { seconds:2, joints:{ ForearmR:{axis,angles}, ArmR:{axis,angles} } };
  const layouts = { demo:[
    { name:"host", asset:"rig", pose, ...extra },
    { name:"tip", asset:"pin", attach:"host.end", scale },
  ] };
  const root = tempProject("joints", {
    "art/catalog.json": JSON.stringify({ models, layouts, animationSets: clips && { actor:{ layout:"demo", clips } } }),
    "art/rig.bbt": `model rig
palette primary #8181CC
group Body 0 0 0
group ArmR 1 4 0 Body
box ArmR upper 0 2 -1 2 2 2 primary
group ForearmR 1 2 0 ArmR
box ForearmR lower 0 0 -1 2 2 2 primary
`,
    "art/pin.bbt": `model pin
palette primary #8181CC
group Body 0 0 0
box Body part -1 -1 -1 2 2 2 primary
`,
  });
  t.after(() => removeProject(root));
  return { root, scene:loadCatalog(root).build(clips ? "actor" : "demo") };
}

test("Scaled attachment follows both hinges and returns to rest", t => {
  const {scene} = rig(t), g = scene.grid;
  const tip = time => movingBoxes(scene,time).find(b => b.group === "tip.Body");
  nearList(tip(1).size,[g,g,g]);
  nearList(tip(1).cf,[g,6*g,-2*g]);
  nearList(tip(2).cf,tip(0).cf);
});

test("Unity and GLB encode Y rotation in their respective coordinates", t => {
  const {scene, root} = rig(t,"y"), s = Math.SQRT1_2;
  const unity = unityScene(scene,root);
  const arm = unity.nodes.find(n => n.name === "host.ArmR");
  assert.equal(arm.rotationTimes[12],1);
  nearList(arm.rotations.slice(48,52),[0,-s,0,s]);
  const bytes = toGLB(scene), {json} = fromGLB(bytes);
  const clip = json.animations[0];
  assert.equal(clip.name,"demo");
  for (const sampler of clip.samplers) {
    const input = json.accessors[sampler.input], output = json.accessors[sampler.output];
    assert.equal(output.count,input.count);
    assert.equal(output.count,25);
    assert.equal(json.bufferViews[output.bufferView].byteLength,output.count*16);
  }
  assert.equal(unity.clipName,clip.name);
  const channel = clip.channels.find(c => json.nodes[c.target.node].name === arm.name);
  assert.equal(channel.target.path,"rotation");
  const a = json.accessors[clip.samplers[channel.sampler].output];
  const offset = 28 + bytes.readUInt32LE(12) + json.bufferViews[a.bufferView].byteOffset + (a.byteOffset ?? 0);
  nearList([0,1,2,3].map(i => bytes.readFloatLE(offset+4*(48+i))),[0,s,0,s]);
});

test("Catalog rejects invalid hinge data and conflicting loop lengths", t => {
  assert.throws(() => rig(t,"w"), /ForearmR/);
  assert.throws(() => rig(t,"x",0), /scale/);
  assert.throws(() => rig(t,"x",1,[0,181]), /ForearmR/);
  assert.throws(() => rig(t,"x",1,[0,1],{orbit:{seconds:4,radius:1}}), /durations/);
});

function actor(t, overrides = {}) {
  const shot = {
    name:"Cast", loop:false,
    poses:{ host:{ seconds:1, smooth:true, joints:{ArmR:{axis:"x",angles:[0,45,90,45]}} } },
    ground:{ root:"host.Body", feet:["host.ForearmR"] },
    ...overrides,
  };
  return rig(t,"x",0.5,[0,90],{at:[1,3,2]},[{name:"Idle"},shot]);
}

test("Clip sets share geometry and restore unused channels in both exports", t => {
  const {root,scene} = actor(t);
  const bytes = toGLB(scene);
  assert.deepEqual(bytes,toGLB(scene));
  const {json} = fromGLB(bytes);
  const u = unityScene(scene,root);
  assert.equal(u.schema,2);
  assert.deepEqual(u.clips.map(c => [c.name,c.loop]),[["Idle",true],["Cast",false]]);
  assert.deepEqual(json.animations.map(c => [c.name,c.extras.loop]),[["Idle",true],["Cast",false]]);
  for (const clip of json.animations) assert.equal(clip.channels.length,3);
  const base = u.nodes.find(n => n.name === "host.Body").offset;
  nearList(u.clips[0].tracks.find(n => n.name === "host.Body").positions,[...base,...base]);
  const cast = u.clips[1].tracks;
  const body = cast.find(n => n.name === "host.Body");
  nearList(body.positions,base);
  assert.ok(body.positions[3*24+1] < base[1]);
  nearList(cast.find(n => n.name === "host.ForearmR").rotations,[0,0,0,1,0,0,0,1]);
});

test("Foot height stays constant while the joint rotates through intermediate keys", t => {
  const {scene} = actor(t);
  const motion = scene.clips[1].motion;
  const arm = motion.find(a => a.group === "host.ArmR");
  assert.ok(arm.degrees[13]-arm.degrees[12] > 3);
  for (const time of arm.times) {
    const {cf,size} = movingBoxes({...scene,motion},time).find(b => b.group === "host.ForearmR");
    nearList([cf[1] - size.reduce((v,s,i) => v+s*Math.abs(cf[6+i])/2,0)],[3*scene.grid]);
  }
});

test("Invalid animation set names, targets and foot groups report the source", t => {
  assert.throws(() => actor(t,{name:"Idle"}), /catalog.json.*duplicate clip/);
  assert.throws(() => actor(t,{poses:{typo:{}}}), /catalog.json.*invalid pose/);
  assert.throws(() => actor(t,{ground:{root:"host.Body",feet:["missing"]}}), /catalog.json.*feet/);
});
