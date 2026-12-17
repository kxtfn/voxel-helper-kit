import test from "node:test";
import assert from "node:assert/strict";
import { tempProject, removeProject, nearList } from "./support.mjs";
import { loadCatalog } from "../tools/catalog.mjs";
import { movingBoxes } from "../tools/orbit.mjs";
import { fromGLB, toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";

function rig(t, axis = "x", scale = 0.5, angles = [0,90], extra = {}) {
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
    "art/catalog.json": JSON.stringify({ models, layouts }),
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
  return { root, scene:loadCatalog(root).build("demo") };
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
