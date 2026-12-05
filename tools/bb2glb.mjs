// Exports a block recipe as a glTF 2.0 binary (.glb) mesh, straight from Node, for close-up models in Roblox.
//
// Usage (folders come from voxel.config.json):
//   node tools/bb2glb.mjs <id…> [--flat] [--check] [--out <dir>] [--compare <sheet.png>]
//       writes <dir>/<id>.glb (default dir: paths.export); with --flat also <id>.flat.glb (the same mesh and atlas
//       without face textures) and the atlas map paths.atlas/<id>.json
//   node tools/bb2glb.mjs --file <path.bbt|.bbmodel> --archetype <a> [--grid 0.125] [same options]
//       exports a single model file that isn't listed in the project (no atlas map is written for it)
//   node tools/bb2glb.mjs --all --flat [--check]
//       re-exports every model that already has an atlas map in paths.atlas
//   node tools/bb2glb.mjs --assets
//       checks the uploaded meshes listed in paths.assets against the current recipes: prints every stale
//       upload and exits with 1 if there is any (writes nothing)
//   node tools/bb2glb.mjs --record <id…>
//       after an upload: stamps the paths.assets entries of these ids with the hash of their recipe and of their
//       .flat.glb
//   node tools/bb2glb.mjs --record <id> --asset rbxassetid://…
//       the same for one id, setting its asset id first; this is how a new entry is created (and assets.json
//       itself, if it doesn't exist yet)
// Ids and --file are resolved the same way as in art_preview.mjs (loadHelpers). Each written file is reported with
// its triangle count and atlas size. --check writes nothing: it compares the GLBs and atlas maps with what is on
// disk and fails on any difference. --compare renders the first id both from its GLB and from posedBoxes at rest
// (three views, using the preview's rasterizer), saves them side by side in one sheet and prints the mean pixel
// difference.
//
// API:
//   buildMesh(recipe, { textured = true, texelsPerUnit = 4, maxAtlas = 1024 })
//       -> { groups, faces, atlas: { width, height, rgba }, texelsPerUnit, triangles }
//   toGLB(recipe, opts)   -> Buffer   the GLB of buildMesh
//   fromGLB(buffer)       -> { json, nodes, triangles, texture }  reads a GLB made by toGLB back: the Tri of
//                            voxel_render plus group, node, material (glTF material name) and neon (material
//                            "neon", drawn unlit)
//   compareRenders(recipe, { size, textured, views }) -> { diff, views: { name: diff }, png }
//   atlasMap(recipe, mesh?) -> the atlas map of buildMesh(recipe, { textured: false })
//
// Orientation. Coordinates are in studs, +Y up. In our axes a figure faces -Z, the Roblox convention. The Roblox
// 3D importer, however, turns a glTF file 180 degrees about Y as it imports it (glTF's front, +Z, becomes Roblox's
// -Z). So the exporter turns everything 180 degrees about Y first (x -> -x, z -> -z for positions, normals and
// node translations; that is a proper rotation, so the triangle winding is unchanged). In the file the figure
// faces +Z, and after import it faces -Z again. fromGLB undoes the turn, so everything it returns is in our axes.
// In the layout below, "joint" and "rest pose" are in our axes; the file stores them turned.
//
// Layout of the GLB:
//   - Scene 0 = [node 0 "Root" at the origin]. Nodes 1… are the recipe's groups in recipe order. Each one is a
//     child of its parent on the joint chain (groupParent: the recipe's parent or the default joint table, Root
//     when there is none), and its translation is its joint (pivot, in studs) minus the parent's joint, so the
//     node's origin sits on the joint.
//   - The mesh of a group holds all its blocks in the node's frame (rest pose minus joint): mirror copies included,
//     flat overlays as plates 0.05 stud thick, and wedges / corners / cylinders in their Roblox shapes, exactly as
//     voxel_render draws them. Nodes and meshes are named after their groups.
//   - Normals are per face (4 vertices per quad, flat shading). The base material uses the atlas as its
//     baseColorTexture, with a NEAREST / CLAMP_TO_EDGE sampler; the PNG is stored inside the BIN chunk.
//   - Blocks whose m is neon, metal or ice go into a child node + mesh called "<Group>_<material>" (Head_neon,
//     Body_metal …) under the group node, with an identity transform and their own glTF material named exactly
//     neon / metal / ice (neon: emissive = the atlas; metal: metallic 1, roughness 0.35; ice: alpha 0.75, BLEND),
//     sharing the same atlas. Plain blocks stay in the "<Group>" mesh with the base material (named after the
//     recipe). A group made only of such blocks keeps its node but has no mesh of its own.
//   - Node order: Root, the groups, then the material nodes.
//   - A face is left out when it is completely covered by the opposite face of a single touching block in the same
//     mesh. Faces between groups are kept (groups move), and so are faces between a group's plain and material
//     meshes.
//
// Atlas. Every exported face becomes a rectangle of texels (one texel = grid / texelsPerUnit studs, laid out in the
// face plane starting from the face's first edge). Its colour is blockColor x texel() from textures.mjs, sampled
// at the texel centre (texel() only when textured is on and the block has tex). Lighting is not baked in. Each
// rectangle gets 1 texel of padding copied from its edge. Rectangles are shelf-packed (tallest first) into the
// smallest power-of-two rectangle (width >= height) up to maxAtlas; if they don't fit, texelsPerUnit is halved
// and the result reports the value actually used.
//
// Atlas map (paths.atlas/<id>.json, written with --flat) = { id, hash, width, height, rects: [[group, index, x, y, w, h], ...] }
// There is one rectangle per exported face, in face order, padding included (x, y = the padded corner; w, h = face
// size + 2). group and index identify the block the way the jitter counts it (index from 1 in the group's expanded
// list). Filling every rectangle with its block's blockColor on a transparent image reproduces the flat atlas
// exactly, so a runtime can repaint the atlas (say, to recolour a helper) without the original file.
// `hash` is meshHash(recipe) from bb2recipe.mjs (the recipe's geometry and colours; the recipe carries it too), so
// such a runtime can tell when a map was made from a different version of the recipe and refuse to paint with it.
//
// Uploaded meshes (paths.assets). An entry is either "id": "rbxassetid://…" (hash unknown) or
// "id": { "asset": "rbxassetid://…", "hash": meshHash at upload, "glb": sha256 of the uploaded .flat.glb (16 hex) }.
// --assets reports an entry as stale when its hash doesn't match the current recipe (re-export and re-upload),
// when the .flat.glb built now has different bytes (a different exporter version, so its UVs may not match the
// map), or when it has no hash at all. The hash covers blocks and colours, not file bytes, so regenerating the
// maps and GLBs of an unchanged recipe keeps every upload valid.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { posedBoxes, groupParent, groupPivot, gridOf } from "./pose.mjs";
import { texel } from "./textures.mjs";
import { encodePNG } from "./png.mjs";
import { shapeOf, hexToRGB, decodePNG, renderRGBA, renderTriangles, sheet, DEFAULT_BACKGROUND } from "./voxel_render.mjs";
import { viewFor, loadHelpers } from "./art_preview.mjs";
import { meshHash } from "./bb2recipe.mjs";
import { configOf, shown, command } from "./config.mjs";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";

