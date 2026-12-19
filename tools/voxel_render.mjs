// A small software renderer for block figures, used for the PNG previews: boxes -> PNG, plus a contact sheet
// that lays several PNGs out in a labelled grid.
//   render(boxes, view, { width, height, background? }) -> Buffer (PNG)
//   renderRGBA(boxes, view, opts)                       -> { width, height, rgba }  (the same picture, raw)
//   renderTriangles(tris, view, opts)                   -> { width, height, rgba }  the same rasterizer for triangles
//   shapeOf(box)                                        -> { v: local vertices, faces: [{ idx, n }] } (convex polygons)
//   sheet(images, cell, { columns?, rows?, title? })    -> Buffer (PNG): images[row][col] = { png, label }
//   decodePNG(buffer)                                   -> { width, height, rgba } (8-bit RGB/RGBA, any filter)
// Box = { cf: [x,y,z, r00..r22] (CFrame:GetComponents() order), size: [x,y,z], color: "#RRGGBB",
//         transparency?, shape?: "wedge" | "corner" | "cylinder", material?: "neon" | ...,
//         tex?: a kind of textures.mjs, seed?, grid? } in studs.
// view = { eye: [x,y,z], target: [x,y,z], fov: vertical degrees }.
//
// How it draws: every box is split into convex polygons (wedges, corner wedges and cylinders get their Roblox
// shapes). Faces pointing away from the eye are skipped; the rest are filled flat into a z-buffer (storing 1/z,
// which interpolates correctly across a plane in perspective) at 2x2 supersampling.
// Colour = palette colour x (ambient + diffuse) from a single light placed above, in front (-Z) and to the
// figure's right hand (+X, which is the left side of the front view). That way the top, front and side faces
// always come out as three distinct tones. Neon is not shaded.
// Where two neighbouring pixels belong to different faces, both take the darkened colour of the nearer face;
// after the 2x2 average this leaves a 1 px dark outline on every edge and around the silhouette. A soft ellipse
// under the figure stands in for its shadow.
// A box with tex multiplies each pixel by texel(tex, point, half, axis, seed, grid) from textures.mjs, where
// point is the perspective-correct position of the pixel on the face, in the box's own frame.
//
// Tri = { p: [[x,y,z] x3] in world space, n: [x,y,z] outward normal,
//         face?: id (triangles of one face share it, so no outline is drawn across a face),
//         color?: "#RRGGBB", uv?: [[u,v] x3], texture?: { width, height, rgba }, neon?: unlit like a neon box }
// With a texture, each pixel takes the texel at its perspective-correct uv (NEAREST, v pointing down) and is
// lit like a box face with the same normal.
import { inflateSync } from "node:zlib";
import { encodePNG } from "./png.mjs";
import { texel } from "./textures.mjs";

const SS = 2; // supersampling per axis
const LIGHT = normalize([0.35, 1.0, -0.6]);
const AMBIENT = 0.45;
const DIFFUSE = 0.6;
export const faceLight = (n,neon) => neon ? 1.15 : AMBIENT + DIFFUSE * Math.max(0, dot(n, LIGHT));
const EDGE = 0.45; // edge colour = face colour x EDGE
export const DEFAULT_BACKGROUND = "#E4E6EA";

function normalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function hexToRGB(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  if (!m) throw new Error(`bad colour "${hex}"`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ---- shapes: local vertices and polygons (each polygon lists vertex indices, convex) ----------
function boxShape(hx, hy, hz) {
  const v = [];
  for (const x of [-hx, hx]) for (const y of [-hy, hy]) for (const z of [-hz, hz]) v.push([x, y, z]);
  // index = xi*4 + yi*2 + zi
  return {
    v,
    faces: [
      { idx: [0, 1, 3, 2], n: [-1, 0, 0] }, { idx: [4, 6, 7, 5], n: [1, 0, 0] },
      { idx: [0, 4, 5, 1], n: [0, -1, 0] }, { idx: [2, 3, 7, 6], n: [0, 1, 0] },
      { idx: [0, 2, 6, 4], n: [0, 0, -1] }, { idx: [1, 5, 7, 3], n: [0, 0, 1] },
    ],
  };
}

// Roblox WedgePart: full bottom, full back (+Z), the slope faces front (-Z) and up
function wedgeShape(hx, hy, hz) {
  const v = [[-hx, -hy, -hz], [hx, -hy, -hz], [-hx, -hy, hz], [hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz]];
  return {
    v,
    faces: [
      { idx: [0, 1, 3, 2], n: [0, -1, 0] }, { idx: [2, 3, 5, 4], n: [0, 0, 1] },
      { idx: [0, 4, 5, 1], n: normalize([0, hz, -hy]) },
      { idx: [0, 2, 4], n: [-1, 0, 0] }, { idx: [1, 5, 3], n: [1, 0, 0] },
    ],
  };
}

// Roblox CornerWedgePart: full bottom, one top vertex over the corner +X, -Z
function cornerShape(hx, hy, hz) {
  const v = [[-hx, -hy, -hz], [hx, -hy, -hz], [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, -hz]];
  const centroid = [hx / 5, (-3 * hy) / 5, -hz / 5];
  const faces = [[0, 1, 3, 2], [0, 1, 4], [1, 3, 4], [0, 2, 4], [2, 3, 4]].map((idx) => {
    let n = normalize(cross(sub(v[idx[1]], v[idx[0]]), sub(v[idx[2]], v[idx[0]])));
    if (dot(n, sub(v[idx[0]], centroid)) < 0) n = n.map((x) => -x); // outward
    return { idx, n };
  });
  return { v, faces };
}

// Roblox cylinder: axis along X, diameter = the smaller of Y and Z
function cylinderShape(hx, hy, hz, sides = 16) {
  const r = Math.min(hy, hz);
  const v = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * 2 * Math.PI;
    v.push([-hx, r * Math.cos(a), r * Math.sin(a)], [hx, r * Math.cos(a), r * Math.sin(a)]);
  }
  const faces = [
    { idx: Array.from({ length: sides }, (_, i) => 2 * i), n: [-1, 0, 0] },
    { idx: Array.from({ length: sides }, (_, i) => 2 * i + 1), n: [1, 0, 0] },
  ];
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    const a = ((i + 0.5) / sides) * 2 * Math.PI;
    faces.push({ idx: [2 * i, 2 * j, 2 * j + 1, 2 * i + 1], n: [0, Math.cos(a), Math.sin(a)] });
  }
  return { v, faces };
}

// Each corner contributes one vertex to each of its three adjacent faces.
function bevelShape(h, fraction) {
  const base = boxShape(...h);
  const inset = Math.min(...h) * fraction;
  const v = base.v.flatMap(p => h.map((_,axis) =>
    p.map((c,k) => k === axis ? c : c - Math.sign(c)*inset)));
  const faces = base.faces.map(({n,idx}) => ({
    n, idx:idx.map(i => i*3+n.findIndex(Boolean))
  }));
  base.v.forEach((p,i) => {
    const signs=p.map(Math.sign);
    faces.push({idx:[3*i,3*i+1,3*i+2], n:normalize(signs)});
    for(let k=0;k<3;k++){
      if(p[k]>0) continue;
      const j=i+(4>>k), a=(k+1)%3, b=(k+2)%3;
      faces.push({idx:[3*i+a,3*j+a,3*j+b,3*i+b],
        n:normalize(signs.map((c,m)=>k===m?0:c))});
    }
  });
  return {v,faces};
}

export function shapeOf(box) {
  const [hx, hy, hz] = box.size.map((s) => s / 2);
  if (box.shape === "wedge") return wedgeShape(hx, hy, hz);
  if (box.shape === "corner") return cornerShape(hx, hy, hz);
  if (box.shape === "cylinder") return cylinderShape(hx, hy, hz);
  if (box.finish?.bevel) return bevelShape([hx,hy,hz], box.finish.bevel);
  return boxShape(hx, hy, hz);
}

