import { configOf } from "./config.mjs";
import { poseTransform } from "./orbit.mjs";
import { mulCF } from "./pose.mjs";
import { shapeOf } from "./voxel_render.mjs";

const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

// Keep one representative for parallel edges or opposite face normals.
function geometry(box,index){
  const {v,faces}=shapeOf(box),edges=[],normals=[];
  function add(list,vector){
    const length=Math.hypot(...vector);
    if(!length)return;
    const axis=vector.map(x=>x/length);
    if(!list.some(a=>Math.abs(dot(a,axis))>1-1e-14))list.push(axis);
  }
  for(const {idx,n} of faces){
    add(normals,n);
    for(let i=0;i<idx.length;i++){
      const a=v[idx[i]],b=v[idx[(i+1)%idx.length]];
      add(edges,[b[0]-a[0],b[1]-a[1],b[2]-a[2]]);
    }
  }
  return {box,index,v,normals,edges};
}

function placed(shape,cf){
  const rotate=([x,y,z])=>[
    cf[3]*x+cf[4]*y+cf[5]*z,
    cf[6]*x+cf[7]*y+cf[8]*z,
    cf[9]*x+cf[10]*y+cf[11]*z
  ];
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  const vertices=shape.v.map(point=>{
    const p=rotate(point);
    for(let k=0;k<3;k++){
      p[k]+=cf[k];
      if(p[k]<lo[k])lo[k]=p[k];
      if(p[k]>hi[k])hi[k]=p[k];
    }
    return p;
  });
  return {shape,lo,hi,vertices,rotate,normals:null,edges:null};
}

// Separating axes for convex polyhedra include all edge cross-products.
// The shorter exit distance also handles one shape fully inside another.
function penetration(a,b,epsilon){
  for(const p of [a,b]){
    p.normals??=p.shape.normals.map(p.rotate);
    p.edges??=p.shape.edges.map(p.rotate);
  }
  let minimum=Infinity;
  function overlap(axis,length=1){
    let aMin=Infinity,aMax=-Infinity,bMin=Infinity,bMax=-Infinity;
    for(const p of a.vertices){
      const d=dot(p,axis);
      aMin=Math.min(aMin,d);aMax=Math.max(aMax,d);
    }
    for(const p of b.vertices){
      const d=dot(p,axis);
      bMin=Math.min(bMin,d);bMax=Math.max(bMax,d);
    }
    minimum=Math.min(minimum,(aMax-bMin)/length,(bMax-aMin)/length);
    return minimum>epsilon;
  }
  for(const axis of a.normals)if(!overlap(axis))return 0;
  for(const axis of b.normals)if(!overlap(axis))return 0;
  for(const u of a.edges)for(const v of b.edges){
    const axis=cross(u,v),length=Math.hypot(...axis);
    if(length>1e-12&&!overlap(axis,length))return 0;
  }
  return minimum;
}

function pairs(boxes,epsilon,skip,visit){
  boxes.sort((a,b)=>a.lo[0]-b.lo[0]);
  for(let i=0;i<boxes.length;i++){
    const a=boxes[i];
    for(let j=i+1;j<boxes.length;j++){
      const b=boxes[j];
      if(b.lo[0]>=a.hi[0]-epsilon)break;
      if(a.shape.box.group===b.shape.box.group||
         b.lo[1]>=a.hi[1]-epsilon||a.lo[1]>=b.hi[1]-epsilon||
         b.lo[2]>=a.hi[2]-epsilon||a.lo[2]>=b.hi[2]-epsilon)continue;
      const x=Math.min(a.shape.index,b.shape.index),y=Math.max(a.shape.index,b.shape.index);
      const key=x*boxes.length+y;
      if(skip.has(key))continue;
      const depth=penetration(a,b,epsilon);
      if(depth)visit(key,x,y,depth);
    }
  }
}

// Report only the deepest new penetration per pair per clip, in scene units.
// The exported samples include translation-only orbits and ground correction.
export function intersections(scene,animationData=[],cfgOrPath,parts=[]){
  const cfg=configOf(cfgOrPath),grid=scene.grid??cfg.defaultGrid;
  const epsilon=grid*1e-8,results=[],rest=new Set();
  const clips=scene.clips??(scene.motion?.length?
    [{name:scene.clipName??"Orbit",motion:scene.motion,loop:true}]:[]);
  if(!clips.length||new Set(scene.restBoxes.map(b=>b.group)).size<2)return [];
  const shapes=scene.restBoxes.map(geometry);
  pairs(shapes.map(s=>placed(s,s.box.cf)),epsilon,rest,key=>rest.add(key));
  const label=(box,i)=>parts[box.pick?.part]?.name??box.name??"#"+(i+1);
  for(const {name,motion,loop} of clips){
    const duration=motion[0].times.at(-1),times=new Set(),hits=new Map();
    for(const t of motion)for(const s of t.times)times.add(s);
    for(const t of animationData.find(c=>c.clip===name)?.tracks??[])
      for(const [p] of t.keys)times.add(duration*(p/100));
    if(loop)times.delete(duration);
    const frame={...scene,grid,motion:loop?motion:motion.map(t=>({...t,holdEnd:true}))};
    for(const seconds of [...times].sort((a,b)=>a-b)){
      const world=poseTransform(frame,seconds);
      const posed=shapes.map(s=>placed(s,mulCF(world(s.box.group),s.box.cf)));
      pairs(posed,epsilon,rest,(key,x,y,depth)=>{
        if((hits.get(key)?.depth??0)+epsilon>=depth)return;
        const a=shapes[x].box,b=shapes[y].box;
        hits.set(key,{clip:name,percent:100*(seconds/duration),seconds,depth,
          groupA:a.group,blockA:label(a,x),groupB:b.group,blockB:label(b,y),
          ...(a.pick?{partA:a.pick.part}:{}),...(b.pick?{partB:b.pick.part}:{})});
      });
    }
    for(const hit of hits.values())results.push(hit);
  }
  return results.sort((a,b)=>b.depth-a.depth);
}