const EPS = 1e-9;
// 180 degrees about Y: our axes <-> the file's (its own inverse)
export const turnY = (v) => [-v[0], v[1], -v[2]];
// Roblox materials that get their own mesh and glTF material (a rig loading the GLB can set each part's
// Material from the "_<material>" suffix of its name)
export const MESH_MATERIALS = Object.freeze(["neon", "metal", "ice"]);
const meshMaterial = (box) => (MESH_MATERIALS.includes(box.material) ? box.material : null);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

// ---- faces -----------------------------------------------------------------------------------
// every face of every block at rest: { box, group, local (shape frame), localN, world, n }
function blockFaces(boxes) {
  const faces = [];
  boxes.forEach((box, bi) => {
    const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = box.cf;
    const toWorld = (p) => [x + r00 * p[0] + r01 * p[1] + r02 * p[2], y + r10 * p[0] + r11 * p[1] + r12 * p[2], z + r20 * p[0] + r21 * p[1] + r22 * p[2]];
    const rot = (n) => [r00 * n[0] + r01 * n[1] + r02 * n[2], r10 * n[0] + r11 * n[1] + r12 * n[2], r20 * n[0] + r21 * n[1] + r22 * n[2]];
    const shape = shapeOf(box);
    for (const f of shape.faces) {
      let local = f.idx.map((i) => shape.v[i]);
      // counter-clockwise seen from outside (glTF front faces): the polygon's own normal along the outward one
      let area = [0, 0, 0];
      for (let k = 0; k < local.length; k++) area = add(area, cross(local[k], local[(k + 1) % local.length]));
      if (dot(area, f.n) < 0) local = [...local].reverse();
      faces.push({ box: bi, group: box.group, mat: meshMaterial(box), local, localN: f.n, world: local.map(toWorld), n: rot(f.n) });
    }
  });
  return faces;
}

// an axis-aligned rectangle face: { axis, side, plane, lo, hi } (lo/hi over the other two axes), else null
function rectOf(face) {
  const axis = [0, 1, 2].find((k) => Math.abs(face.n[k]) > 1 - 1e-9);
  if (axis === undefined || face.world.length !== 4) return null;
  const others = [0, 1, 2].filter((k) => k !== axis);
  const lo = others.map((k) => Math.min(...face.world.map((p) => p[k])));
  const hi = others.map((k) => Math.max(...face.world.map((p) => p[k])));
  const corners = face.world.every((p) => others.every((k, j) => Math.abs(p[k] - lo[j]) < EPS || Math.abs(p[k] - hi[j]) < EPS));
  if (!corners || face.world.some((p) => Math.abs(p[axis] - face.world[0][axis]) > EPS)) return null;
  return { axis, side: Math.sign(face.n[axis]), plane: face.world[0][axis], lo, hi };
}