// ---- camera --------------------------------------------------------------------------------
export function camera(view, width, height) {
  const eye = view.eye;
  const f = normalize(sub(view.target, eye));
  let r = cross(f, [0, 1, 0]);
  if (Math.hypot(...r) < 1e-6) r = cross(f, [0, 0, 1]);
  r = normalize(r);
  const u = cross(r, f);
  const focal = height / 2 / Math.tan(((view.fov ?? 50) * Math.PI) / 360);
  return {
    eye, f, r, u, focal, width, height,
    // world point -> [screen x, screen y, view depth]
    project(p) {
      const d = sub(p, eye);
      const z = dot(d, f);
      return [width / 2 + (dot(d, r) / z) * focal, height / 2 - (dot(d, u) / z) * focal, z];
    },
    // screen point -> world direction of the ray
    ray(sx, sy) {
      const x = (sx - width / 2) / focal, y = -(sy - height / 2) / focal;
      return normalize([f[0] + r[0] * x + u[0] * y, f[1] + r[1] * x + u[1] * y, f[2] + r[2] * x + u[2] * y]);
    },
  };
}

// world corners of a box (8 points of its bounding cell)
export function boxCorners(box) {
  const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = box.cf;
  const out = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const lx = (sx * box.size[0]) / 2, ly = (sy * box.size[1]) / 2, lz = (sz * box.size[2]) / 2;
    out.push([x + r00 * lx + r01 * ly + r02 * lz, y + r10 * lx + r11 * ly + r12 * lz, z + r20 * lx + r21 * ly + r22 * lz]);
  }
  return out;
}

export const visibleBoxes = (boxes) => boxes.filter((b) => !((b.transparency ?? 0) >= 0.99));

// ---- rasterizer ----------------------------------------------------------------------------
export function renderRGBA(boxes, view, opts = {}) {
  const shown = visibleBoxes(boxes);
  const textured = opts.textured ?? true;
  const polys = [];
  let faceId = 0;
  for (const box of shown) {
    const rgb = hexToRGB(box.color);
    const neon = box.material === "neon" || box.material === "Neon";
    const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = box.cf;
    const toWorld = (p) => [x + r00 * p[0] + r01 * p[1] + r02 * p[2], y + r10 * p[0] + r11 * p[1] + r12 * p[2], z + r20 * p[0] + r21 * p[1] + r22 * p[2]];
    const rot = (n) => [r00 * n[0] + r01 * n[1] + r02 * n[2], r10 * n[0] + r11 * n[1] + r12 * n[2], r20 * n[0] + r21 * n[1] + r22 * n[2]];
    const shape = shapeOf(box);
    const world = shape.v.map(toWorld);
    for (const face of shape.faces) {
      const wv = face.idx.map((i) => world[i]);
      const opacity=box.finish?.opacity??(box.material==="ice" ? 0.75 : 1);
      const poly = { world: wv, n: rot(face.n), rgb, neon, transparency: box.transparency ?? (1-opacity), id: faceId++ };
      if (textured && box.tex) {
        const m = faceShader(box, face.n);
        poly.attrs = wv;
        poly.shade = (wp, fc) => { const k = m(wp); return [Math.min(255, fc[0] * k), Math.min(255, fc[1] * k), Math.min(255, fc[2] * k)]; };
      }
      polys.push(poly);
    }
  }
  return rasterize(polys, shown.flatMap(b=>b.finish?.opacity===0?[]:boxCorners(b)), view, opts);
}

