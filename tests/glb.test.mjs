// Meshes from Node (bb2glb.mjs): one GLB per model with a mesh per group, a texture atlas, the atlas map and
// the hashes that tie an uploaded mesh to its model.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { near, nearList, probeRecipe, hdRecipe, blockCount, foxProject, removeProject } from "./support.mjs";
import { toGLB, fromGLB, buildMesh, parseArgs as glbArgs, compareRenders, turnY, atlasMap, atlasMapText, main as glbMain, uploads } from "../tools/bb2glb.mjs";
import { renderTriangles, renderRGBA, hexToRGB } from "../tools/voxel_render.mjs";
import { posedBoxes, groupPivot, groupParent } from "../tools/pose.mjs";
import { blockColor } from "../tools/colors.mjs";
import { meshHash, generate } from "../tools/bb2recipe.mjs";
import { loadHelpers } from "../tools/art_preview.mjs";

// the GLB container read by hand: header, chunks, alignment
function readContainer(buf) {
  assert.equal(buf.toString("latin1", 0, 4), "glTF");
  assert.equal(buf.readUInt32LE(4), 2, "version 2");
  assert.equal(buf.readUInt32LE(8), buf.length, "length in the header");
  const jsonLen = buf.readUInt32LE(12);
  assert.equal(buf.readUInt32LE(16), 0x4e4f534a, "first chunk is JSON");
  assert.equal(jsonLen % 4, 0, "JSON chunk padded to 4");
  const json = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));
  const binAt = 20 + jsonLen;
  assert.equal(binAt % 4, 0, "BIN chunk starts on 4");
  const binLen = buf.readUInt32LE(binAt);
  assert.equal(buf.readUInt32LE(binAt + 4), 0x004e4942, "second chunk is BIN");
  assert.equal(binLen % 4, 0, "BIN chunk padded to 4");
  assert.equal(binAt + 8 + binLen, buf.length, "nothing after the BIN chunk");
  return { json, bin: buf.subarray(binAt + 8, binAt + 8 + binLen) };
}

const tinyRecipe = (groups, grid = 0.25) => ({ grid, palette: { primary: "#8E949C", dark: "#2B2B33" }, groups });
const hiddenFaces = (recipe) => {
  // independent count: an axis-aligned face of a box covered whole by the opposite face of a touching box
  // of the same group (recipe units; flats are plates 0.05 stud on the face)
  let n = 0;
  const grid = recipe.grid;
  const meshOf = (b) => (["neon", "metal", "ice"].includes(b.m) ? b.m : "");
  for (const g of Object.values(recipe.groups)) for (const mat of new Set(g.blocks.map(meshOf))) {
    const boxes = g.blocks.filter((b) => meshOf(b) === mat).map((b) => {
      const lo = b.at.map((v) => v * grid), size = b.size.map((v) => v * grid);
      if (b.flat) {
        const [axis, side] = { front: [2, -1], back: [2, 1], left: [0, -1], right: [0, 1], top: [1, 1], bottom: [1, -1] }[b.flat];
        const edge = side < 0 ? lo[axis] : lo[axis] + size[axis];
        lo[axis] = side < 0 ? edge - 0.05 : edge;
        size[axis] = 0.05;
      }
      return { lo, hi: lo.map((v, i) => v + size[i]) };
    });
    boxes.forEach((a, i) => {
      for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
        const plane = side ? a.hi[axis] : a.lo[axis];
        const covered = boxes.some((b, j) => j !== i && Math.abs((side ? b.lo[axis] : b.hi[axis]) - plane) < 1e-9
          && [0, 1, 2].every((k) => k === axis || (b.lo[k] <= a.lo[k] + 1e-9 && b.hi[k] >= a.hi[k] - 1e-9)));
        if (covered) n++;
      }
    });
  }
  return n;
};