// faces covered whole by the opposite face of one touching block of the same mesh (group + material)
function hiddenSet(faces) {
  const rects = faces.map(rectOf);
  const buckets = new Map(); // group|axis -> face indices
  rects.forEach((r, i) => {
    if (!r) return;
    const key = `${faces[i].group}|${faces[i].mat ?? ""}|${r.axis}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(i);
  });
  const hidden = new Set();
  for (const list of buckets.values()) {
    for (const i of list) {
      const a = rects[i];
      for (const j of list) {
        const b = rects[j];
        if (faces[j].box === faces[i].box || b.side !== -a.side || Math.abs(b.plane - a.plane) > EPS) continue;
        if (b.lo[0] <= a.lo[0] + EPS && b.lo[1] <= a.lo[1] + EPS && b.hi[0] >= a.hi[0] - EPS && b.hi[1] >= a.hi[1] - EPS) {
          hidden.add(i);
          break;
        }
      }
    }
  }
  return hidden;
}

// the texel frame of a face in its block's own frame: origin L0, axes u (first edge) and v = n x u
function faceFrame(face, ts) {
  const L = face.local;
  const u = normalize(sub(L[1], L[0]));
  const v = normalize(cross(face.localN, u));
  const s = L.map((p) => dot(sub(p, L[0]), u)), t = L.map((p) => dot(sub(p, L[0]), v));
  const sMin = Math.min(...s), tMin = Math.min(...t);
  const extU = Math.max(...s) - sMin, extV = Math.max(...t) - tMin;
  return {
    u, v, s, t, sMin, tMin, extU, extV,
    w: Math.max(1, Math.ceil(extU / ts - 1e-6)), h: Math.max(1, Math.ceil(extV / ts - 1e-6)),
  };
}

// shelf packing of [{ w, h }] (padding included) into W x H -> [{ x, y }] or null
function shelfPack(items, W, H) {
  const order = items.map((_, i) => i).sort((a, b) => items[b].h - items[a].h || items[b].w - items[a].w || a - b);
  const out = new Array(items.length);
  let x = 0, y = 0, shelf = 0;
  for (const i of order) {
    const { w, h } = items[i];
    if (w > W) return null;
    if (x + w > W) { y += shelf; x = 0; shelf = 0; }
    if (y + h > H) return null;
    out[i] = { x, y };
    x += w;
    shelf = Math.max(shelf, h);
  }
  return out;
}

function packAtlas(items, maxAtlas) {
  const area = items.reduce((n, r) => n + r.w * r.h, 0);
  for (let s = 1; s <= maxAtlas; s *= 2) {
    for (const [W, H] of s > 1 ? [[s, s / 2], [s, s]] : [[1, 1]]) {
      if (W * H < area) continue;
      const at = shelfPack(items, W, H);
      if (at) return { width: W, height: H, at };
    }
  }
  return null;
}

const isPow2 = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

export function buildMesh(recipe, { textured = true, texelsPerUnit = 4, maxAtlas = 1024 } = {}) {
  if (!isPow2(maxAtlas)) throw new Error(`bb2glb: maxAtlas ${maxAtlas} is not a power of two`);
  const grid = gridOf(recipe);
  const boxes = posedBoxes(recipe, null, 0);
  const names = Object.keys(recipe.groups ?? {});
  const pivot = new Map(names.map((n) => [n, groupPivot(recipe.groups[n], grid)]));
  // the block of every box: its group and its index from 1 in the group (posedBoxes keeps the expanded order)
  const seen = new Map();
  const blockOf = boxes.map((b) => { const i = (seen.get(b.group) ?? 0) + 1; seen.set(b.group, i); return [b.group, i]; });
  const all = blockFaces(boxes);
  const hidden = hiddenSet(all);
  const faces = all.filter((_, i) => !hidden.has(i));

  // texel rectangles; halve the texel density until they fit
  let tpu = texelsPerUnit, frames, packed;
  for (;;) {
    const ts = grid / tpu;
    frames = faces.map((f) => faceFrame(f, ts));
    packed = packAtlas(frames.map((fr) => ({ w: fr.w + 2, h: fr.h + 2 })), maxAtlas);
    if (packed) break;
    if (tpu <= 1) throw new Error(`bb2glb: the atlas does not fit ${maxAtlas}x${maxAtlas} even at 1 texel per grid unit (${faces.length} faces)`);
    tpu /= 2;
  }
  const ts = grid / tpu;
  const { width: AW, height: AH } = packed;
  const rgba = new Uint8Array(AW * AH * 4);
  const put = (x, y, c) => { const o = (y * AW + x) * 4; rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255; };
  const get = (x, y) => { const o = (y * AW + x) * 4; return [rgba[o], rgba[o + 1], rgba[o + 2]]; };

  faces.forEach((f, fi) => {
    const fr = frames[fi];
    const box = boxes[f.box];
    const rect = { x: packed.at[fi].x + 1, y: packed.at[fi].y + 1, w: fr.w, h: fr.h };
    f.rect = rect;
    f.block = blockOf[f.box];
    const rgb = hexToRGB(box.color);
    const tex = textured && box.tex;
    const half = box.size.map((v) => v / 2);
    const an = f.localN.map(Math.abs);
    const axis = an[0] >= an[1] && an[0] >= an[2] ? 0 : an[1] >= an[2] ? 1 : 2;
    for (let j = 0; j < fr.h; j++) for (let i = 0; i < fr.w; i++) {
      let c = rgb;
      if (tex) {
        const su = Math.min((i + 0.5) * ts, fr.extU), sv = Math.min((j + 0.5) * ts, fr.extV);
        const p = add(f.local[0], add(scale(fr.u, fr.sMin + su), scale(fr.v, fr.tMin + sv)));
        const m = texel(box.tex, p, half, axis, box.seed ?? 0, box.grid ?? grid);
        c = rgb.map((ch) => Math.max(0, Math.min(255, Math.round(ch * m))));
      }
      put(rect.x + i, rect.y + j, c);
    }
    // padding: the edge texels copied one texel out (corners included)
    for (let i = -1; i <= fr.w; i++) {
      const sx = Math.min(fr.w - 1, Math.max(0, i));
      put(rect.x + i, rect.y - 1, get(rect.x + sx, rect.y));
      put(rect.x + i, rect.y + fr.h, get(rect.x + sx, rect.y + fr.h - 1));
    }
    for (let j = 0; j < fr.h; j++) {
      put(rect.x - 1, rect.y + j, get(rect.x, rect.y + j));
      put(rect.x + fr.w, rect.y + j, get(rect.x + fr.w - 1, rect.y + j));
    }
    // uv of every vertex (v down: row 0 of the image is v = 0)
    f.uv = f.local.map((_, k) => [(rect.x + (fr.s[k] - fr.sMin) / ts) / AW, (rect.y + (fr.t[k] - fr.tMin) / ts) / AH]);
  });

  let triangles = 0;
  const groups = names.map((name) => {
    const parent = groupParent(recipe, name);
    const p = pivot.get(name), pp = parent ? pivot.get(parent) : [0, 0, 0];
    const own = faces.filter((f) => f.group === name);
    triangles += own.reduce((n, f) => n + f.world.length - 2, 0);
    // meshes of the group: the plain one, then neon, metal, ice (only those with faces)
    const meshes = [null, ...MESH_MATERIALS].map((mat) => ({
      name: mat ? `${name}_${mat}` : name, material: mat, faces: own.filter((f) => f.mat === mat),
    })).filter((m) => m.faces.length);
    return { name, parent, pivot: p, translation: sub(p, pp), faces: own, meshes };
  });
  return { groups, faces, atlas: { width: AW, height: AH, rgba }, texelsPerUnit: tpu, triangles };
}

// ---- atlas map -------------------------------------------------------------------------------
export function atlasMap(recipe, mesh = buildMesh(recipe, { textured: false })) {
  return {
    _comment: `Made by voxel-helper-kit (bb2glb.mjs ${recipe.id ?? "helper"} --flat). Don't edit by hand.`,
    id: recipe.id ?? "helper",
    hash: meshHash(recipe),
    width: mesh.atlas.width,
    height: mesh.atlas.height,
    rects: mesh.faces.map((f) => [f.block[0], f.block[1], f.rect.x - 1, f.rect.y - 1, f.rect.w + 2, f.rect.h + 2]),
  };
}

// one rectangle per line: readable diffs
export function atlasMapText(map) {
  const head = Object.entries(map).filter(([k]) => k !== "rects").map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
  const rects = map.rects.map((r) => `    ${JSON.stringify(r)}`).join(",\n");
  return `{\n${head.join("\n")}\n  "rects": [\n${rects}\n  ]\n}\n`;
}

// ---- GLB writer ------------------------------------------------------------------------------
const FLOAT = 5126, USHORT = 5123, UINT = 5125;
const ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963, NEAREST = 9728, CLAMP = 33071;

const MATERIAL_JSON = {
  neon: {
    name: "neon", pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 },
    emissiveFactor: [1, 1, 1], emissiveTexture: { index: 0 },
  },
  metal: { name: "metal", pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 1, roughnessFactor: 0.35 } },
  ice: {
    name: "ice", alphaMode: "BLEND",
    pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [1, 1, 1, 0.75], metallicFactor: 0, roughnessFactor: 1 },
  },
};