export function renderTriangles(tris, view, opts = {}) {
  const polys = tris.map((t, i) => {
    const poly = { world: t.p, n: normalize(t.n), rgb: t.color ? hexToRGB(t.color) : [255, 255, 255], neon: !!t.neon, additive: t.additive, transparency: 1-(t.opacity??1), id: t.face ?? i };
    if (t.texture && t.uv) {
      const { width: tw, height: th, rgba } = t.texture;
      poly.attrs = t.uv;
      poly.shade = (uv, fc, light) => {
        if (t.texture.lit) light = 1;
        const px = Math.min(tw - 1, Math.max(0, Math.floor(uv[0] * tw))), py = Math.min(th - 1, Math.max(0, Math.floor(uv[1] * th)));
        const o = (py * tw + px) * 4;
        return [Math.min(255, rgba[o] * light), Math.min(255, rgba[o + 1] * light), Math.min(255, rgba[o + 2] * light)];
      };
    }
    return poly;
  });
  return rasterize(polys, tris.flatMap((t) => t.opacity===0?[]:t.p), view, opts);
}

// poly = { world: convex polygon [[x,y,z]…], n: outward normal, rgb, neon, transparency, id: face id,
//          shade?(attr, litColour, light) -> [r,g,b] with attrs: one value per vertex (interpolated per pixel) }
// footprint: world points whose bounding rectangle on the ground gets the shadow
function rasterize(polys, footprint, view, { width, height, background = DEFAULT_BACKGROUND, shadow = true, edges = true, bloom = false, pick, outlineFaces } = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error(`render: bad size ${width}x${height}`);
  const W = width * SS, H = height * SS, N = W * H;
  const cam = camera(view, W, H);
  const bg = hexToRGB(background);
  const color = new Float32Array(N * 3);
  const depth = new Float32Array(N); // 1/z, 0 = nothing
  const ids = new Int32Array(N).fill(-1);

  for (let i = 0; i < N; i++) color.set(bg, i * 3);

  // soft shadow on the ground y = 0 under the figure's footprint
  if (shadow && footprint.length) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const c of footprint) {
      x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); z0 = Math.min(z0, c[2]); z1 = Math.max(z1, c[2]);
    }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, rx = (x1 - x0) * 0.6 + 0.2, rz = (z1 - z0) * 0.6 + 0.2;
    if (cam.eye[1] > 0) {
      for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
        const d = cam.ray(px + 0.5, py + 0.5);
        if (d[1] >= -1e-6) continue;
        const k = -cam.eye[1] / d[1];
        const gx = (cam.eye[0] + d[0] * k - cx) / rx, gz = (cam.eye[2] + d[2] * k - cz) / rz;
        const q = gx * gx + gz * gz;
        if (q >= 1) continue;
        const a = 0.22 * (1 - q) * (1 - q);
        const i = (py * W + px) * 3;
        color[i] *= 1 - a; color[i + 1] *= 1 - a; color[i + 2] *= 1 - a;
      }
    }
  }

  const glass=[];
  for (const poly of polys) {
    const { world, n, rgb, neon, id } = poly;
    const t = poly.transparency ?? 0;
    if (!poly.additive && dot(n, sub(cam.eye, world[0])) <= 1e-9) continue; // turned away
    const p = world.map((q) => cam.project(q));
    if (p.some((q) => q[2] <= 1e-3)) continue; // behind the eye
    const light = faceLight(n,neon);
    if(t>=1)continue;
    const fc = rgb.map(c=>Math.min(255,c*light));
    const shade = poly.shade ? (attr) => poly.shade(attr, fc, light) : null;
    const a = poly.attrs;
    for (let k = 1; k + 1 < p.length; k++){
      const attrs=shade&&[a[0],a[k],a[k+1]];
      if(t>0&&!pick)glass.push({vertices:[p[0],p[k],p[k+1]],fc,id,shade,attrs,t});
      else fillTriangle(p[0], p[k], p[k + 1], fc, id, W, H, color, depth, ids, shade, attrs, poly.additive);
    }
  }
  // Picking uses the nearest non-invisible face, including translucent surfaces.
  if(pick){
    const [x,y]=pick.map(v=>Math.floor((v+.5)*SS));
    return {face:ids[y*W+x]};
  }
  if(glass.length)blendGlass(glass,W,H,color,depth,ids);

  // edges: neighbouring pixels of different faces both take the darkened colour of the nearer one
  if (edges) {
    const edge = new Float32Array(N * 3);
    const isEdge = new Uint8Array(N);
    const edgeDepth = new Float32Array(N);
    const mark = (a, b) => {
      const near = depth[a] >= depth[b] ? a : b;
      for (const i of [a, b]) {
        if (isEdge[i] && edgeDepth[i] > depth[near]) continue; // keep the line of a nearer face
        isEdge[i] = 1;
        edgeDepth[i] = depth[near];
        edge[i * 3] = color[near * 3] * EDGE;
        edge[i * 3 + 1] = color[near * 3 + 1] * EDGE;
        edge[i * 3 + 2] = color[near * 3 + 2] * EDGE;
      }
    };
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      const i = py * W + px;
      if (px + 1 < W && ids[i] !== ids[i + 1]) mark(i, i + 1);
      if (py + 1 < H && ids[i] !== ids[i + W]) mark(i, i + W);
    }
    for (let i = 0; i < N; i++) if (isEdge[i]) { color[i * 3] = edge[i * 3]; color[i * 3 + 1] = edge[i * 3 + 1]; color[i * 3 + 2] = edge[i * 3 + 2]; }
  }

  // 2x2 average
  const rgba = new Uint8Array(width * height * 4);
  const emitters = bloom ? new Set(polys.filter(p => p.neon).map(p => p.id)) : null;
  const glow = emitters?.size ? new Float32Array(width * height * 3) : null;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let r = 0, g = 0, b = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const i = ((y * SS + sy) * W + x * SS + sx) * 3;
      if (glow && emitters.has(ids[i/3])) {
        const pixel = (y*width+x)*3;
        for (let c=0; c<3; c++) glow[pixel+c] += color[i+c]/(SS*SS);
      }
      r += color[i]; g += color[i + 1]; b += color[i + 2];
    }
    const o = (y * width + x) * 4, k = SS * SS;
    rgba[o] = Math.round(r / k); rgba[o + 1] = Math.round(g / k); rgba[o + 2] = Math.round(b / k); rgba[o + 3] = 255;
  }
  if (glow) addGlow(rgba, glow, width, height);
  if(outlineFaces?.size){
    // Reuse the depth buffer after shading so glass selection matches picking.
    for(const g of glass)fillTriangle(...g.vertices,g.fc,g.id,W,H,color,depth,ids);
    const mask=new Uint8Array(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)
      mask[y*width+x]=outlineFaces.has(ids[(y*SS+(SS>>1))*W+x*SS+(SS>>1)]);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x;
      if(mask[i]&&(!x||!y||x===width-1||y===height-1||!mask[i-1]||!mask[i+1]||!mask[i-width]||!mask[i+width]))
        rgba.set([63,255,215,255],i*4);
    }
  }
  return { width, height, rgba };
}