test("bb2glb: a valid GLB container (header glTF 2, JSON chunk, BIN chunk on 4), deterministic", () => {
  const recipe = hdRecipe();
  const a = toGLB(recipe), b = toGLB(recipe);
  assert.ok(Buffer.isBuffer(a));
  assert.ok(a.equals(b), "two calls give the same bytes");
  const { json, bin } = readContainer(a);
  assert.equal(json.asset.version, "2.0");
  assert.equal(json.buffers.length, 1);
  assert.equal(json.buffers[0].byteLength, bin.length);
  for (const v of json.bufferViews) {
    assert.equal(v.byteOffset % 4, 0, "buffer views on 4");
    assert.ok(v.byteOffset + v.byteLength <= bin.length);
  }
  for (const acc of json.accessors) if (acc.type === "VEC3" && acc.componentType === 5126 && json.meshes.some((m) => m.primitives[0].attributes.POSITION === json.accessors.indexOf(acc))) {
    assert.ok(Array.isArray(acc.min) && Array.isArray(acc.max), "POSITION has min and max");
  }
  // the base material (named as the recipe) and metal (whistle, lamp) with the atlas, NEAREST filter, PNG in BIN
  assert.deepEqual(json.materials.map((m) => m.name), ["detail_sample", "metal"]);
  for (const m of json.materials) assert.equal(m.pbrMetallicRoughness.baseColorTexture.index, 0);
  assert.deepEqual([json.samplers[0].magFilter, json.samplers[0].minFilter], [9728, 9728]);
  assert.equal(json.images[0].mimeType, "image/png");
  const view = json.bufferViews[json.images[0].bufferView];
  assert.equal(bin.readUInt32BE(view.byteOffset), 0x89504e47, "the image is a PNG");
  // read back: indices inside, uv inside the image, triangles counter-clockwise from outside (glTF front faces)
  const back = fromGLB(a);
  for (const tri of back.triangles) {
    for (const [u, v] of tri.uv) assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1, `uv ${u},${v}`);
    const e1 = tri.p[1].map((x, k) => x - tri.p[0][k]), e2 = tri.p[2].map((x, k) => x - tri.p[0][k]);
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    assert.ok(c[0] * tri.n[0] + c[1] * tri.n[1] + c[2] * tri.n[2] > 0, `${tri.group}: clockwise triangle`);
  }
  const shapes = fromGLB(toGLB(tinyRecipe({ Body: { blocks: [
    { at: [0, 0, 0], size: [2, 2, 2], c: "primary", shape: "wedge" }, { at: [4, 0, 0], size: [2, 2, 2], c: "primary", shape: "corner" },
    { at: [8, 0, 0], size: [2, 4, 2], c: "dark", shape: "cylinder" },
  ] } })));
  for (const tri of shapes.triangles) {
    const e1 = tri.p[1].map((x, k) => x - tri.p[0][k]), e2 = tri.p[2].map((x, k) => x - tri.p[0][k]);
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    assert.ok(c[0] * tri.n[0] + c[1] * tri.n[1] + c[2] * tri.n[2] > 0, "shapes: clockwise triangle");
  }
  const flat = toGLB(recipe, { textured: false });
  assert.ok(!flat.equals(a), "the flat atlas differs from the textured one");
  readContainer(flat);
});

test("bb2glb: nodes are Root and the recipe's groups on the joint chain, at the joint in studs", () => {
  const recipe = hdRecipe();
  const { json } = readContainer(toGLB(recipe));
  const names = json.nodes.map((n) => n.name);
  assert.deepEqual(names, ["Root", ...Object.keys(recipe.groups), "Body_metal", "Hat_metal"]);
  assert.deepEqual(json.scenes[json.scene].nodes, [0]);
  const parentOf = new Map();
  json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parentOf.set(json.nodes[c].name, json.nodes[i].name)));
  assert.equal(parentOf.get("Head"), "Body");
  assert.equal(parentOf.get("Hat"), "Head");
  assert.equal(parentOf.get("Prop"), "ArmR");
  assert.equal(parentOf.get("Body"), "Root");
  assert.equal(parentOf.get("Legs"), "Root");
  // node translation is local (glTF); summed along the chain it is the joint of the group in studs, turned
  // 180 degrees about Y in the file (x -> -x, z -> -z: the importer turns it back)
  const world = (name) => {
    const n = json.nodes.find((x) => x.name === name);
    const t = n.translation ?? [0, 0, 0];
    const p = parentOf.get(name);
    return p ? world(p).map((v, i) => v + t[i]) : t;
  };
  for (const name of Object.keys(recipe.groups)) {
    nearList(world(name), turnY(groupPivot(recipe.groups[name], recipe.grid)), 1e-6, name);
    const node = json.nodes.find((x) => x.name === name);
    assert.equal(json.meshes[node.mesh].name, name, "mesh named as its group");
  }
  near(world("Head")[1], 22 * 0.125, 1e-9, "Head joint y = 22 units of 0.125");
  // every node hangs on the parent groupParent gives (a recipe parent wins over the joint table)
  const moved = { ...recipe, groups: { ...recipe.groups, Head: { ...recipe.groups.Head, parent: "Root" } } };
  const back = fromGLB(toGLB(moved));
  for (const n of back.nodes.filter((x) => moved.groups[x.name])) assert.equal(n.parent, groupParent(moved, n.name) ?? "Root", n.name);
  assert.equal(back.nodes.find((x) => x.name === "Head").parent, "Root");
  nearList(back.nodes.find((x) => x.name === "Hat").world, groupPivot(recipe.groups.Hat, recipe.grid), 1e-6, "Hat under a moved Head");
});