export function toGLB(recipe, opts = {}) {
  const mesh = buildMesh(recipe, opts);
  const chunks = [];
  let length = 0;
  const bufferViews = [], accessors = [];
  const view = (bytes, target) => {
    const pad = (4 - (length % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
    const v = { buffer: 0, byteOffset: length, byteLength: bytes.length };
    if (target) v.target = target;
    chunks.push(bytes);
    length += bytes.length;
    bufferViews.push(v);
    return bufferViews.length - 1;
  };
  const accessor = (array, type, componentType, target, minmax) => {
    const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    const per = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const a = { bufferView: view(bytes, target), componentType, count: array.length / per, type };
    if (minmax) {
      a.min = [0, 1, 2].map((k) => { let m = Infinity; for (let i = k; i < array.length; i += 3) m = Math.min(m, array[i]); return m; });
      a.max = [0, 1, 2].map((k) => { let m = -Infinity; for (let i = k; i < array.length; i += 3) m = Math.max(m, array[i]); return m; });
    }
    accessors.push(a);
    return accessors.length - 1;
  };

  const nodes = [{ name: "Root", children: [] }];
  const index = new Map(mesh.groups.map((g, i) => [g.name, i + 1]));
  const meshes = [];
  const usedMats = MESH_MATERIALS.filter((m) => mesh.groups.some((g) => g.meshes.some((x) => x.material === m)));
  const materialIndex = (m) => (m ? 1 + usedMats.indexOf(m) : 0);
  const extra = []; // material nodes, after the groups
  const writeMesh = (g, part) => {
    {
      const pos = [], nrm = [], uv = [], idx = [];
      for (const f of part.faces) {
        const base = pos.length / 3;
        f.world.forEach((p, k) => {
          pos.push(...turnY(sub(p, g.pivot)));
          nrm.push(...turnY(normalize(f.n)));
          uv.push(...f.uv[k]);
        });
        for (let k = 1; k + 1 < f.world.length; k++) idx.push(base, base + k, base + k + 1);
      }
      const big = pos.length / 3 > 65535;
      const prim = {
        attributes: {
          POSITION: accessor(new Float32Array(pos), "VEC3", FLOAT, ARRAY_BUFFER, true),
          NORMAL: accessor(new Float32Array(nrm), "VEC3", FLOAT, ARRAY_BUFFER),
          TEXCOORD_0: accessor(new Float32Array(uv), "VEC2", FLOAT, ARRAY_BUFFER),
        },
        indices: accessor(big ? new Uint32Array(idx) : new Uint16Array(idx), "SCALAR", big ? UINT : USHORT, ELEMENT_ARRAY_BUFFER),
        material: materialIndex(part.material),
        mode: 4,
      };
      meshes.push({ name: part.name, primitives: [prim] });
      return meshes.length - 1;
    }
  };
  for (const g of mesh.groups) {
    const node = { name: g.name, translation: turnY(g.translation) };
    for (const part of g.meshes) {
      if (!part.material) node.mesh = writeMesh(g, part);
      else extra.push({ group: g.name, node: { name: part.name, mesh: writeMesh(g, part) } });
    }
    nodes.push(node);
  }
  for (const g of mesh.groups) {
    const parent = nodes[g.parent ? index.get(g.parent) : 0];
    (parent.children ??= []).push(index.get(g.name));
  }
  for (const { group, node } of extra) {
    nodes.push(node);
    (nodes[index.get(group)].children ??= []).push(nodes.length - 1);
  }
  const png = encodePNG(mesh.atlas.width, mesh.atlas.height, mesh.atlas.rgba);
  const imageView = view(png);
  const pad = (4 - (length % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }

  const id = recipe.id ?? "helper";
  const json = {
    asset: { version: "2.0", generator: "voxel-helper-kit bb2glb.mjs" },
    scene: 0,
    scenes: [{ name: id, nodes: [0] }],
    nodes,
    meshes,
    materials: [
      { name: id, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } },
      ...usedMats.map((m) => MATERIAL_JSON[m]),
    ],
    textures: [{ sampler: 0, source: 0 }],
    samplers: [{ magFilter: NEAREST, minFilter: NEAREST, wrapS: CLAMP, wrapT: CLAMP }],
    images: [{ name: `${id}_atlas`, bufferView: imageView, mimeType: "image/png" }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: length }],
  };
  let jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  if (jsonPad) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const bin = Buffer.concat(chunks, length);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBytes.length + 8 + bin.length, 8);
  const chunkHead = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([header, chunkHead(jsonBytes.length, 0x4e4f534a), jsonBytes, chunkHead(bin.length, 0x004e4942), bin]);
}

