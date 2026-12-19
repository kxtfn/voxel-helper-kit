import { sweep } from "./sweep.mjs";
// Rasterize at voxel centres. Merge adjacent equal spans, keeping the surface stepped.
export const FORM_ARGS = Object.freeze({
  arch:["wall"],ring:["wall"],cloth:["sag","folds","bend"],plate:["bend"],horn:["bend"],bow:["bend"],sweep:["path"]
});
export const FORMS = Object.freeze(["octagon", "ellipsoid", "dome", "cylinder", "taper", ...Object.keys(FORM_ARGS)]);

export function expandForm(kind, block, options, fail) {
  const {wall,sag,folds,bend}=typeof options==="object"&&options?options:{wall:options};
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
  if(kind==="sweep")return sweep(block,options.path,fail);
  const parts = [];
  if(FORM_ARGS[kind]?.includes("bend")){
    if(!Number.isSafeInteger(bend)||Math.abs(bend)>4096)fail(block.name+": invalid bend");
    if(kind==="cloth"||kind==="plate"){
      if(width<3||width>65536)fail(block.name+": strip width must be 3..65536");
      if(kind==="cloth"&&(!Number.isSafeInteger(sag)||sag<0||sag>4096||
          !Number.isSafeInteger(folds)||folds<0||2*folds>=width))
        fail(block.name+": invalid sag or too many folds for width");
      // Join each neighbouring pair through a shared face, even on one-voxel sheets.
      function sample(i){
        const t=i/(width-1),arc=4*t*(1-t);
        const wave=kind==="plate"?arc:Math.sin(Math.PI*folds*t)**2;
        return [-Math.round((sag??0)*arc),Math.sign(bend)*Math.round(Math.abs(bend)*wave)];
      }
      for(let x=0;x<width;x++){
        const i=Math.min(x,width-1-x);
        const [y,z]=sample(i),[outerY,outerZ]=sample(Math.max(0,i-1));
        const dy=Math.max(0,outerY-y-height+1);
        const dz=Math.max(0,Math.abs(z-outerZ)-depth+1);
        const at=[block.at[0]+x,block.at[1]+y,block.at[2]+z-(outerZ<z?dz:0)];
        const size=[1,height+dy,depth+dz];
        const last=parts.at(-1);
        if(last&&[1,2].every(k=>last.at[k]===at[k]&&last.size[k]===size[k]))last.size[0]++;
        else parts.push({...block,at,size,name:block.name+"_"+(parts.length+1)});
      }
      return parts;
    }
  }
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
  if(kind==="horn"||kind==="bow"||kind==="octagon"){
    if(kind!=="octagon"&&height<3)fail(block.name+": curved profile needs at least 3 rows");
    const offsetAt=i=>{
      if(kind==="octagon")return 0;
      const t=i/(height-1);
      return Math.sign(bend)*Math.round(Math.abs(bend)*(kind==="horn"?t*t:4*t*(1-t)));
    };
    for(let y=0;y<height;y++){
      const i=kind==="bow"?Math.min(y,height-1-y):y;
      const offset=offsetAt(i);
      const next=offsetAt(kind==="horn"?Math.min(i+1,height-1):Math.max(0,i-1));
      const scale=kind==="horn"?1-y/(height-1):1;
      const w=1+Math.round((width-1)*scale),d=1+Math.round((depth-1)*scale);
      const x=Math.floor((width-w)/2)+Math.min(next,offset),z=Math.floor((depth-d)/2);
      const cut=Math.floor(Math.min(w,d)/4),run=w+Math.abs(offset-next);
      for(let i=0;i<cut;i++){
        const inset=cut-i;
        span(x+inset,y,z+i,run-2*inset,1);
        span(x+inset,y,z+d-1-i,run-2*inset,1);
      }
      span(x,y,z+cut,run,d-2*cut);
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