test("bb2glb: probe triangles = 12 x blocks - 2 x hidden faces; hidden faces only inside a group", () => {
  const probe = probeRecipe();
  const blocks = blockCount(probe);
  const hidden = hiddenFaces(probe);
  assert.equal(hidden, 2, "the backs of the two eye plates lie on the head");
  const mesh = buildMesh(probe);
  assert.equal(mesh.triangles, 12 * blocks - 2 * hidden);
  assert.equal(fromGLB(toGLB(probe)).triangles.length, 12 * blocks - 2 * hidden);
  // two touching cubes: one group -> 2 hidden faces, two groups -> none (groups move)
  const a = { at: [0, 0, 0], size: [2, 2, 2], c: "primary" }, b = { at: [2, 0, 0], size: [2, 2, 2], c: "dark" };
  assert.equal(buildMesh(tinyRecipe({ Body: { blocks: [a, b] } })).triangles, 20);
  assert.equal(buildMesh(tinyRecipe({ Body: { blocks: [a] }, Head: { blocks: [b] } })).triangles, 24);
  // a smaller neighbour does not hide the bigger face, the bigger one hides the smaller face
  const small = { at: [2, 0, 0], size: [1, 1, 1], c: "dark" };
  assert.equal(buildMesh(tinyRecipe({ Body: { blocks: [a, small] } })).triangles, 22);
  // the sample at grid 0.125
  const hd = hdRecipe();
  assert.equal(buildMesh(hd).triangles, 12 * posedBoxes(hd).length - 2 * hiddenFaces({ ...hd, groups: Object.fromEntries(Object.entries(hd.groups).map(([k, g]) => [k, { ...g, blocks: posedBoxesBlocks(hd, k) }])) }));
});
// the expanded block list of a group (mirror copies included), as recipe blocks
function posedBoxesBlocks(recipe, group) {
  const out = [];
  for (const b of recipe.groups[group].blocks) {
    out.push(b);
    if (b.mirror) out.push({ ...b, at: [-(b.at[0] + b.size[0]), b.at[1], b.at[2]], flat: b.flat === "left" ? "right" : b.flat === "right" ? "left" : b.flat });
  }
  return out;
}

test("bb2glb: wedge, corner and cylinder keep their shapes", () => {
  const r = tinyRecipe({ Body: { blocks: [
    { at: [0, 0, 0], size: [2, 2, 2], c: "primary", shape: "wedge" },
    { at: [4, 0, 0], size: [2, 2, 2], c: "primary", shape: "corner" },
    { at: [8, 0, 0], size: [2, 4, 2], c: "dark", shape: "cylinder" },
  ] } });
  // wedge: 3 quads + 2 triangles = 8; corner: 1 quad + 4 triangles = 6; cylinder: 2 x 16-gon + 16 quads = 60
  assert.equal(buildMesh(r).triangles, 8 + 6 + 60);
});

test("bb2glb: reject non-finite or non-positive atlas density before packing",()=>{
  const probe=probeRecipe();
  for(const texelsPerUnit of [0,-1,Infinity,NaN,null,"4"])
    assert.throws(()=>buildMesh(probe,{texelsPerUnit}),/texelsPerUnit/);
});

test("bb2glb: touching faces keep the same tolerance on either side of a plane",()=>{
  for(const gap of [0,5e-10,-5e-10,2e-9,-2e-9]){
    const make=x=>({cf:[x,0,0,1,0,0,0,1,0,0,0,1],size:[1,1,1],color:"#CCCCCC",group:"Body"});
    const restBoxes=[make(0),make(1+gap),make(2+2*gap)];
    for(const order of [restBoxes,restBoxes.slice().reverse()]){
      const recipe={...tinyRecipe({Body:{pivot:[0,0,0],blocks:[]}}),restBoxes:order};
      assert.equal(buildMesh(recipe).triangles,Math.abs(gap)>1e-9?36:28);
    }
  }
});

