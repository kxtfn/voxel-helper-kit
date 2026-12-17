import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { RULES_RAW, hdRecipe, foxProject, removeProject, runIn, nearList } from "./support.mjs";
import { normalizeConfig } from "../tools/config.mjs";
import { buildMesh } from "../tools/scene.mjs";
import { unityScene } from "../tools/bb2unity.mjs";

const settings = unitsPerStud => normalizeConfig({ ...RULES_RAW, targets: { unity: { unitsPerStud } } });

test("Unity scale is positive and defaults to one for legacy projects", () => {
  for (const n of [0, -1, "1", Infinity])
    assert.throws(() => settings(n), /voxel.config.json: targets.unity.unitsPerStud/);
  assert.equal(normalizeConfig({ ...RULES_RAW, targets: {} }).unityUnitsPerStud, 1);
});

test("Unity joints, faces, UVs and winding match the shared scene after Z reflection", () => {
  const recipe = hdRecipe(), mesh = buildMesh(recipe);
  const scene = unityScene(recipe, settings(2));
  assert.equal(scene.triangles, mesh.triangles);
  assert.equal(Buffer.from(scene.png, "base64").subarray(1, 4).toString(), "PNG");
  assert.equal(scene.nodes.length, mesh.groups.length);
  const convert = ([x,y,z]) => [2*x, 2*y, -2*z];
  let triangles = 0;
  for (const [i, node] of scene.nodes.entries()) {
    const group = mesh.groups[i];
    assert.equal(node.name, group.name);
    assert.equal(node.parent, group.parent ?? "");
    nearList(node.offset, convert(group.translation));
    for (const [j, part] of node.parts.entries()) {
      let vertex = 0, index = 0;
      for (const face of group.meshes[j].faces) {
        const first = vertex;
        for (const [k, p] of face.world.entries()) {
          nearList(part.positions.slice(3*vertex, 3*vertex+3), convert(p.map((v, a) => v-group.pivot[a])));
          nearList(part.uv.slice(2*vertex, 2*vertex+2), [face.uv[k][0], 1-face.uv[k][1]]);
          vertex++;
        }
        for (let k = first+1; k+1 < vertex; k++) {
          assert.deepEqual(part.indices.slice(index, index+3), [first, k+1, k]);
          index += 3;
          triangles++;
        }
      }
      assert.equal(index, part.indices.length);
    }
  }
  assert.equal(triangles, mesh.triangles);
});

test("Unity CLI checks missing and stale exports without writing", t => {
  const root = foxProject("unity");
  t.after(() => removeProject(root));
  const file = root + "/out/export/fox_flare.vhkscene";
  const run = (...args) => runIn(root, "bb2unity.mjs", "fox_flare", ...args);
  assert.equal(run("--check").status, 1);
  assert.ok(!existsSync(file));
  assert.equal(run().status, 0);
  const bytes = readFileSync(file);
  assert.equal(run("--check").status, 0);
  writeFileSync(file, "stale");
  assert.equal(run("--check").status, 1);
  assert.equal(readFileSync(file, "utf8"), "stale");
  assert.equal(run().status, 0);
  assert.deepEqual(readFileSync(file), bytes);
});
