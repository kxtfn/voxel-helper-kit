// Shared rest scene: joint hierarchy, visible faces and texture atlas.
import { posedBoxes, groupParent, groupPivot, gridOf } from "./pose.mjs";
import { texel } from "./textures.mjs";
import { surfaceAtlas } from "./surfaces.mjs";
import { shapeOf, hexToRGB } from "./voxel_render.mjs";
const EPS = 1e-9;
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

// Same-facing rectangles on one plane can flicker. Restrict comparisons to one joint.
export function coplanarPairs(mesh) {
  const planes = new Map(), pairs = [];
  for (const face of mesh.faces) {
    const rect = rectOf(face);
    if (!rect) continue;
    const {axis, side, plane, lo, hi} = rect;
    const key = [face.group,axis,side,Math.round(plane/EPS)].join("|");
    if (!planes.has(key)) planes.set(key,[]);
    const rows = planes.get(key);
    for (const other of rows) {
      if (other.box !== face.box && lo.every((v,k) => Math.min(hi[k],other.hi[k])-Math.max(v,other.lo[k])>EPS))
        pairs.push({group:face.group,axis,boxes:[other.box,face.box]});
    }
    rows.push({lo,hi,box:face.box});
  }
  return pairs;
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
  const boxes = recipe.restBoxes ?? posedBoxes(recipe, null, 0);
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
  const surfaces = textured && boxes.some(b => b.finish) ? surfaceAtlas(boxes, AW, AH, recipe) : null;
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
    surfaces?.paint(f, box, fr, rgba);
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
  return { groups, faces, atlas: { width: AW, height: AH, rgba }, maps: surfaces?.maps, texelsPerUnit: tpu, triangles };
}