test("bb2glb: atlas is a power of two within maxAtlas; texelsPerUnit halves when it does not fit", () => {
  const hd = hdRecipe();
  const m = buildMesh(hd);
  const pow2 = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
  assert.ok(pow2(m.atlas.width) && pow2(m.atlas.height), `${m.atlas.width}x${m.atlas.height}`);
  assert.ok(m.atlas.width <= 1024 && m.atlas.height <= 1024);
  assert.equal(m.texelsPerUnit, 4);
  const small = buildMesh(hd, { maxAtlas: m.atlas.width / 2 });
  assert.ok(small.texelsPerUnit < 4, "halved");
  assert.ok(small.atlas.width <= m.atlas.width / 2 && small.atlas.height <= m.atlas.width / 2);
  assert.throws(() => buildMesh(hd, { maxAtlas: 8 }), /atlas/);
  // the image in the GLB is the atlas
  const g = fromGLB(toGLB(hd));
  assert.deepEqual([g.texture.width, g.texture.height], [m.atlas.width, m.atlas.height]);
});

test("bb2glb: without texture every texel of a face is blockColor of its block", () => {
  const hd = hdRecipe();
  const m = buildMesh(hd, { textured: false });
  const boxes = posedBoxes(hd);
  for (const f of m.faces) {
    const want = hexToRGB(boxes[f.box].color);
    for (let y = f.rect.y; y < f.rect.y + f.rect.h; y++) for (let x = f.rect.x; x < f.rect.x + f.rect.w; x++) {
      const o = (y * m.atlas.width + x) * 4;
      assert.deepEqual([...m.atlas.rgba.subarray(o, o + 3)], want, `${boxes[f.box].group} face texel ${x},${y}`);
    }
  }
  // read back: the texel at the centre of every triangle is the colour of the block whose face it lies on
  const g = fromGLB(toGLB(hd, { textured: false }));
  for (const t of g.triangles) {
    const c = [0, 1, 2].map((k) => (t.p[0][k] + t.p[1][k] + t.p[2][k]) / 3);
    const uv = [0, 1].map((k) => (t.uv[0][k] + t.uv[1][k] + t.uv[2][k]) / 3);
    const px = Math.floor(uv[0] * g.texture.width), py = Math.floor(uv[1] * g.texture.height);
    const o = (py * g.texture.width + px) * 4;
    const got = [...g.texture.rgba.subarray(o, o + 3)];
    const owners = boxes.filter((b) => b.group === t.group && onFace(b, c, t.n));
    assert.ok(owners.length, `triangle of ${t.group} at ${c} lies on no block`);
    assert.ok(owners.some((b) => hexToRGB(b.color).every((v, k) => v === got[k])), `${t.group}: ${got} vs ${owners.map((b) => b.color)}`);
  }
  // with texture the texels of a textured face vary around the block colour
  const tm = buildMesh(hd);
  const felt = tm.faces.find((f) => boxes[f.box].tex === "felt" && f.rect.w * f.rect.h > 16);
  const seen = new Set();
  for (let y = felt.rect.y; y < felt.rect.y + felt.rect.h; y++) for (let x = felt.rect.x; x < felt.rect.x + felt.rect.w; x++) seen.add(tm.atlas.rgba[(y * tm.atlas.width + x) * 4]);
  assert.ok(seen.size > 3, "felt has several shades");
});
// is point p on the face of axis-aligned box b whose outward normal is n?
function onFace(b, p, n) {
  const axis = [0, 1, 2].find((k) => Math.abs(n[k]) > 0.99);
  if (axis === undefined) return false;
  const c = b.cf.slice(0, 3), h = b.size.map((s) => s / 2);
  if (Math.abs(p[axis] - (c[axis] + Math.sign(n[axis]) * h[axis])) > 1e-4) return false;
  return [0, 1, 2].every((k) => k === axis || Math.abs(p[k] - c[k]) <= h[k] + 1e-4);
}

test("renderTriangles: a box as 12 triangles draws like renderRGBA of the box", () => {
  const view = { eye: [3, 4, -6], target: [0, 0, 0], fov: 40 };
  const opts = { width: 120, height: 120, background: "#000000", shadow: false };
  const r = tinyRecipe({ Body: { pivot: [0, 0, 0], blocks: [{ at: [-4, -4, -4], size: [8, 8, 8], c: "primary" }] } });
  const g = fromGLB(toGLB(r, { textured: false }));
  assert.equal(g.triangles.length, 12);
  const a = renderTriangles(g.triangles, view, opts), b = renderRGBA(posedBoxes(r), view, opts);
  let differ = 0;
  for (let i = 0; i < a.rgba.length; i += 4) if (Math.abs(a.rgba[i] - b.rgba[i]) > 2) differ++;
  assert.ok(differ < 30, `${differ} pixels differ`);
});

