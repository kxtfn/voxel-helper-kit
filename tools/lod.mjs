import { configOf } from "./config.mjs";
const volume = a=>a.reduce((p,n)=>p*n,1);
const sameBasis = (a,b)=>a.cf.slice(3).every((v,k)=>v===b.cf[k+3]);

// Join neighbouring boxes in their own local axes, never across articulated joints.
// Limit both the per-merge empty space and the accumulated silhouette error.
function combine(a,b,fill) {
  const box=a.box, other=b.box;
  if (box.group!==other.group || box.shape || other.shape || box.material!==other.material ||
      box.slot!==other.slot || box.finish?.opacity!==other.finish?.opacity || !sameBasis(box,other)) return;
  const delta=other.cf.slice(0,3).map((v,i)=>v-box.cf[i]);
  const local=delta.map((_,k)=>delta.reduce((d,v,j)=>d+v*box.cf[3+j*3+k],0));
  const size=[],offset=[];
  let touches=0;
  for(let i=0;i<3;i++){
    const r=box.size[i]/2,s=other.size[i]/2;
    // Both contact and fill tolerances must scale with the model.
    const gap=Math.abs(local[i])-r-s,epsilon=(r+s)*1e-8;
    if(gap>epsilon || (gap>=-epsilon && ++touches>1)) return;
    const lo=Math.min(-r,local[i]-s),hi=Math.max(r,local[i]+s);
    size.push(hi-lo);offset.push((lo+hi)/2);
  }
  const v=volume(size);
  const overlap=volume(local.map((d,i)=>Math.max(0,box.size[i]+other.size[i]-size[i])));
  const occupied=Math.max(a.mass,b.mass,a.mass+b.mass-overlap);
  if(occupied<v*(fill-1e-10)) return;
  const cf=box.cf.map((v,i)=>i<3?v+offset.reduce((d,x,k)=>d+x*box.cf[3+3*i+k],0):v);
  return {box:{...(a.mass>=b.mass?box:other),size,cf},mass:Math.min(v,occupied)};
}

export function distantScene(scene,cfgOrPath) {
  const cfg=configOf(cfgOrPath), settings=cfg.generation?.jobs?.[scene.id]?.lod;
  if(!settings)return null;
  const {fill,minVolume,screen}=settings;
  if(!(fill>0 && fill<=1 && Number.isFinite(fill)) || !Number.isFinite(minVolume) || minVolume<0 ||
    !Number.isFinite(screen) || Math.fround(screen)<=0 || Math.fround(screen)>=1)
    throw Error(cfg.file+": "+scene.id+": invalid lod fill, minVolume or screen");
  const groups=new Map();
  for(const box of scene.restBoxes) {
    if(!groups.has(box.group))groups.set(box.group,[]);
    const parts=groups.get(box.group);
    let next={box,mass:volume(box.size)};
    for(let i=parts.length-1;i>=0;i--){
      const merged=combine(parts[i],next,fill);
      if(merged){next=merged;parts.splice(i,1);}
    }
    parts.push(next);
  }
  const restBoxes=[],threshold=minVolume*(scene.grid??cfg.defaultGrid)**3;
  for(const parts of groups.values()){
    const largest=parts.reduce((a,b)=>a.mass>=b.mass?a:b);
    for(const p of parts)if(p===largest || p.box.material==="neon" || p.mass>=threshold)
      restBoxes.push(p.box.finish?.bevel ? {...p.box,finish:{...p.box.finish,bevel:0}} : p.box);
  }
  return {...scene,restBoxes,screen};
}
