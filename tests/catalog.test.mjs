import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { tempProject, removeProject, runIn, nearList } from "./support.mjs";
import { loadCatalog } from "../tools/catalog.mjs";
import { fromGLB, toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";

function project(t, extra = []) {
  const models = {
    host: { kind: "prop", file: "host.bbt", sockets: { top: { group: "Body", slot: "hat", at: [3, 5, 0] } } },
    hat: { kind: "equipment", file: "hat.bbt", slot: "hat", anchor: [1, 0, 0] },
  };
  const room = [
    { name: "rack", asset: "host", at: [5, 0, 2], yaw: 90 },
    { name: "gear", asset: "hat", attach: "rack.top" },
    { name: "spare", asset: "hat", at: [-4, 0, 0] },
    ...extra,
  ];
  const source = id => "model " + id + "\npalette primary #8181CC\ngroup Body 0 0 0\nbox Body part 0 0 0 2 2 2 primary\n";
  const root = tempProject("catalog", {
    "art/catalog.json": JSON.stringify({ models, layouts: { room } }),
    "art/host.bbt": source("host"), "art/hat.bbt": source("hat"),
  }, { targets: { unity: { unitsPerStud: 2 } } });
  t.after(() => removeProject(root));
  return root;
}

test("Rotated host carries anchored equipment into GLB and Unity without moving the spare", t => {
  const root = project(t), catalog = loadCatalog(root);
  const scene = catalog.build("room"), g = scene.grid;
  nearList(scene.groups["gear.Body"].pivot, [5, 5, 0]);
  nearList(scene.restBoxes[1].cf.slice(0, 3), [6*g, 6*g, -g]);
  nearList(scene.restBoxes[2].cf.slice(0, 3), [-3*g, g, g]);
  assert.equal(catalog.build("hat").kind, "equipment");
  const glb = fromGLB(toGLB(scene));
  const child = glb.nodes.find(n => n.name === "gear.Body");
  assert.equal(child.parent, "rack.Body");
  nearList(child.world, [5*g, 5*g, 0]);
  const unity = unityScene(scene, root);
  nearList(unity.nodes[1].offset, [0, 10*g, 4*g]);
  assert.equal(unity.triangles, glb.triangles.length);
});

test("Catalog rejects invalid attachments and ambiguous placements", t => {
  for (const [entry, pattern] of [
    [{ name: "other", asset: "hat", attach: "rack.top" }, /occupied socket rack.top/],
    [{ name: "other", asset: "host", attach: "rack.top" }, /incompatible/],
    [{ name: "other", asset: "hat", attach: "missing.top" }, /missing/],
    [{ name: "rack", asset: "hat" }, /unique name/],
    [{ name: "other", asset: "hat", yaw: 25 }, /quarter turns/],
  ]) assert.throws(() => loadCatalog(project(t, [entry])).build("room"), pattern);
});

test("Catalog check compares all three outputs and never writes stale files", t => {
  const root = project(t), file = root + "/out/export/catalog/room.png";
  const run = (...args) => runIn(root, "catalog.mjs", "--all", ...args);
  assert.equal(run("--check").status, 1);
  assert.ok(!existsSync(file));
  assert.equal(run().status, 0);
  assert.equal(run("--check").status, 0);
  writeFileSync(file, "stale");
  assert.equal(run("--check").status, 1);
  assert.equal(readFileSync(file, "utf8"), "stale");
});
