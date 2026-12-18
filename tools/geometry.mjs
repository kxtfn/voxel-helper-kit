// Rasterize at voxel centres. Merge adjacent equal spans, keeping the surface stepped.
export const FORMS = Object.freeze(["octagon", "ellipsoid", "dome", "cylinder", "taper", "arch", "ring"]);

export function expandForm(kind, block, wall, fail) {
  const [width, height, depth] = block.size;
  const planar = kind === "arch" || kind === "ring";
  const arch = kind === "arch";
  if (block.tags.flat || block.tags.shape || block.tags.stud)
    fail(block.name + ": use only a material and texture on a procedural form");
  if (planar && (!Number.isSafeInteger(wall) || wall < 1 || 2*wall >= width || (arch ? wall : 2*wall) >= height))
    fail(block.name + ": wall must be a positive integer leaving an opening");
  // Bound work before expanding untrusted source text, independent of game budgets.
  if (!block.size.every(Number.isSafeInteger) || height * (planar ? 1 : depth) > 1_000_000)
    fail(block.name + ": too many scan lines, split the form");
  const parts = [];
  const previous = new Map();
  function span(x, y, z, w, d) {
    if (w <= 0) return;
    const key = [x, z, w, d].join(",");
    const last = previous.get(key);
    if (last && last.at[1] + last.size[1] === block.at[1] + y) {
      last.size[1]++;
      return;
    }
    const at = block.at.map((n, i) => n + [x, y, z][i]);
    const part = { ...block, at, size: [w, 1, d], name: block.name + "_" + (parts.length + 1) };
    parts.push(part);
    previous.set(key, part);
  }
  // The left edge is mirrored about the centre, including for odd widths.
  function edge(rx, remaining) {
    if (remaining < 0) return Math.ceil(width / 2);
    return Math.max(0, Math.ceil(width / 2 - rx * Math.sqrt(remaining) - 0.5 - 1e-10));
  }
  if(kind==="octagon"){
    const cut=Math.floor(Math.min(width,depth)/4);
    for(let y=0;y<height;y++){
      for(let d=0;d<cut;d++){
        const inset=cut-d;
        span(inset,y,d,width-2*inset,1);
        span(inset,y,depth-1-d,width-2*inset,1);
      }
      span(0,y,cut,width,depth-2*cut);
    }
    return parts;
  }
  for (let y = 0; y < height; y++) {
    const t = (y + 0.5) / height;
    if (planar) {
      const ry = arch ? height : height / 2;
      const dy = y + 0.5 - (arch ? 0 : ry);
      const left = edge(width/2, 1 - (dy/ry)**2);
      const hole = edge(width/2 - wall, 1 - (dy/(ry-wall))**2);
      if (2*hole >= width) span(left, y, 0, width - 2*left, depth);
      else {
        span(left, y, 0, hole-left, depth);
        span(width-hole, y, 0, hole-left, depth);
      }
      continue;
    }
    const r2 = kind === "ellipsoid" ? 1 - (2*t-1)**2 : kind === "dome" ? 1-t*t : kind === "taper" ? (1-t)**2 : 1;
    let start = 0, left;
    for (let z = 0; z <= depth; z++) {
      const next = z === depth ? null : edge(width/2, r2 - ((2*z+1)/depth - 1)**2);
      if (next !== left) {
        if (z > start) span(left, y, start, width - 2*left, z-start);
        start = z;
        left = next;
      }
    }
  }
  if (!parts.length) fail(block.name + ": form contains no voxel centres");
  return parts;
}