// Two separable box passes approximate a soft halo from visible emissive pixels only.
function addGlow(rgba, glow, width, height) {
  const tmp = new Float32Array(glow.length);
  const radius = Math.max(1, Math.round(Math.min(width, height)/70));
  function pass(src, dst, lines, count, lineStride, step) {
    for (let l=0; l<lines; l++) for (let channel=0; channel<3; channel++) {
      const base = l*lineStride+channel;
      let sum = 0;
      for (let s=-radius; s<count; s++) {
        if (s+radius<count) sum += src[base+(s+radius)*step];
        if (s>radius) sum -= src[base+(s-radius-1)*step];
        if (s>=0) dst[base+s*step] = sum/(2*radius+1);
      }
    }
  }
  for (let k=0; k<2; k++) {
    pass(glow,tmp,height,width,width*3,3);
    pass(tmp,glow,width,height,3,width*3);
  }
  for (let i=0; i<width*height; i++) for (let c=0; c<3; c++) {
    const o = 4*i+c;
    const headroom = 1 - rgba[o]/255;
    rgba[o] = Math.min(255, Math.round(rgba[o]+Math.max(0,glow[3*i+c])*0.58*headroom));
  }
}

// world point on a face of the box -> brightness of its texel
function faceShader(box, localNormal) {
  const half = box.size.map((v) => v / 2);
  const n = localNormal.map(Math.abs);
  const axis = n[0] >= n[1] && n[0] >= n[2] ? 0 : n[1] >= n[2] ? 1 : 2;
  const [x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22] = box.cf;
  const seed = box.seed ?? 0, grid = box.grid ?? 0.125;
  return (wp) => {
    const dx = wp[0] - x, dy = wp[1] - y, dz = wp[2] - z;
    const local = [r00 * dx + r10 * dy + r20 * dz, r01 * dx + r11 * dy + r21 * dz, r02 * dx + r12 * dy + r22 * dz];
    return texel(box.tex, local, half, axis, seed, grid);
  };
}

