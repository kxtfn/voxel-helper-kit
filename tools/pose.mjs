// A recipe posed by a clip, as a list of boxes in studs. This is what the preview draws and the GLB exporter
// starts from, and it is meant to match what a Roblox rig built from the same recipe looks like.
//   sampleClip(clip, t)                  -> Map<group, { rot: [x,y,z] degrees, pos: [x,y,z] studs }>
//   posedBoxes(recipe, clip?, t, scale)  -> Box[]  every block placed in the pose
//   recipeHeight(recipe), recipeHeightStuds(recipe), gridOf(recipe), clipScale(recipe, cfg)
//
// Box = { cf: [x,y,z, r00,r01,r02, r10,r11,r12, r20,r21,r22], size: [x,y,z], color: "#RRGGBB", shape?, material?,
//         slot, group, seed, grid, tex? }
// cf is in the order Roblox's CFrame:GetComponents() uses; everything is in studs, feet on y = 0, face towards -Z.
// One recipe unit is recipe.grid studs (0.25 when the recipe doesn't say). color is blockColor (tone or custom colour,
// then a little brightness jitter); seed and grid feed the face texture of a block that has tex (textures.mjs).
//
// Joints behave like a chain of Motor6Ds. A group moves by
//   World(group) = World(parent) * T(pivot) * T(pos * scale) * Rz * Ry * Rx * T(-pivot)
// where Root (the anchored base) is the identity. The parent is the recipe's `parent`, else the joint table below
// (Head, ArmL, ArmR, Extra -> Body; Hat -> Head; Prop -> ArmR; Legs, Body -> Root; anything else -> Body), and a
// parent the recipe doesn't have falls back to Body (or Root).
//
// Clips are sampled the way a simple Luau player would do it: loops wrap, a clip that doesn't loop holds its first
// key before it starts and its last key after it ends, and catmullrom keys make a smooth curve through the points.
import { blockColor } from "./colors.mjs";
import { texSeed } from "./textures.mjs";
import { configOf } from "./config.mjs";

export const STUD = 0.25; // the grid of a recipe that doesn't name one
export const gridOf = (recipe) => recipe?.grid ?? STUD;
const FLAT = 0.05; // thickness of a flat overlay, in studs
const EPS = 1e-9;

const DEFAULT_PARENT = {
  Legs: "Root", Body: "Root", Head: "Body", Hat: "Head", ArmL: "Body", ArmR: "Body", Prop: "ArmR", Extra: "Body",
};
const FLAT_FACES = { front: [2, -1], back: [2, 1], left: [0, -1], right: [0, 1], top: [1, 1], bottom: [1, -1] };
const MIRRORED_FACE = { left: "right", right: "left" };

// ---- clip sampling ----------------------------------------------------------------------------
const mod = (a, n) => a - Math.floor(a / n) * n; // like Luau's %: the result takes the sign of the divisor

function wrap(clip, t) {
  if (clip.Loop && clip.Length > 0) return mod(t, clip.Length);
  return Math.min(Math.max(t, 0), Math.max(clip.Length, 0));
}

const catmull = (p0, p1, p2, p3, u) =>
  0.5 * (2 * p1 + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (3 * p1 - p0 - 3 * p2 + p3) * u * u * u);

function ringOf(keys, clip) {
  const n = keys.length;
  if (clip.Loop && n > 1) {
    const first = keys[0], last = keys[n - 1];
    if (Math.abs(last.T - clip.Length - first.T) < EPS && Math.abs(last.X - first.X) < EPS
      && Math.abs(last.Y - first.Y) < EPS && Math.abs(last.Z - first.Z) < EPS) return keys.slice(0, n - 1);
  }
  return keys;
}

const xyz = (k) => [k.X, k.Y, k.Z];

