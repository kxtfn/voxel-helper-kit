// Material data lives in linear channels. Studio light is only used for the preview.
import { groupParent } from "./pose.mjs";
import { hexToRGB } from "./voxel_render.mjs";
const sat = n => Math.min(1, Math.max(0, n));
const byte = n => Math.round(sat(n) * 255);
function noise(x, y, seed) {
  let n = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ seed;
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// Signed microrelief, sampled in face texels. Keep the centre of polished faces flat.
function texture(pattern,i,j,grain,fleck,seed){
  switch(pattern){
    case "brushed":return (noise(i>>3,j,seed+7)-.5)*.11+(grain-.5)*.035;
    case "leather":return (fleck-.5)*.13-Math.max(0,.22-grain)*.6;
    case "weave":return ((i+j)%2===0?1:-1)*.07+(grain-.5)*.035;
    case "wood":{
      const wave=j*.99+Math.sin(i*.22+(seed%13))*.8+Math.sin(j*.33)*1.3;
      return .09*Math.sin(wave)-.13*Math.max(0,Math.cos(wave*2)-.6)+(grain-.5)*.04;
    }
    case "stone":return (noise(i>>2,j>>2,seed+17)-.5)*.18+(fleck-.5)*.16+(grain-.5)*.08;
    case "polished":return 0;
  }
}

// Compare the complete inherited translation tracks so a moving prop cannot
// leave a baked shadow on a stationary surface.
function motionKey(recipe) {
  const tracks = new Map();
  for (const { group, deltas, degrees, direction } of recipe.clips?.flatMap(c => c.motion) ?? recipe.motion ?? [])
    tracks.set(group, (tracks.get(group) ?? "") + JSON.stringify([recipe.clips ? group : null,deltas,degrees,direction]));
  const cache = new Map();
  return group => {
    if (!cache.has(group)) {
      const path = [];
      for (let k = group; k; k = groupParent(recipe, k)) {
        if (tracks.has(k)) path.push(tracks.get(k));
      }
      cache.set(group, path.join("|"));
    }
    return cache.get(group);
  };
}

// Slab intersection with a fixed key light. Broad phase tests the whole face,
// then four rays per texel estimate the penumbra on nearby receivers.
const rays = [[-0.31,1,-0.72],[-0.58,1,-0.64],[-0.39,1,-0.49],[-0.51,1,-0.85]]
  .map(dir => dir.map(v => 1/v));
function hit(box, p, inv, padding) {
  let start = 1e-7, end = Infinity;
  for (let k = 0; k < 3; k++) {
    const pad = padding ? padding[k] : 0;
    const t0 = (box.lo[k]-pad-p[k])*inv[k], t1 = (box.hi[k]+pad-p[k])*inv[k];
    start = Math.max(start, Math.min(t0,t1));
    end = Math.min(end, Math.max(t0,t1));
    if (start >= end) return false;
  }
  return true;
}

export function surfaceAtlas(boxes, width, height, recipe) {
  const island = motionKey(recipe);
  const maps = {};
  for (const name of ["orm", "normal", "emission", "mask", "studio"]) {
    maps[name] = new Uint8Array(width * height * 4);
  }
  // Restrict contact shading to each rigid assembly, excluding passing particles.
  const bounds = boxes.flatMap(b => {
    if (!b.finish || b.shape || b.finish.opacity<1 || (b.material==="ice"&&b.finish.opacity===undefined)) return [];
    const half = [0,1,2].map(i => b.size.reduce((s,v,j) => s + Math.abs(b.cf[3+i*3+j])*v/2, 0));
    return [{ box: b, island: island(b.group), lo: half.map((h,i) => b.cf[i]-h), hi: half.map((h,i) => b.cf[i]+h) }];
  });

  function paint(face, box, frame, rgba) {
    const { x, y, w, h } = face.rect;
    const { metal, rough, wear, mask, detail = 1 } = box.finish ?? { metal: face.mat === "metal" ? 1 : 0, rough: 0.65, wear: 0 };
    const {chips=detail,scratches=detail}=box.finish??{};
    const {pattern,mix}=box.finish??{};
    const tint=pattern?hexToRGB(box.finish.tint):null;
    const neon = face.mat === "neon";
    const n = face.n;
    const axis = n.findIndex(v => Math.abs(v) > 0.99999);
    const a = (axis+1)%3, b = (axis+2)%3;
    const grid = box.grid;
    const plane = axis < 0 ? 0 : face.world[0][axis];
    const radius = grid * 3.5;
    const nearby = [];
    const casters = [];
    const diffuse = Math.max(0, -0.35*n[0]+0.8*n[1]-0.57*n[2]);
    if (box.finish && axis >= 0) {
      const center = n.map((_,k) => face.world.reduce((s,p) => s+p[k],0)/face.world.length);
      const padding = center.map((v,k) => Math.max(...face.world.map(p => Math.abs(p[k]-v))));
      const key = island(box.group);
      const lo = [a,b].map(k => Math.min(...face.world.map(p => p[k])));
      const hi = [a,b].map(k => Math.max(...face.world.map(p => p[k])));
      for (const item of bounds) {
        if (item.box === box || item.island !== key) continue;
        if (diffuse && rays.some(ray => hit(item,center,ray,padding))) casters.push(item);
        const height = n[axis] > 0 ? item.hi[axis]-plane : plane-item.lo[axis];
        const gap = n[axis] > 0 ? item.lo[axis]-plane : plane-item.hi[axis];
        if (height <= 1e-8 || gap >= radius || item.lo[a] > hi[0]+radius || item.hi[a] < lo[0]-radius ||
            item.lo[b] > hi[1]+radius || item.hi[b] < lo[1]-radius) continue;
        nearby.push({ ...item, strength: Math.min(1, height / (grid*1.6)), gap: Math.max(0,gap) });
      }
    }
    const rot = (k, dir) => box.cf[3+k*3]*dir[0]+box.cf[4+k*3]*dir[1]+box.cf[5+k*3]*dir[2];
    const du = [0,1,2].map(k => rot(k,frame.u));
    const dv = [0,1,2].map(k => rot(k,frame.v));
    const heights = new Float32Array(w*h);
    for (let j=0; j<h; j++) for (let i=0; i<w; i++) {
      const off = ((j+y)*width+i+x)*4;
      const u = frame.sMin + (i+0.5)*frame.extU/w;
      const v = frame.tMin + (j+0.5)*frame.extV/h;
      const coord = k => face.world[0][k]+du[k]*u+dv[k]*v;
      const px = coord(a), py = coord(b);
      let occlusion = 0;
      for (const q of nearby) {
        const dx = Math.max(q.lo[a]-px, px-q.hi[a], 0);
        const dy = Math.max(q.lo[b]-py, py-q.hi[b], 0);
        const d = Math.sqrt(dx*dx+dy*dy+q.gap*q.gap);
        occlusion = Math.max(occlusion, q.strength * sat(1-d/radius)**2);
      }
      const ao = 1 - (box.finish?.occlusion??0.64)*occlusion;
      const grain = noise(i,j,box.seed);
      const fleck = noise(i>>1,j>>1,box.seed+23);
      const edge = Math.min(i,j,w-1-i,h-1-j);
      maps.mask.set([mask==="r"?255:0, mask==="g"?255:0, mask==="b"?255:0,255],off);
      let visibility = 1;
      if (casters.length) {
        const point = [coord(0), coord(1), coord(2)];
        for (const ray of rays) {
          if (casters.some(q => hit(q,point,ray))) visibility -= 1/rays.length;
        }
      }
      const light = 0.54 + 0.74*diffuse*visibility;
      if(pattern){
        const surface=texture(pattern,i,j,grain,fleck,box.seed??0)*detail;
        const exposure=sat(1-edge/2)*(1-occlusion);
        const abrasion=wear*exposure;
        const chip=fleck<abrasion*.46?chips*exposure:0;
        const scratch=noise((i+j)>>3,i-2*j,box.seed+61)>1-abrasion*.12?scratches*exposure:0;
        const damage=.38*chip+.21*scratch;
        heights[j*w+i]=surface-damage-.12*abrasion;
        const grade=(coord(1)-box.cf[1])/box.size[1];
        const factor=1+grade*(box.finish.gradient??.25)+surface+damage*.55+abrasion*.12;
        const roughness=sat(rough+surface*.42+damage*.5-abrasion*.09);
        maps.orm.set([byte(ao),byte(roughness),byte(metal),255],off);
        for(let c=0;c<3;c++){
          const base=rgba[off+c]*(1-mix)+tint[c]*mix;
          const color=byte((base*factor+damage*36)/255);
          rgba[off+c]=color;
          maps.emission[off+c]=neon?color:0;
          maps.studio[off+c]=neon?color:byte(color/255*light*ao+exposure*(1-roughness)*.12);
        }
        maps.studio[off+3]=maps.emission[off+3]=255;
        continue;
      }
      const alloy = metal > 0.45;
      const scratch = alloy && noise((i+j)>>3,i-2*j,box.seed+61)>0.964;
      const lip = edge === 0 && alloy && Math.min(w,h)>=4;
      const chip = lip && fleck < wear*0.42;
      const relief = (scratch ? -0.32 : 0) + (lip ? -0.29 : 0) + (chip ? -0.41 : 0);
      // Preserve the original height calculation when both channels inherit detail.
      const extra=(chip?-0.41*(chips-detail):0)+(scratch?-0.32*(scratches-detail):0);
      heights[j*w+i] = (relief + (grain-0.5)*0.065)*wear*detail + extra*wear;
      const weave = !alloy && (i+j)%4 === 0 ? -0.07 : 0;
      const patina = (fleck-0.5)*0.13 + (grain-0.5)*0.09 + weave;
      const grade = (coord(1)-box.cf[1])/box.size[1];
      const factor = box.finish ? 1 + grade*(box.finish?.gradient??0.25) + patina*detail + (lip ? 0.12*detail : 0) + (chip ? 0.24*chips : 0) + (scratch ? 0.2*scratches : 0) : 1;
      const r = sat(rough + wear*(grain-0.5)*0.2*detail + (chip ? 0.18*chips : 0));
      maps.orm.set([byte(ao),byte(r),byte(metal),255],off);
      for (let c=0; c<3; c++) {
        const glint = alloy && (chip || scratch) ? [26,32,39][c]*wear*Math.max(chip?chips:0,scratch?scratches:0) : 0;
        const color = byte((rgba[off+c]*factor + glint)/255);
        rgba[off+c] = color;
        maps.emission[off+c] = neon ? color : 0;
        maps.studio[off+c] = byte(color/255 * (neon ? 1 : light*ao) + (lip ? 0.055*ao*detail : 0));
      }
      maps.studio[off+3] = maps.emission[off+3] = 255;
    }
    for (let j=0; j<h; j++) for (let i=0; i<w; i++) {
      const k = j*w+i;
      const dx = heights[i ? k-1 : k] - heights[i<w-1 ? k+1 : k];
      const dy = heights[j ? k-w : k] - heights[j<h-1 ? k+w : k];
      const len = Math.hypot(dx,dy,1);
      maps.normal.set([byte(0.5+dx/(2*len)),byte(0.5+dy/(2*len)),byte(0.5+1/(2*len)),255], ((y+j)*width+x+i)*4);
    }
    for (const map of Object.values(maps)) {
      for (let j=-1;j<=h;j++) for (let i=-1;i<=w;i++) {
        if (i>=0 && j>=0 && i<w && j<h) continue;
        const src = ((y+Math.max(0,Math.min(h-1,j)))*width+x+Math.max(0,Math.min(w-1,i)))*4;
        map.copyWithin(((y+j)*width+x+i)*4,src,src+4);
      }
    }
  }
  return { maps, paint };
}