// Intersecting surfaces can swap order within one triangle. Keep a sorted
// fragment list per sample, recycling storage after each strip of scanlines.
function blendGlass(glass,W,H,color,depth,ids){
  const rows=16,strips=[];
  for(const g of glass){
    const [a,b,c]=g.vertices;
    const first=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1])/rows));
    const last=Math.floor(Math.min(H-1,Math.max(a[1],b[1],c[1]))/rows);
    for(let k=first;k<=last;k++)(strips[k]??=[]).push(g);
  }
  const heads=new Uint32Array(W*rows);
  let fragments=new Float64Array(6144),next=0;
  const strip={start:0,end:0,add(i,z,sample,t){
    const pixel=i-strip.start*W;
    if(next===fragments.length){
      const larger=new Float64Array(next*2);
      larger.set(fragments);
      fragments=larger;
    }
    // Each entry stores the next offset, reciprocal depth, transparency and RGB.
    let prev=0,at=heads[pixel];
    while(at&&fragments[at+1]<=z){prev=at;at=fragments[at]}
    if(prev)fragments[prev]=next;else heads[pixel]=next;
    fragments[next]=at;fragments[next+1]=z;fragments[next+2]=t;
    for(let k=0;k<3;k++)fragments[next+3+k]=sample[k];
    next+=6;
  }};
  strips.forEach((batch,index)=>{
    strip.start=index*rows;
    strip.end=Math.min(H,strip.start+rows);
    heads.fill(0);next=6;
    for(const g of batch)
      fillTriangle(...g.vertices,g.fc,g.id,W,H,color,depth,ids,g.shade,g.attrs,false,g.t,strip);
    for(let p=0;p<(strip.end-strip.start)*W;p++){
      const i=(strip.start*W+p)*3;
      for(let j=heads[p];j;j=fragments[j]){
        const t=fragments[j+2];
        for(let k=0;k<3;k++)color[i+k]=fragments[j+3+k]*(1-t)+color[i+k]*t;
      }
    }
  });
}

// shade(attr) -> [r,g,b]: attr = the perspective-correct mix of the three vertex values in wv
function fillTriangle(a, b, c, rgb, id, W, H, color, depth, ids, shade, wv, additive,transparency=0,strip=null) {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-12) return;
  const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), maxX = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const minY = Math.max(strip?.start??0, Math.floor(Math.min(a[1], b[1], c[1]))), maxY = Math.min((strip?.end??H) - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  const ia = 1 / a[2], ib = 1 / b[2], ic = 1 / c[2];
  const inv = 1 / area;
  const topLeft=(p,q)=>p[1]===q[1]?p[0]<q[0]:p[1]<q[1];
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) * inv;
      const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) * inv;
      const w2 = 1 - w0 - w1;
      if(transparency){
        // Exactly one triangle owns a shared edge when depth writes are off.
        if(w0 < -1e-10||w1 < -1e-10||w2 < -1e-10||
          (w0<=1e-10&&topLeft(b,c))||(w1<=1e-10&&topLeft(c,a))||(w2<=1e-10&&topLeft(a,b)))continue;
      }else if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const z = w0 * ia + w1 * ib + w2 * ic;
      const i = y * W + x;
      if (z <= depth[i]) continue;
      // Additive particles are submitted after solid geometry and do not write depth.
      if (additive) {
        for (let k=0; k<3; k++) color[3*i+k] = Math.min(255,color[3*i+k]+rgb[k]*additive);
        ids[i] = id;
        continue;
      }
      let sample=rgb;
      if (shade) {
        // perspective-correct barycentrics -> the world point of this pixel
        const q0 = (w0 * ia) / z, q1 = (w1 * ib) / z, q2 = (w2 * ic) / z;
        sample = shade(wv[0].map((_, k) => q0 * wv[0][k] + q1 * wv[1][k] + q2 * wv[2][k]));
      }
      if(transparency){
        strip.add(i,z,sample,transparency);
        continue;
      }
      depth[i]=z;ids[i]=id;
      color[i*3]=sample[0];color[i*3+1]=sample[1];color[i*3+2]=sample[2];
    }
  }
}