test("bb2glb: the sample from its GLB and from posedBoxes at rest draws alike (mean pixel difference < 3 %)", () => {
  const hd = hdRecipe();
  const textured = compareRenders(hd, { size: 200 });
  assert.ok(textured.diff < 0.03, `textured: ${(textured.diff * 100).toFixed(2)} %`);
  const flat = compareRenders(hd, { size: 200, textured: false });
  assert.ok(flat.diff < 0.03, `flat: ${(flat.diff * 100).toFixed(2)} %`);
});

test("bb2glb: neon, metal and ice blocks go to <Group>_<material> child meshes with their own materials", () => {
  const g = (at, size, c, m) => ({ at, size, c, ...(m ? { m } : {}) });
  const groups = {
    Body: { pivot: [0, 0, 0], blocks: [g([-4, 0, -2], [8, 6, 4], "primary"), g([-1, 2, -3], [2, 2, 1], "dark", "metal"), g([-4, 6, -2], [8, 1, 4], "primary", "neon")] },
    Head: { pivot: [0, 7, 0], blocks: [g([-3, 7, -3], [6, 6, 6], "primary"), g([-3, 13, -3], [6, 1, 6], "dark", "ice")] },
    Extra: { pivot: [0, 8, 4], blocks: [g([-1, 8, 4], [2, 2, 2], "primary", "neon")] }, // only neon: node without its own mesh
  };
  const r = { ...tinyRecipe(groups), id: "mats" };
  const { json } = readContainer(toGLB(r));
  const byName = new Map(json.nodes.map((n, i) => [n.name, { ...n, i }]));
  const parentOf = new Map();
  json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parentOf.set(json.nodes[c].name, json.nodes[i].name)));
  assert.deepEqual(json.nodes.map((n) => n.name), ["Root", "Body", "Head", "Extra", "Body_neon", "Body_metal", "Head_ice", "Extra_neon"]);
  for (const [child, group] of [["Body_neon", "Body"], ["Body_metal", "Body"], ["Head_ice", "Head"], ["Extra_neon", "Extra"]]) {
    const n = byName.get(child);
    assert.equal(parentOf.get(child), group, `${child} hangs on ${group}`);
    assert.ok(!n.translation && !n.rotation && !n.scale && !n.matrix, `${child}: identity local transform`);
    assert.equal(json.meshes[n.mesh].name, child);
    assert.equal(json.materials[json.meshes[n.mesh].primitives[0].material].name, child.split("_")[1], `${child}: material`);
  }
  assert.equal(byName.get("Extra").mesh, undefined, "a group of only neon blocks keeps its node, no mesh");
  assert.equal(json.materials[json.meshes[byName.get("Body").mesh].primitives[0].material].name, "mats");
  // the materials
  const mat = Object.fromEntries(json.materials.map((m) => [m.name, m]));
  assert.deepEqual(Object.keys(mat), ["mats", "neon", "metal", "ice"]);
  assert.deepEqual(mat.neon.emissiveFactor, [1, 1, 1]);
  assert.equal(mat.neon.emissiveTexture.index, 0);
  assert.deepEqual([mat.metal.pbrMetallicRoughness.metallicFactor, mat.metal.pbrMetallicRoughness.roughnessFactor], [1, 0.35]);
  assert.equal(mat.ice.alphaMode, "BLEND");
  assert.equal(mat.ice.pbrMetallicRoughness.baseColorFactor[3], 0.75);
  for (const m of json.materials) assert.equal(m.pbrMetallicRoughness.baseColorTexture.index, 0, "one atlas for all");
  // the triangle total is the one of the same blocks without materials, less the faces now between meshes;
  // culling stays inside a mesh: the neon top of Body and the ice top of Head keep their touching faces
  const plain = { ...r, groups: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, { ...v, blocks: v.blocks.map(({ m, ...b }) => b) }])) };
  const split = buildMesh(r), whole = buildMesh(plain);
  // kept now: Body top and the neon bottom, the metal back on Body, Head top and the ice bottom = 5 faces
  assert.equal(split.triangles, whole.triangles + 2 * 5);
  assert.equal(split.triangles, 12 * 6 - 2 * hiddenFaces(r));
  const back = fromGLB(toGLB(r));
  assert.equal(back.triangles.length, split.triangles);
  assert.equal(back.triangles.filter((t) => t.neon).length, 24, "the two neon blocks");
  assert.ok(back.triangles.filter((t) => t.node === "Head_ice").every((t) => t.group === "Head" && t.material === "ice"));
  // a recipe whose material blocks touch nothing plain: the same total as before the split
  const apart = { ...r, groups: { Body: groups.Body, Extra: groups.Extra } };
  apart.groups = { ...apart.groups, Body: { ...groups.Body, blocks: [groups.Body.blocks[0], g([-1, 2, -8], [2, 2, 1], "dark", "metal")] } };
  const apartPlain = { ...apart, groups: Object.fromEntries(Object.entries(apart.groups).map(([k, v]) => [k, { ...v, blocks: v.blocks.map(({ m, ...b }) => b) }])) };
  assert.equal(buildMesh(apart).triangles, buildMesh(apartPlain).triangles);
  // drawn from the GLB, neon is unlit as in the box renderer
  const c = compareRenders(r, { size: 160 });
  assert.ok(c.diff < 0.002, `neon/metal/ice recipe: ${(c.diff * 100).toFixed(3)} %`);
});

