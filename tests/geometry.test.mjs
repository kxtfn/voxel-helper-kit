import test from "node:test";
import assert from "node:assert/strict";
import { bbt, tempProject, removeProject, nearList } from "./support.mjs";
import { parseBBT, toBBModel } from "../tools/bbgen.mjs";
import { loadCatalog } from "../tools/catalog.mjs";
import { movingBoxes } from "../tools/orbit.mjs";
import { fromGLB, toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";
import { viewFor } from "../tools/art_preview.mjs";
import { IDENTITY } from "../tools/pose.mjs";

test("Camera handles animated bounds larger than the spread argument limit", () => {
  const box = { cf: IDENTITY, size: [1, 2, 1], color: "#FFFFFF" };
  assert.deepEqual(viewFor(Array(22000).fill(box), "34"), viewFor([box], "34"));
});

const source = (...lines) => bbt("model sample", "palette primary #8899AA", "group Body 0 0 0", ...lines);
for (const kind of ["octagon","ellipsoid", "dome", "cylinder", "taper", "arch", "ring"]) {
  test(kind + " is symmetric, compact, non-overlapping and reproducible", () => {
    const hollow = kind === "arch" || kind === "ring";
    const text = source(kind + " Body test -5 0 0 11 8 6 primary" + (hollow ? " 2" : "") + " neon");
    const model = parseBBT(text);
    const cells = new Set();
    for (const { at: [x,y,z], size: [w,h,d], tags } of model.groups[0].blocks) {
      assert.equal(tags.m, "neon");
      for (let i=x; i<x+w; i++) for (let j=y; j<y+h; j++) for (let k=z; k<z+d; k++) {
        const key = [i,j,k].join();
        assert.ok(!cells.has(key));
        cells.add(key);
      }
    }
    assert.ok(model.groups[0].blocks.length < cells.size);
    for (const key of cells) {
      const [x,y,z] = key.split(",").map(Number);
      assert.ok(x >= -5 && x <= 5 && y >= 0 && y < 8 && z >= 0 && z < 6);
      assert.ok(cells.has([-x,y,z].join()));
    }
    assert.equal(cells.has("0,3,2"), !hollow);
    assert.deepEqual(toBBModel(model), toBBModel(parseBBT(text)));
  });
}

test("Form errors point to the source line and name", () => {
  for (const line of ["ring Body bad 0 0 0 8 8 3 primary 4", "dome Body bad 0 0 0 8 8 3 primary flat:front"])
    assert.throws(() => parseBBT(source(line), "form.bbt"), /form.bbt:4: bad/);
});

test("Subdivided orbit moves a socket and its child once, with matching Unity and GLB keys", t => {
  const model = { kind: "prop", file: "sample.bbt", subdivision: 2, slot: "pin", anchor: [0,2,0],
    sockets: { peg: { slot: "pin", group: "Body", at: [0,6,0] } } };
  const make = seconds => ({
    models: { sample: model },
    layouts: { test: [
      { name: "host", asset: "sample", orbit: { seconds, radius: 3 } },
      { name: "child", asset: "sample", attach: "host.peg" },
    ] },
  });
  const dir = tempProject("orbits", {
    "art/catalog.json": JSON.stringify(make(4)),
    "art/sample.bbt": source("box Body b -1 0 -1 2 2 2 primary"),
  }, { targets: { unity: { unitsPerStud: 2 } } });
  t.after(() => removeProject(dir));
  const scene = loadCatalog(dir).build("test"), g = scene.grid;
  nearList(scene.groups["child.Body"].pivot, [3,2,0]);
  nearList(movingBoxes(scene, 1)[1].cf.slice(0,3), [0,2.5*g,3*g]);
  assert.deepEqual(movingBoxes(scene, 0), movingBoxes(scene, 4));
  const unity = unityScene(scene, dir);
  nearList(unity.nodes[0].positions.slice(48,51), [0,0,-6*g]);
  assert.equal(unity.nodes[0].times.at(-1), 4);
  assert.equal(unity.nodes[1].times, undefined);
  const bytes = toGLB(scene);
  const { json } = fromGLB(bytes);
  const loop = json.animations[0];
  assert.equal(loop.channels.length, 1);
  const sampler = loop.samplers[0];
  const a = json.accessors[sampler.output];
  const start = 28 + bytes.readUInt32LE(12) + json.bufferViews[a.bufferView].byteOffset;
  const key = i => [0,1,2].map(k => bytes.readFloatLE(start + 12*i + 4*k));
  nearList(key(16), [0,0,-3*g]);
  nearList(key(0), key(a.count-1));
  assert.deepEqual(toGLB(scene), bytes);
});