export function render(boxes, view, opts) {
  const { width, height, rgba } = renderRGBA(boxes, view, opts);
  return encodePNG(width, height, rgba);
}

// ---- PNG reading (for the sheet) ------------------------------------------------------------
export function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("decodePNG: not a PNG");
  let width = 0, height = 0, type = 0;
  const idat = [];
  for (let o = 8; o < buf.length;) {
    const len = buf.readUInt32BE(o);
    const kind = buf.toString("latin1", o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    if (kind === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (data[8] !== 8 || (data[9] !== 6 && data[9] !== 2) || data[12] !== 0) throw new Error("decodePNG: only 8-bit RGB/RGBA, not interlaced");
      type = data[9];
    } else if (kind === "IDAT") idat.push(data);
    o += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? px[y * stride + i - bpp] : 0;
      const up = y > 0 ? px[(y - 1) * stride + i] : 0;
      const ul = y > 0 && i >= bpp ? px[(y - 1) * stride + i - bpp] : 0;
      let v = line[i];
      if (filter === 1) v += left;
      else if (filter === 2) v += up;
      else if (filter === 3) v += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - ul, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
        v += pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
      }
      px[y * stride + i] = v & 255;
    }
  }
  if (bpp === 4) return { width, height, rgba: px };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) { rgba.set(px.subarray(i * 3, i * 3 + 3), i * 4); rgba[i * 4 + 3] = 255; }
  return { width, height, rgba };
}

// ---- 5x7 font: digits, Latin letters (lower case is drawn as upper case) and . _ - : / ( ) , % + = x
const GLYPHS = {
  A: "01110 10001 10001 11111 10001 10001 10001", B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01110 10001 10000 10000 10000 10001 01110", D: "11100 10010 10001 10001 10001 10010 11100",
  E: "11111 10000 10000 11110 10000 10000 11111", F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01110 10001 10000 10111 10001 10001 01111", H: "10001 10001 10001 11111 10001 10001 10001",
  I: "01110 00100 00100 00100 00100 00100 01110", J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001", L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001", N: "10001 10001 11001 10101 10011 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110", P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101", R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110", T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110", V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010", X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 10001 01010 00100 00100 00100", Z: "11111 00001 00010 00100 01000 10000 11111",
  0: "01110 10001 10011 10101 11001 10001 01110", 1: "00100 01100 00100 00100 00100 00100 01110",
  2: "01110 10001 00001 00010 00100 01000 11111", 3: "11111 00010 00100 00010 00001 10001 01110",
  4: "00010 00110 01010 10010 11111 00010 00010", 5: "11111 10000 11110 00001 00001 10001 01110",
  6: "00110 01000 10000 11110 10001 10001 01110", 7: "11111 00001 00010 00100 01000 01000 01000",
  8: "01110 10001 10001 01110 10001 10001 01110", 9: "01110 10001 10001 01111 00001 00010 01100",
  ".": "00000 00000 00000 00000 00000 01100 01100", _: "00000 00000 00000 00000 00000 00000 11111",
  "-": "00000 00000 00000 11111 00000 00000 00000", ":": "00000 01100 01100 00000 01100 01100 00000",
  "/": "00000 00001 00010 00100 01000 10000 00000", "(": "00010 00100 01000 01000 01000 00100 00010",
  ")": "01000 00100 00010 00010 00010 00100 01000", ",": "00000 00000 00000 00000 01100 00100 01000",
  "%": "11000 11001 00010 00100 01000 10011 00011", "+": "00000 00100 00100 11111 00100 00100 00000",
  "=": "00000 00000 11111 00000 11111 00000 00000", " ": "00000 00000 00000 00000 00000 00000 00000",
  "?": "01110 10001 00001 00010 00100 00000 00100",
};
const glyph = (ch) => GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS["?"];
export const textWidth = (text, scale = 1) => (text.length ? text.length * 6 - 1 : 0) * scale;