test("bb2glb: the file faces +Z (turned 180 degrees about Y for the Roblox importer); fromGLB turns it back", () => {
  // one block at our +X / -Z (in front of the figure, on its left hand side seen from the front)
  const z0 = (list) => list.map((x) => x + 0); // -0 -> 0
  const r = { ...tinyRecipe({ Body: { pivot: [0, 0, 0], blocks: [{ at: [0, 0, 0], size: [2, 2, 2], c: "primary" }] },
    Prop: { pivot: [4, 0, -6], parent: "Body", blocks: [{ at: [4, 0, -8], size: [2, 2, 2], c: "dark" }] } }), id: "turn" };
  const { json, bin } = readContainer(toGLB(r, { textured: false }));
  const prop = json.nodes.find((n) => n.name === "Prop");
  assert.deepEqual(z0(prop.translation), [-1, 0, 1.5], "joint (1, 0, -1.5) studs -> (-1, 0, 1.5)");
  const acc = json.accessors[json.meshes[prop.mesh].primitives[0].attributes.POSITION];
  const v = json.bufferViews[acc.bufferView];
  const pos = new Float32Array(Uint8Array.from(bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)).buffer, 0, acc.count * 3);
  // the block spans x 1..1.5, z -2..-1.5 in our axes; local to the joint x 0..0.5, z -0.5..0 -> file x -0.5..0, z 0..0.5
  const xs = [], zs = [];
  for (let i = 0; i < acc.count; i++) { xs.push(pos[i * 3] + prop.translation[0]); zs.push(pos[i * 3 + 2] + prop.translation[2]); }
  assert.deepEqual(z0([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]), [-1.5, -1, 1.5, 2], "at -X / +Z in the file");
  assert.deepEqual(z0([acc.min[0], acc.max[0], acc.min[2], acc.max[2]]), [-0.5, 0, 0, 0.5]);
  // normals turned too: the block's front face (-Z for us) is +Z in the file
  const nacc = json.accessors[json.meshes[prop.mesh].primitives[0].attributes.NORMAL];
  const nv = json.bufferViews[nacc.bufferView];
  const nrm = new Float32Array(Uint8Array.from(bin.subarray(nv.byteOffset, nv.byteOffset + nv.byteLength)).buffer, 0, nacc.count * 3);
  const zNormals = new Set();
  for (let i = 0; i < nacc.count; i++) if (Math.abs(nrm[i * 3 + 2]) > 0.5) zNormals.add(nrm[i * 3 + 2]);
  // the face that is the block's front (-Z) for us sits at file z = 0.5 (local) with normal +1
  for (let i = 0; i < nacc.count; i++) if (nrm[i * 3 + 2] > 0.5) assert.equal(pos[i * 3 + 2], 0.5, "the front face of the block points +Z in the file");
  assert.deepEqual([...zNormals].sort(), [-1, 1]);
  // read back: our axes again
  const back = fromGLB(toGLB(r, { textured: false }));
  const pts = back.triangles.filter((t) => t.group === "Prop").flatMap((t) => t.p);
  assert.deepEqual(z0([Math.min(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[2])), Math.max(...pts.map((q) => q[2]))]), [1, 1.5, -2, -1.5], "fromGLB: +X / -Z");
  assert.deepEqual(z0(back.nodes.find((n) => n.name === "Prop").world), [1, 0, -1.5]);
  // a front face read back points to -Z and is counter-clockwise from outside (a turn keeps the winding)
  const front = back.triangles.filter((t) => t.group === "Prop" && t.n[2] < -0.5);
  assert.equal(front.length, 2);
  for (const t of back.triangles) {
    const e1 = t.p[1].map((x, k) => x - t.p[0][k]), e2 = t.p[2].map((x, k) => x - t.p[0][k]);
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    assert.ok(c[0] * t.n[0] + c[1] * t.n[1] + c[2] * t.n[2] > 0);
  }
});

