// Procedural face textures for close-up meshes: a brightness multiplier for every texel of a block face.
// There's no drawing here. The preview (voxel_render.mjs) and the GLB atlas export (bb2glb.mjs) both call
// texel(), so they always agree.
//   TEX_KINDS                                       felt fur knit cloth hair skin plastic metal wood snow
//   texelSize(grid)                                 -> studs of one texel = grid / 4 (1/4 of a grid unit)
//   texel(kind, local, half, axis, seed, grid)      -> number, ~0.68..1.34 (1 = the block's own colour)
//     local: [x,y,z] studs in the block's frame (centre 0); half: [hx,hy,hz] half size in studs;
//     axis: 0|1|2 the normal axis of the face; seed: integer of the block (texSeed); grid: recipe grid in studs
//   texSeed(group, index)                           -> FNV-1a-32("<group>:<index>"), index from 1 as in the jitter
// Texels are counted from the block centre, so they line up with the block edges (half / texel is a whole
// number for any block that is a whole number of grid units). Every face gets a bevel: a dark line one texel
// wide along its border (plastic gets a light rim instead) with a lighter line just inside it. The constants
// below were tuned by eye on sample models.
import { fnv1a32 } from "./colors.mjs";

export const TEX_KINDS = Object.freeze(["felt", "fur", "knit", "cloth", "hair", "skin", "plastic", "metal", "wood", "snow"]);

export const texelSize = (grid) => grid / 4;
export const texSeed = (group, index) => fnv1a32(`${group}:${index}`);

// integer hash of four integers -> [0, 1]
function h4(a, b, c, d) {
  let h = 2166136261;
  for (const v of [a, b, c, d]) {
    h = Math.imul(h ^ (v & 0xffff), 16777619);
    h = Math.imul(h ^ (v >>> 16), 16777619);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967295;
}

export function texel(kind, local, half, axis, seed, grid = 0.125) {
  if (!TEX_KINDS.includes(kind)) throw new Error(`unknown texture "${kind}" (kinds: ${TEX_KINDS.join(", ")})`);
  if (!(grid > 0)) throw new Error(`texel: bad grid ${grid}`);
  const size = texelSize(grid);
  const s = (k) => (seed + k) >>> 0;
  const t = [0, 1, 2].map((i) => Math.floor(local[i] / size + 1e-9));
  const nz = h4(t[0], t[1], t[2], s(0)) - 0.5;
  // distance to the border of the face, in texels
  let edge = Infinity;
  for (let k = 0; k < 3; k++) if (k !== axis) edge = Math.min(edge, (half[k] - Math.abs(local[k])) / size);
  // the two axes of the face plane: u is the longer one of the block
  const [u, v] = [0, 1, 2].filter((k) => k !== axis).sort((a, b) => half[b] - half[a] || a - b);

  let m = 1;
  switch (kind) {
    case "felt": m = 1 + nz * 0.16 + (h4(t[0] >> 1, t[1] >> 1, t[2] >> 1, s(7)) > 0.93 ? -0.12 : 0); break;
    case "fur": m = 1 + nz * 0.22 + (h4(t[0], t[1] >> 1, t[2], s(3)) > 0.85 ? 0.08 : 0); break;
    case "knit": m = 1 + nz * 0.06 + ((t[1] & 3) === 0 ? -0.14 : 0) + ((t[0] + t[2] + (t[1] >> 2)) & 1 ? 0.04 : -0.04); break;
    case "cloth": m = 1 + nz * 0.07 + (((t[0] + t[1] + t[2]) % 6 + 6) % 6 === 0 ? -0.05 : 0); break;
    // strands hang down: the shade changes across x (or z on the side faces), not along y
    case "hair": m = 1 + (h4(axis === 0 ? t[2] : t[0], 0, 0, s(0)) - 0.5) * 0.3 + nz * 0.06; break;
    case "skin": m = 1 + nz * 0.035; break;
    case "metal": m = 1 + nz * 0.04 + (local[1] / (2 * half[1] || 1)) * 0.18; break;
    case "plastic": m = 1 + nz * 0.03 + (edge < 1.5 ? 0.12 : 0); break;
    // grain along the longer side of the face: each texel row across it has its own shade, a few dark lines
    case "wood": m = 1 + (h4(t[v], 0, 0, s(11)) - 0.5) * 0.18 + (h4(t[v], t[u] >> 3, 0, s(12)) > 0.94 ? -0.1 : 0) + nz * 0.04; break;
    // light noise with sparkles
    case "snow": m = 1.04 + nz * 0.08 + (h4(t[0], t[1], t[2], s(13)) > 0.97 ? 0.18 : 0); break;
  }
  if (edge < 1) m *= kind === "plastic" ? 1 : 0.86; // dark bevel line along the border
  else if (edge < 2) m *= 1.06; // light bevel next to it
  return m;
}