// ---- GLB reader (for the check without Roblox) -----------------------------------------------
export function fromGLB(buf) {
  if (buf.toString("latin1", 0, 4) !== "glTF" || buf.readUInt32LE(4) !== 2) throw new Error("fromGLB: not a glTF 2.0 binary");
  const jsonLen = buf.readUInt32LE(12);
  if (buf.readUInt32LE(16) !== 0x4e4f534a) throw new Error("fromGLB: the first chunk is not JSON");
  const json = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));
  const binAt = 20 + jsonLen;
  if (buf.readUInt32LE(binAt + 4) !== 0x004e4942) throw new Error("fromGLB: the second chunk is not BIN");
  const bin = buf.subarray(binAt + 8, binAt + 8 + buf.readUInt32LE(binAt));
  const read = (ai) => {
    const a = json.accessors[ai], v = json.bufferViews[a.bufferView];
    const per = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
    const at = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const Kind = { [FLOAT]: Float32Array, [USHORT]: Uint16Array, [UINT]: Uint32Array }[a.componentType];
    if (!Kind || v.byteStride) throw new Error(`fromGLB: accessor ${ai} is not tightly packed float/uint`);
    // copy: the offset inside the Node buffer pool need not be aligned for a typed view
    const bytes = Buffer.from(bin.buffer.slice(at, at + a.count * per * Kind.BYTES_PER_ELEMENT));
    return new Kind(bytes.buffer, bytes.byteOffset, a.count * per);
  };
  const img = json.images[json.textures[json.materials[0].pbrMetallicRoughness.baseColorTexture.index].source];
  const iv = json.bufferViews[img.bufferView];
  const texture = decodePNG(Buffer.from(bin.subarray(iv.byteOffset, iv.byteOffset + iv.byteLength)));

  const parent = new Map();
  json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  const worldOf = (i) => {
    const n = json.nodes[i];
    if (n.rotation || n.scale || n.matrix) throw new Error(`fromGLB: node ${n.name} has rotation/scale/matrix (only translations are read)`);
    const t = n.translation ?? [0, 0, 0];
    return parent.has(i) ? add(worldOf(parent.get(i)), t) : t;
  };
  // nodes, translations and world points in our axes (the file is turned 180 degrees about Y)
  const nodes = json.nodes.map((n, i) => ({ name: n.name, parent: parent.has(i) ? json.nodes[parent.get(i)].name : null, translation: turnY(n.translation ?? [0, 0, 0]), world: turnY(worldOf(i)), fileWorld: worldOf(i), mesh: n.mesh }));
  const triangles = [];
  let faceBase = 0;
  json.nodes.forEach((n, ni) => {
    if (n.mesh === undefined) return;
    const off = nodes[ni].fileWorld;
    // a material node (<Group>_<material>) belongs to its parent group
    const group = MESH_MATERIALS.some((m) => n.name.endsWith(`_${m}`)) && nodes[ni].parent ? nodes[ni].parent : n.name;
    for (const prim of json.meshes[n.mesh].primitives) {
      const material = json.materials[prim.material ?? 0]?.name ?? null;
      const pos = read(prim.attributes.POSITION), nrm = read(prim.attributes.NORMAL), uv = read(prim.attributes.TEXCOORD_0), idx = read(prim.indices);
      // faces: triangles that share a vertex (each face has its own vertices)
      const count = pos.length / 3;
      const up = Array.from({ length: count }, (_, i) => i);
      const find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
      for (let k = 0; k < idx.length; k += 3) { up[find(idx[k + 1])] = find(idx[k]); up[find(idx[k + 2])] = find(idx[k]); }
      const faceOf = new Map();
      for (let k = 0; k < idx.length; k += 3) {
        const vs = [idx[k], idx[k + 1], idx[k + 2]];
        const root = find(vs[0]);
        if (!faceOf.has(root)) faceOf.set(root, faceBase + faceOf.size);
        triangles.push({
          p: vs.map((v) => turnY([pos[v * 3] + off[0], pos[v * 3 + 1] + off[1], pos[v * 3 + 2] + off[2]])),
          n: turnY([nrm[vs[0] * 3], nrm[vs[0] * 3 + 1], nrm[vs[0] * 3 + 2]]),
          uv: vs.map((v) => [uv[v * 2], uv[v * 2 + 1]]),
          face: faceOf.get(root),
          group,
          node: n.name,
          material,
          neon: material === "neon",
          texture,
        });
      }
      faceBase += faceOf.size;
    }
  });
  return { json, nodes, triangles, texture };
}