test("bb2glb: arguments", () => {
  assert.deepEqual(glbArgs(["a", "b"]).ids, ["a", "b"]);
  assert.equal(glbArgs(["a"]).flat, false);
  assert.equal(glbArgs(["a", "--flat"]).flat, true);
  const f = glbArgs(["--file", "tests/fixtures/detail_sample.bbt", "--archetype", "biped", "--grid", "0.125"]);
  assert.deepEqual([f.ids, f.archetype, f.grid], [["detail_sample"], "biped", 0.125]);
  assert.throws(() => glbArgs([]), /usage/);
  assert.throws(() => glbArgs(["a", "--nope"]), /unknown option/);
  assert.throws(() => glbArgs(["--file", "x.bbt"]), /--archetype/);
  assert.throws(() => glbArgs(["a", "--grid", "0.125"]), /--file/);
});


// ---- the atlas map --------------------------------------------------------------------------------
// The flat atlas repainted from the map alone: a transparent image, every rectangle (padding included) filled with
// blockColor of its block. This is what a game does to recolour a mesh at runtime.
function repaint(map, recipe) {
  const rgba = new Uint8Array(map.width * map.height * 4);
  const blocks = new Map();
  for (const [group, index, x, y, w, h] of map.rects) {
    const key = `${group}:${index}`;
    if (!blocks.has(key)) {
      const block = posedBoxesBlocks(recipe, group)[index - 1];
      assert.ok(block, `${key} is a block of the recipe`);
      blocks.set(key, hexToRGB(blockColor(recipe.palette, block, group, index)));
    }
    const c = blocks.get(key);
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
      const o = (j * map.width + i) * 4;
      rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
    }
  }
  return rgba;
}

test("atlas map: repainting from the map gives exactly the atlas bytes of the flat GLB", () => {
  const root = foxProject("atlas");
  try {
    const fox = loadHelpers(["fox_flare"], root).get("fox_flare").recipe;
    for (const recipe of [hdRecipe(), fox]) {
      const mesh = buildMesh(recipe, { textured: false });
      const map = atlasMap(recipe, mesh);
      assert.equal(map.rects.length, mesh.faces.length, "one rectangle per exported face");
      assert.ok(Buffer.from(repaint(map, recipe)).equals(Buffer.from(fromGLB(toGLB(recipe, { textured: false })).texture.rgba)), recipe.id);
      // the textured build packs the same rectangles, only the texels differ
      assert.deepEqual(atlasMap(recipe, buildMesh(recipe)), map);
    }
  } finally {
    removeProject(root);
  }
});

test("atlas map: rectangles inside the image with their padding, never overlapping; group and index as the jitter counts", () => {
  const hd = hdRecipe();
  const mesh = buildMesh(hd, { textured: false });
  const map = atlasMap(hd, mesh);
  const cover = new Uint8Array(map.width * map.height);
  const boxes = posedBoxes(hd);
  map.rects.forEach(([group, index, x, y, w, h], k) => {
    assert.ok(x >= 0 && y >= 0 && x + w <= map.width && y + h <= map.height, `rect ${k} inside`);
    const f = mesh.faces[k];
    assert.deepEqual([x + 1, y + 1, w - 2, h - 2], [f.rect.x, f.rect.y, f.rect.w, f.rect.h], `rect ${k} = face + 1 texel round`);
    assert.equal(boxes.filter((b) => b.group === group)[index - 1], boxes[f.box], `rect ${k}: ${group}[${index}]`);
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) cover[j * map.width + i]++;
  });
  assert.ok(cover.every((n) => n <= 1), "no texel in two rectangles");
  const text = atlasMapText(map); // one rectangle per line, the same JSON back
  assert.deepEqual(JSON.parse(text), map);
  assert.equal(text.split("\n").filter((l) => l.startsWith("    [")).length, map.rects.length);
  assert.equal(map.hash, meshHash(hd));
});

