import {poseTransform} from "./orbit.mjs";
import {boxCorners,visibleBoxes} from "./voxel_render.mjs";
import {IDENTITY} from "./pose.mjs";

const presets={iso:[45,28],front:[0,8],side:[90,8],back:[160,12]};
const degree=Math.PI/180, halfTan=Math.tan(25*degree);
const decimal=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function parseView(view){
  if(typeof view==="string"){
    if(Object.hasOwn(presets,view)){
      const [yaw,pitch]=presets[view];
      return {yaw,pitch,zoom:1};
    }
    const [mode,...args]=view.split(":");
    if(mode==="orbit"&&args.length===3&&args.every(v=>decimal.test(v)&&Number.isFinite(Number(v)))){
      const [yaw,pitch,zoom]=args.map(Number);
      if(Math.abs(pitch)<=89&&zoom>=.25&&zoom<=6)return {yaw,pitch,zoom};
    }
  }
  throw Error("desktop.mjs: expected iso, front, side, back or orbit:YAW:PITCH:ZOOM (pitch -89..89, zoom 0.25..6)");
}

// Sample independent of the playhead. Keep each group's actual corners once:
// enclosing rotated weapons in additional axis-aligned boxes overestimates size.
export function desktopBounds(scene){
  const groups=new Map();
  for(const box of visibleBoxes(scene.restBoxes)){
    if(box.finish?.opacity===0)continue;
    if(!groups.has(box.group))groups.set(box.group,[]);
    groups.get(box.group).push(...boxCorners(box));
  }
  if(!groups.size)return {target:[0,0,0],distance:1};
  const times=new Set([0]);
  if(scene.motion?.length){
    const end=scene.motion[0].times.at(-1);
    for(let i=1;i<=32;i++)times.add(end*i/32);
    for(const track of scene.motion)for(const t of track.times)times.add(t);
  }
  const poses=[],lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const t of times){
    const world=scene.motion?.length?poseTransform(scene,t):null;
    for(const [name,points] of groups){
      const m=world?world(name):IDENTITY;
      poses.push({m,points});
      for(const p of points){
        const x=m[0]+m[3]*p[0]+m[4]*p[1]+m[5]*p[2];
        const y=m[1]+m[6]*p[0]+m[7]*p[1]+m[8]*p[2];
        const z=m[2]+m[9]*p[0]+m[10]*p[1]+m[11]*p[2];
        lo[0]=Math.min(lo[0],x);hi[0]=Math.max(hi[0],x);
        lo[1]=Math.min(lo[1],y);hi[1]=Math.max(hi[1],y);
        lo[2]=Math.min(lo[2],z);hi[2]=Math.max(hi[2],z);
      }
    }
  }
  const target=lo.map((v,i)=>(v+hi[i])/2);
  let radius2=0;
  for(const {m,points} of poses){
    // Rigid rotations preserve distance. Invert once per group, not per vertex.
    const a=target[0]-m[0],b=target[1]-m[1],c=target[2]-m[2];
    const x=m[3]*a+m[6]*b+m[9]*c;
    const y=m[4]*a+m[7]*b+m[10]*c;
    const z=m[5]*a+m[8]*b+m[11]*c;
    for(const p of points){
      const dx=p[0]-x,dy=p[1]-y,dz=p[2]-z;
      radius2=Math.max(radius2,dx*dx+dy*dy+dz*dz);
    }
  }
  // A sphere keeps the distance fixed through a full orbit. Its projected
  // tangent leaves a small margin around the silhouette at default zoom.
  const distance=Math.max(.5,Math.sqrt(radius2)/Math.sin(Math.atan(halfTan*.9)));
  return {target,distance};
}

export function desktopCamera(boxes,view,bounds=desktopBounds({restBoxes:boxes})){
  const {yaw,pitch,zoom}=parseView(view);
  const {target,distance}=bounds;
  const az=(yaw%360)*degree,el=pitch*degree;
  const dir=[Math.cos(el)*Math.sin(az),Math.sin(el),-Math.cos(el)*Math.cos(az)];
  const eye=target.map((v,i)=>v+distance*dir[i]);
  return {eye,target,distance,fov:2*Math.atan(halfTan/zoom)/degree};
}