// ---- the check: GLB against the boxes, the same rasterizer ----------------------------------
export function compareRenders(recipe, { size = 200, textured = true, views = ["front", "side", "34"] } = {}) {
  let boxes = posedBoxes(recipe, null, 0);
  if (!textured) boxes = boxes.map(({ tex, ...b }) => b);
  const glb = fromGLB(toGLB(recipe, { textured }));
  const opts = { width: size, height: size, background: DEFAULT_BACKGROUND };
  const out = { views: {}, diff: 0, cells: [] };
  for (const name of views) {
    const view = viewFor(boxes, name);
    const a = renderRGBA(boxes, view, opts), b = renderTriangles(glb.triangles, view, opts);
    let sum = 0;
    const d = new Uint8Array(a.rgba.length);
    for (let i = 0; i < a.rgba.length; i += 4) {
      let px = 0;
      for (let k = 0; k < 3; k++) px += Math.abs(a.rgba[i + k] - b.rgba[i + k]);
      sum += px;
      const shade = 255 - Math.min(255, px * 4);
      d[i] = d[i + 1] = d[i + 2] = shade; d[i + 3] = 255;
    }
    const diff = sum / ((a.rgba.length / 4) * 3 * 255);
    out.views[name] = diff;
    out.diff = Math.max(out.diff, diff);
    out.cells.push([
      { png: encodePNG(size, size, a.rgba), label: "boxes" },
      { png: encodePNG(size, size, b.rgba), label: "glb" },
      { png: encodePNG(size, size, d), label: `diff x4 ${(diff * 100).toFixed(2)}%` },
    ]);
  }
  out.png = sheet(out.cells, { width: size, height: size }, {
    title: `${recipe.id ?? "helper"} ${textured ? "textured" : "flat"}: posedBoxes vs GLB`, rows: views,
  });
  delete out.cells;
  return out;
}