test("bb2glb --flat writes the map next to the GLBs; --check passes when fresh and fails on a stale map or GLB", async () => {
  const root = foxProject("glb-cli");
  const quiet = { log: () => {} };
  try {
    const cfg = (await import("../tools/config.mjs")).loadConfig(root);
    const opts = { ...quiet, cfg };
    await assert.rejects(glbMain(["fox_flare", "--flat", "--check"], opts), /out of date/);
    const written = await glbMain(["fox_flare", "--flat"], opts);
    assert.deepEqual(written.map((p) => p.slice(root.length + 1)), ["out/export/fox_flare.glb", "out/export/fox_flare.flat.glb", "out/atlas/fox_flare.json"]);
    await glbMain(["fox_flare", "--flat", "--check"], opts);
    await glbMain(["--all", "--flat", "--check"], opts);
    const mapPath = `${root}/out/atlas/fox_flare.json`;
    writeFileSync(mapPath, readFileSync(mapPath, "utf8").replace(/"width": \d+/, '"width": 1'));
    await assert.rejects(glbMain(["fox_flare", "--flat", "--check"], opts), /out of date: .*atlas\/fox_flare\.json/);
    await glbMain(["fox_flare", "--check"], opts); // the textured GLB alone is still fresh
    writeFileSync(`${root}/out/export/fox_flare.glb`, "x");
    await assert.rejects(glbMain(["fox_flare", "--check"], opts), /out of date: .*export\/fox_flare\.glb/);
    assert.equal(glbArgs(["a", "--check"]).check, true);
  } finally {
    removeProject(root);
  }
});

// ---- hashes and uploads ------------------------------------------------------------------------------
test("meshHash: blocks and colours count, id / anim / archetype don't; recipe and map carry the same one", () => {
  const root = foxProject("hash");
  try {
    const g = generate(root);
    assert.deepEqual(g.errors, []);
    const recipe = JSON.parse(g.files[Object.keys(g.files).find((p) => p.endsWith("fox_flare.json"))]);
    const { hash, ...rest } = recipe;
    assert.equal(hash, meshHash(rest), "the recipe's hash is meshHash of the rest");
    assert.equal(meshHash({ ...rest, id: "x", anim: "Spin", archetype: "biped", hash: "zz" }), hash, "id, anim, archetype and hash don't count");
    const moved = JSON.parse(JSON.stringify(rest));
    moved.groups.Body.blocks[0].at[1] += 1;
    assert.notEqual(meshHash(moved), hash, "geometry counts");
    const recoloured = JSON.parse(JSON.stringify(rest));
    recoloured.palette.primary = "#000000";
    assert.notEqual(meshHash(recoloured), hash, "colours count");
    assert.equal(atlasMap(rest).hash, hash, "the map has the recipe's hash");
  } finally {
    removeProject(root);
  }
});

test("bb2glb --assets lists stale uploads; --record stamps them; an unchanged model keeps its upload valid", async () => {
  const root = foxProject("assets");
  const log = [];
  try {
    const cfg = (await import("../tools/config.mjs")).loadConfig(root);
    const run = (args) => glbMain(args, { cfg, log: (l) => log.push(l) });
    await assert.rejects(run(["--assets"]), /missing/);
    await assert.rejects(run(["--record", "fox_flare"]), /missing/);
    await run(["--record", "fox_flare", "--asset", "123456"]);
    let entry = JSON.parse(readFileSync(`${root}/art/export/assets.json`, "utf8")).fox_flare;
    assert.equal(entry.asset, "rbxassetid://123456");
    assert.ok(/^[0-9a-f]{16}$/.test(entry.hash) && /^[0-9a-f]{16}$/.test(entry.glb));
    assert.deepEqual(uploads(cfg), []);
    // an entry without a hash (added by hand) is stale until --record
    writeFileSync(`${root}/art/export/assets.json`, JSON.stringify({ _comment: "x", fox_flare: "rbxassetid://1" }, null, 2));
    await assert.rejects(run(["--assets"]), /1 stale upload/);
    assert.match(log.join("\n"), /fox_flare: no hash recorded .*--record fox_flare/);
    await run(["--record", "fox_flare"]);
    entry = JSON.parse(readFileSync(`${root}/art/export/assets.json`, "utf8")).fox_flare;
    assert.equal(entry.asset, "rbxassetid://1");
    // rebuilding the GLB and the map of the same model changes nothing
    await run(["fox_flare", "--flat"]);
    assert.deepEqual(uploads(cfg), []);
    // the .bbt changes colour: the upload is stale
    const bbtPath = `${root}/art/helpers/fox_flare.bbt`;
    writeFileSync(bbtPath, readFileSync(bbtPath, "utf8").replace("primary #F4F7FB", "primary #123456"));
    const stale = uploads(cfg);
    assert.equal(stale.length, 1);
    assert.match(stale[0].reason, /the model changed since the upload/);
    assert.throws(() => glbArgs(["--assets", "x"]), /give no ids/);
    assert.throws(() => glbArgs(["--all"]), /--flat/);
    assert.throws(() => glbArgs(["a", "b", "--record", "--asset", "1"]), /one id/);
    assert.throws(() => glbArgs(["a", "--asset", "1"]), /goes with --record/);
    assert.ok(existsSync(`${root}/out/export/fox_flare.flat.glb`));
  } finally {
    removeProject(root);
  }
});