function sampleKeys(source, clip, t) {
  const keys = ringOf(source, clip);
  const m = keys.length;
  const looping = clip.Loop && clip.Length > 0;
  // key number idx (1-based, as a Luau port would count; any integer on a loop, clamped otherwise) and its time
  const keyAt = (idx) => {
    if (looping) {
      const cycle = Math.floor((idx - 1) / m);
      const key = keys[mod(idx - 1, m)];
      return [key, key.T + cycle * clip.Length];
    }
    const key = keys[Math.min(Math.max(idx, 1), m) - 1];
    return [key, key.T];
  };
  let i = 0;
  for (let k = 1; k <= m; k++) {
    if (keys[k - 1].T <= t + EPS) i = k;
    else break;
  }
  if (i === 0) {
    const first = keys[0];
    if (first.Interp === "step") return looping && m > 1 ? xyz(keyAt(0)[0]) : [0, 0, 0];
    if (!looping) return xyz(first);
  }
  if (m === 1) return xyz(keys[0]);
  if (!looping && i === m) return xyz(keys[m - 1]);
  const [a, ta] = keyAt(i);
  if (a.Interp === "step") return xyz(a);
  const [b, tb] = keyAt(i + 1);
  const u = tb - ta > EPS ? (t - ta) / (tb - ta) : 0;
  if (a.Interp === "catmullrom") {
    const [p0] = keyAt(i - 1);
    const [p3] = keyAt(i + 2);
    return ["X", "Y", "Z"].map((c) => catmull(p0[c], a[c], b[c], p3[c], u));
  }
  return ["X", "Y", "Z"].map((c) => a[c] + (b[c] - a[c]) * u);
}

export function sampleClip(clip, t) {
  const time = wrap(clip, t);
  const pose = new Map();
  for (const [group, track] of Object.entries(clip.Tracks ?? {})) {
    const pos = track.Pos?.length ? sampleKeys(track.Pos, clip, time) : [0, 0, 0];
    const rot = track.Rot?.length ? sampleKeys(track.Rot, clip, time) : [0, 0, 0];
    pose.set(group, { rot, pos });
  }
  return pose;
}