export function drawText(img, x, y, text, rgb = [40, 42, 48], scale = 1, maxWidth = Infinity) {
  let cx = x;
  for (const ch of String(text)) {
    if (cx + 5 * scale - x > maxWidth) break;
    const rows = glyph(ch).split(" ");
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) {
      if (rows[r][c] !== "1") continue;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const px = cx + c * scale + dx, py = y + r * scale + dy;
        if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
        img.rgba.set([...rgb, 255], (py * img.width + px) * 4);
      }
    }
    cx += 6 * scale;
  }
}

// ---- contact sheet ---------------------------------------------------------------------------
// images[row][col] = { png, label }; cell = { width, height } of each picture (smaller ones are centred).
// opts.columns: labels over the columns; opts.rows: a label band over each row; opts.title: the top line.
export function sheet(images, cell, { columns = [], rows = [], title = "" } = {}) {
  const S = 2, LINE = 7 * S, GAP = 6, PAD = 10;
  const nCols = Math.max(0, ...images.map((r) => r.length), columns.length);
  const anyCellLabel = images.some((r) => r.some((im) => im?.label));
  const cellH = cell.height + (anyCellLabel ? LINE + 6 : 0);
  const titleH = title ? LINE + 10 : 0;
  const headH = columns.length ? LINE + 8 : 0;
  const rowBand = rows.length ? LINE + 10 : 0;
  const width = PAD * 2 + nCols * cell.width + Math.max(0, nCols - 1) * GAP;
  const height = PAD * 2 + titleH + headH + images.length * (rowBand + cellH) + Math.max(0, images.length - 1) * GAP;
  const img = { width, height, rgba: new Uint8Array(width * height * 4).fill(255) };
  const colX = (c) => PAD + c * (cell.width + GAP);
  let y = PAD;
  if (title) { drawText(img, PAD, y, title, [20, 20, 24], S, width - PAD * 2); y += titleH; }
  if (columns.length) {
    columns.forEach((label, c) => drawText(img, colX(c) + Math.max(0, (cell.width - textWidth(label, S)) >> 1), y, label, [70, 74, 84], S, cell.width));
    y += headH;
  }
  images.forEach((row, r) => {
    if (rows.length) {
      for (let x = PAD; x < width - PAD; x++) img.rgba.set([200, 204, 212, 255], ((y + rowBand - 4) * width + x) * 4);
      drawText(img, PAD, y + 2, rows[r] ?? "", [20, 20, 24], S, width - PAD * 2);
      y += rowBand;
    }
    row.forEach((im, c) => {
      if (!im?.png) return;
      const pic = decodePNG(im.png);
      const ox = colX(c) + Math.max(0, (cell.width - pic.width) >> 1), oy = y + Math.max(0, (cell.height - pic.height) >> 1);
      for (let py = 0; py < Math.min(pic.height, cell.height); py++) {
        const from = py * pic.width * 4;
        img.rgba.set(pic.rgba.subarray(from, from + Math.min(pic.width, cell.width) * 4), ((oy + py) * width + ox) * 4);
      }
      if (im.label) drawText(img, colX(c), y + cell.height + 4, im.label, [70, 74, 84], S, cell.width);
    });
    y += cellH + GAP;
  });
  return encodePNG(width, height, img.rgba);
}