// ---- CLI -------------------------------------------------------------------------------------
const USAGE = "<id…> [--flat] [--check] [--out <dir>] [--compare <sheet.png>]  |  --file <path.bbt|.bbmodel> --archetype <a> [--grid 0.125]  |  --all --flat [--check]  |  --assets  |  --record <id> [--asset rbxassetid://…]";

export function parseArgs(argv, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const o = { ids: [], flat: false, check: false, out: cfg.paths.export, compare: null, file: null, archetype: null, grid: null, all: false, assets: false, record: false, asset: null };
  const value = (i, flag) => {
    if (i >= argv.length || argv[i].startsWith("--")) throw new Error(`${flag} needs a value`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--flat") o.flat = true;
    else if (a === "--check") o.check = true;
    else if (a === "--all") o.all = true;
    else if (a === "--assets") o.assets = true;
    else if (a === "--record") o.record = true;
    else if (a === "--asset") o.asset = value(++i, a);
    else if (a === "--out") o.out = value(++i, a);
    else if (a === "--compare") o.compare = value(++i, a);
    else if (a === "--file") o.file = value(++i, a);
    else if (a === "--archetype") o.archetype = value(++i, a);
    else if (a === "--grid") {
      o.grid = Number(value(++i, a));
      if (!cfg.grids.includes(o.grid)) throw new Error(`bad --grid ${argv[i]} (grids: ${cfg.grids.join(", ")})`);
    } else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else o.ids.push(a);
  }
  if (o.asset !== null) {
    if (!o.record) throw new Error("--asset goes with --record");
    if (o.ids.length !== 1) throw new Error("--record --asset sets the asset of one id");
    if (!/^(rbxassetid:\/\/)?\d+$/.test(o.asset)) throw new Error(`--asset ${o.asset}: expected rbxassetid://<number> or just the number`);
    if (!o.asset.startsWith("rbxassetid://")) o.asset = `rbxassetid://${o.asset}`;
  }
  if (o.assets || o.record) {
    if (o.assets && o.record) throw new Error("--assets checks, --record writes: one at a time");
    if (o.assets && o.ids.length) throw new Error("--assets checks every entry of assets.json: give no ids");
    if (o.record && !o.ids.length) throw new Error("--record needs the ids you just uploaded");
    if (o.file || o.all || o.flat || o.compare) throw new Error("--assets / --record take no --file, --all, --flat or --compare");
    return o;
  }
  if (o.all) {
    if (o.ids.length || o.file) throw new Error("--all takes every model that has an atlas map: give no ids or --file");
    if (!o.flat) throw new Error("--all goes with --flat (the maps belong to the flat meshes)");
    return o;
  }
  if (o.file) {
    if (!/\.(bbt|bbmodel)$/.test(o.file)) throw new Error(`--file ${o.file}: expected a .bbt or .bbmodel`);
    if (o.ids.length) throw new Error("--file exports one model: give no ids with it");
    if (!cfg.archetypes[o.archetype]) throw new Error(`--file needs --archetype (${Object.keys(cfg.archetypes).join(", ")})`);
    o.ids.push(o.file.replace(/\\/g, "/").split("/").pop().replace(/\.(bbt|bbmodel)$/, ""));
  } else if (o.archetype || o.grid !== null) throw new Error("--archetype and --grid go with --file (art.json has them for everything else)");
  if (!o.ids.length) throw new Error(`usage: ${command("bb2glb", USAGE)}`);
  return o;
}

const glbHash = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

// assets.json: { "<id>": { "asset": "rbxassetid://…", "hash": …, "glb": … } }; a bare string is just the asset id.
function readAssets(cfg, create = false) {
  const path = cfg.paths.assets;
  if (!existsSync(path)) {
    if (create) return {};
    throw new Error(`${shown(path)} is missing (it appears after the first ${command("bb2glb", "--record <id> --asset rbxassetid://…")})`);
  }
  return JSON.parse(readFileSync(path, "utf8").replace(/\r\n/g, "\n"));
}
const assetOf = (entry) => (typeof entry === "string" ? { asset: entry } : entry);

// Without `record`: every upload that no longer matches its model, as [{ id, reason }].
// With `record` (a list of ids): stamps those entries with the current hashes and returns the ids. `asset` sets the
// asset id of a single id first (that is how a new entry is born).
export function uploads(cfgOrPath, record = null, asset = null) {
  const cfg = configOf(cfgOrPath);
  const assets = readAssets(cfg, Boolean(asset));
  if (asset) assets[record[0]] = { ...assetOf(assets[record[0]] ?? {}), asset };
  const ids = record ?? Object.keys(assets).filter((k) => !k.startsWith("_"));
  for (const id of ids) if (!(id in assets)) throw new Error(`${id}: no entry in ${shown(cfg.paths.assets)} (pass --asset rbxassetid://… with --record)`);
  const helpers = loadHelpers(ids, cfg);
  const stale = [];
  for (const id of ids) {
    const recipe = helpers.get(id).recipe;
    const now = { hash: meshHash(recipe), glb: glbHash(toGLB(recipe, { textured: false })) };
    const entry = assetOf(assets[id]);
    if (record) {
      assets[id] = { asset: entry.asset, ...now };
      continue;
    }
    if (!entry.hash) stale.push({ id, reason: `no hash recorded (after checking the upload: ${command("bb2glb", `--record ${id}`)})` });
    else if (entry.hash !== now.hash) stale.push({ id, reason: `the model changed since the upload (${entry.hash} -> ${now.hash}): export with --flat, upload again, then --record` });
    else if (entry.glb && entry.glb !== now.glb) stale.push({ id, reason: `the .flat.glb made now differs from the uploaded one (${entry.glb} -> ${now.glb}), so its UVs may not match the map: upload again` });
  }
  if (record) {
    mkdirSync(resolve(cfg.paths.assets, ".."), { recursive: true });
    writeFileSync(cfg.paths.assets, JSON.stringify(assets, null, 2) + "\n");
    return ids;
  }
  return stale;
}

export async function main(argv, { cfg = configOf(), log = console.log } = {}) {
  const opts = parseArgs(argv, cfg);
  if (opts.assets || opts.record) {
    if (opts.record) {
      const ids = uploads(cfg, opts.ids, opts.asset);
      log(`${shown(cfg.paths.assets)}: recorded ${ids.join(", ")}`);
      return [cfg.paths.assets];
    }
    const stale = uploads(cfg);
    for (const s of stale) log(`stale upload: ${s.id}: ${s.reason}`);
    if (stale.length) throw new Error(`bb2glb --assets: ${stale.length} stale upload(s): ${stale.map((s) => s.id).join(", ")}`);
    log(`bb2glb --assets: every upload in ${shown(cfg.paths.assets)} matches its model`);
    return [];
  }
  if (opts.all) {
    const dir = cfg.paths.atlas;
    opts.ids = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort() : [];
    if (!opts.ids.length) throw new Error(`--all: no atlas maps in ${shown(dir)}`);
  }
  const helpers = loadHelpers(opts.ids, cfg, opts.file && { id: opts.ids[0], path: opts.file, archetype: opts.archetype, grid: opts.grid ?? undefined });
  const written = [], stale = [];
  // --check compares with the disk instead of writing
  const put = (file, bytes) => {
    if (opts.check) {
      const disk = existsSync(file) ? readFileSync(file) : null;
      if (!disk || !disk.equals(Buffer.from(bytes))) stale.push(shown(file));
      return;
    }
    mkdirSync(resolve(file, ".."), { recursive: true });
    writeFileSync(file, bytes);
    written.push(file);
  };
  for (const [id, h] of helpers) {
    for (const w of h.warnings) log(`warning: ${id}: ${w}`);
    for (const textured of opts.flat ? [true, false] : [true]) {
      const mesh = buildMesh(h.recipe, { textured });
      const file = `${opts.out}/${id}${textured ? "" : ".flat"}.glb`;
      const glb = toGLB(h.recipe, { textured });
      put(file, glb);
      const note = mesh.texelsPerUnit < 4 ? ` (texelsPerUnit halved to ${mesh.texelsPerUnit})` : "";
      log(`${shown(file)}: ${mesh.triangles} triangles, ${mesh.groups.reduce((k, g) => k + g.meshes.length, 0)} meshes, atlas ${mesh.atlas.width}x${mesh.atlas.height}${note}, ${glb.length} bytes`);
      // the atlas map belongs to the flat mesh of a project model (a --file model is not part of the project)
      if (!textured && !opts.file) {
        const map = atlasMap(h.recipe, mesh);
        const mapFile = `${cfg.paths.atlas}/${id}.json`;
        put(mapFile, atlasMapText(map));
        log(`${shown(mapFile)}: ${map.rects.length} rectangles`);
      }
    }
  }
  if (opts.compare) {
    const first = helpers.get(opts.ids[0]);
    const c = compareRenders(first.recipe, { textured: true });
    mkdirSync(resolve(opts.compare, ".."), { recursive: true });
    writeFileSync(opts.compare, c.png);
    log(`compare ${opts.ids[0]}: mean pixel difference ${["front", "side", "34"].map((v) => `${v} ${(c.views[v] * 100).toFixed(2)}%`).join(", ")} -> ${opts.compare}`);
  }
  if (opts.check) {
    if (stale.length) throw new Error(`bb2glb --check: out of date: ${stale.join(", ")} (run ${command("bb2glb", `${opts.all ? "--all" : opts.ids.join(" ")}${opts.flat ? " --flat" : ""}`)})`);
    log("bb2glb --check: up to date");
  }
  return written;
}

if (process.argv[1]?.endsWith("bb2glb.mjs")) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