// ---- 3x4 rigid transforms: [x,y,z, r00..r22] like CFrame:GetComponents() ---------------------
export const IDENTITY = Object.freeze([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
export const translation = (x, y, z) => [x, y, z, 1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mulCF(a, b) {
  const o = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      o[3 + r * 3 + c] = a[3 + r * 3] * b[3 + c] + a[4 + r * 3] * b[6 + c] + a[5 + r * 3] * b[9 + c];
    }
    o[r] = a[3 + r * 3] * b[0] + a[4 + r * 3] * b[1] + a[5 + r * 3] * b[2] + a[r];
  }
  return o;
}

// Rz * Ry * Rx (degrees): the turn about X is applied first, then Y, then Z
export function eulerZYX(xd, yd, zd) {
  const [x, y, z] = [xd, yd, zd].map((d) => (d * Math.PI) / 180);
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  return [0, 0, 0,
    cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx,
    sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx,
    -sy, cy * sx, cy * cx];
}

// ---- recipe -> parts -------------------------------------------------------------------------
function expandBlocks(blocks) {
  const out = [];
  for (const b of blocks ?? []) {
    out.push(b);
    if (b.mirror) {
      const copy = { ...b, at: [-(b.at[0] + b.size[0]), b.at[1], b.at[2]] };
      delete copy.mirror;
      if (b.flat) copy.flat = MIRRORED_FACE[b.flat] ?? b.flat;
      out.push(copy);
    }
  }
  return out;
}

// the part of one block at rest: { cf, size }
function blockPart(b, grid) {
  const lo = b.at.map((v) => v * grid);
  let size = b.size.map((v) => v * grid);
  let center = lo.map((v, i) => v + size[i] / 2);
  if (b.flat) {
    const face = FLAT_FACES[b.flat];
    if (!face) throw new Error(`unknown flat face "${b.flat}"`);
    const [axis, side] = face;
    const edge = side < 0 ? lo[axis] : lo[axis] + size[axis];
    size = [...size];
    center = [...center];
    size[axis] = FLAT;
    center[axis] = edge + (side * FLAT) / 2;
  }
  if (b.shape === "cylinder") {
    // a Roblox cylinder lies along X, so a rig built from the recipe stands it up with Angles(0, 0, pi/2)
    return { cf: [...center, 0, -1, 0, 1, 0, 0, 0, 0, 1], size: [size[1], size[0], size[2]] };
  }
  return { cf: translation(...center), size };
}

export function groupParent(recipe, name) {
  const groups = recipe.groups ?? {};
  let parent = groups[name]?.parent ?? DEFAULT_PARENT[name] ?? "Body";
  if (parent === name || (parent !== "Root" && !groups[parent])) parent = name !== "Body" && groups.Body ? "Body" : "Root";
  return parent === "Root" ? null : parent;
}

export function groupPivot(group, grid) {
  if (group.pivot) return group.pivot.map((v) => v * grid);
  const blocks = expandBlocks(group.blocks);
  if (!blocks.length) return [0, 0, 0];
  const lo = [0, 1, 2].map((i) => Math.min(...blocks.map((b) => b.at[i] * grid)));
  const hi = [0, 1, 2].map((i) => Math.max(...blocks.map((b) => (b.at[i] + b.size[i]) * grid)));
  return [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
}

// height of the recipe's cells in units (flat overlays do not stick out of their cell)
export function recipeHeight(recipe) {
  let lo = Infinity, hi = -Infinity;
  for (const g of Object.values(recipe.groups ?? {})) {
    for (const b of expandBlocks(g.blocks)) {
      lo = Math.min(lo, b.at[1]);
      hi = Math.max(hi, b.at[1] + b.size[1]);
    }
  }
  return hi > lo ? hi - lo : 0;
}

export const recipeHeightStuds = (recipe) => recipeHeight(recipe) * gridOf(recipe);

// An archetype's clips are animated on its mannequin. On a taller or shorter helper the moves (not the turns) have
// to grow or shrink with it: scale = helper height in studs / mannequin height in studs. Returns null when the
// archetype has no mannequin (like the spirit in the example) or the recipe has no height.
export function mannequinHeightStuds(archetype, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const units = cfg.archetypes[archetype]?.mannequinHeight;
  return units ? units * cfg.mannequinGrid : null;
}
export function clipScale(recipe, cfgOrPath) {
  const base = mannequinHeightStuds(recipe.archetype, cfgOrPath);
  const height = recipeHeightStuds(recipe);
  return base && height > 0 ? height / base : null;
}

// The world transform of every group in the pose (Map name -> cf)
export function groupTransforms(recipe, clip, t, scale = 1) {
  const pose = clip ? sampleClip(clip, t) : new Map();
  const groups = recipe.groups ?? {};
  const world = new Map();
  const visiting = new Set();
  const of = (name) => {
    if (world.has(name)) return world.get(name);
    if (visiting.has(name)) throw new Error(`group "${name}": joint loop`);
    visiting.add(name);
    const [px, py, pz] = groupPivot(groups[name], gridOf(recipe));
    const p = pose.get(name);
    let joint = IDENTITY;
    if (p) joint = mulCF(translation(p.pos[0] * scale, p.pos[1] * scale, p.pos[2] * scale), eulerZYX(...p.rot));
    let local = mulCF(translation(px, py, pz), mulCF(joint, translation(-px, -py, -pz)));
    const parent = groupParent(recipe, name);
    if (parent) local = mulCF(of(parent), local);
    world.set(name, local);
    return local;
  };
  for (const name of Object.keys(groups)) of(name);
  return world;
}

export function posedBoxes(recipe, clip, t = 0, scale = 1) {
  const world = groupTransforms(recipe, clip, t, scale);
  const palette = recipe.palette ?? {};
  const grid = gridOf(recipe);
  const boxes = [];
  for (const name of Object.keys(recipe.groups ?? {}).sort()) {
    const blocks = expandBlocks(recipe.groups[name].blocks);
    blocks.forEach((b, i) => {
      const index = i + 1; // from 1 in the expanded list, as the jitter and the texture seed count
      const part = blockPart(b, grid);
      const box = {
        cf: mulCF(world.get(name), part.cf), size: part.size, color: blockColor(palette, b, name, index), slot: b.c, group: name,
        seed: texSeed(name, index), grid,
      };
      if (b.shape) box.shape = b.shape;
      if (b.m) box.material = b.m;
      if (b.tex) box.tex = b.tex;
      boxes.push(box);
    });
  }
  return boxes;
}
