import { existsSync } from "node:fs";
import { configOf } from "./config.mjs";
import { readText, writeOrCheck } from "./files.mjs";
import { ribbon, triangles } from "./effect_preview.mjs";
import { generateEffect } from "./effect_geometry.mjs";
import { loadCatalog } from "./catalog.mjs";
import { buildMesh } from "./scene.mjs";
import { viewFor } from "./art_preview.mjs";
import { poseFunctions, poseTransform } from "./orbit.mjs";
import { groupParent, groupPivot, mulCF, translation, eulerZYX, IDENTITY } from "./pose.mjs";
import { camera } from "./voxel_render.mjs";

// Only motion varies between clips of the same assembly.
export function editorMesh(scene,mesh){
  const groups=Object.fromEntries(Object.keys(scene.groups).map(name=>[name,{
    pivot:groupPivot(scene.groups[name],scene.grid),parent:groupParent(scene,name)??"Root"
  }]));
  const {width,height}=mesh.atlas;
  return {groups,width,height,texture:Buffer.from(mesh.maps?.studio??mesh.atlas.rgba).toString("base64"),
    faces:mesh.faces.map(({world,uv,group})=>({world,uv,group}))};
}

// The depth and group buffers are shared by the additive pass and surface picking.
export function effectStage(ctx,size,mesh,item,grid){
  const scene={groups:mesh.groups,motion:item.motion,grid:1};
  const texture=Uint8Array.from(atob(mesh.texture),c=>c.charCodeAt(0));
  const image=ctx.createImageData(size,size),pixels=image.data;
  const depth=new Float32Array(size*size),owners=new Int32Array(depth.length);
  const delta=item.camera.eye.map((v,k)=>v-item.target[k]),radius=Math.hypot(...delta);
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const transform=(m,p)=>[0,1,2].map(i=>m[i]+m[3+i*3]*p[0]+m[4+i*3]*p[1]+m[5+i*3]*p[2]);
  let cam,world;
  function rotate(yaw,pitch,zoom){
    const yawAngle=Math.atan2(delta[0],-delta[2])+yaw;
    const angle=Math.max(-1.56,Math.min(1.56,Math.asin(delta[1]/radius)+pitch));
    const s=Math.sin(yawAngle),c=Math.cos(yawAngle),h=Math.cos(angle),v=Math.sin(angle);
    const f=[-s*h,-v,c*h],r=[-c,0,-s],u=[-s*v,h,c*v];
    cam={eye:item.target.map((x,k)=>x-radius*f[k]),r,u,f,focal:item.camera.focal*zoom};
  }
  rotate(0,0,1);
  function project(p){
    const d=p.map((v,k)=>v-cam.eye[k]),w=1/dot(d,cam.f);
    return [size/2+cam.focal*w*dot(d,cam.r),size/2-cam.focal*w*dot(d,cam.u),w];
  }
  function triangle(a,b,c,index,color){
    if(a[2]<=0||b[2]<=0||c[2]<=0)return;
    const x1=b[0]-a[0],x2=c[0]-a[0],y1=b[1]-a[1],y2=c[1]-a[1];
    const det=x1*y2-x2*y1;
    if(Math.abs(det)<1e-8)return;
    const left=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0]))),right=Math.min(size,Math.ceil(Math.max(a[0],b[0],c[0])));
    const top=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1]))),bottom=Math.min(size,Math.ceil(Math.max(a[1],b[1],c[1])));
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
      const dx=x+.5-a[0],dy=y+.5-a[1];
      const u=(dx*y2-dy*x2)/det,v=(dy*x1-dx*y1)/det,t=1-u-v;
      if(u<0||v<0||t<0)continue;
      const j=y*size+x,o=j*4,l=t*a[2],m=u*b[2],n=v*c[2],w=l+m+n;
      if(w<depth[j])continue;
      if(color){
        pixels[o]=pixels[o]*color[3]+color[0];
        pixels[o+1]=pixels[o+1]*color[3]+color[1];
        pixels[o+2]=pixels[o+2]*color[3]+color[2];
      }else{
        const tx=Math.min(mesh.width-1,Math.max(0,Math.floor(mesh.width*(l*a[3]+m*b[3]+n*c[3])/w)));
        const ty=Math.min(mesh.height-1,Math.max(0,Math.floor(mesh.height*(l*a[4]+m*b[4]+n*c[4])/w)));
        const k=4*(ty*mesh.width+tx);
        depth[j]=w;owners[j]=index;
        pixels[o]=texture[k];pixels[o+1]=texture[k+1];pixels[o+2]=texture[k+2];
      }
    }
  }
  function render(time,faces,alphaBlend=false){
    world=poseTransform(scene,time);depth.fill(0);owners.fill(-1);
    for(let i=0;i<pixels.length;i+=4){pixels[i]=20;pixels[i+1]=29;pixels[i+2]=48;pixels[i+3]=255}
    for(let index=0;index<mesh.faces.length;index++){
      const face=mesh.faces[index],matrix=world(face.group);
      const p=face.world.map((v,i)=>[...project(transform(matrix,v)),...face.uv[i]]);
      for(let i=2;i<p.length;i++)triangle(p[0],p[i-1],p[i],index);
    }
    for(const face of faces){
      const p=face.p.map(project),rgb=parseInt(face.color.slice(1),16);
      const color=[16,8,0].map(shift=>((rgb>>shift)&255)*face.additive);
      color.push(alphaBlend?1-face.additive:1);
      for(let i=2;i<p.length;i++)triangle(p[0],p[i-1],p[i],-1,color);
    }
    ctx.putImageData(image,0,0);
  }
  function pick(x,y){
    x=Math.floor(x);y=Math.floor(y);
    if(!world||x<0||y<0||x>=size||y>=size)return null;
    const j=y*size+x,face=mesh.faces[owners[j]];
    if(!face)return null;
    const group=face.group,m=world(group),pivot=mesh.groups[group].pivot;
    const dx=(x+.5-size/2)/cam.focal,dy=(size/2-y-.5)/cam.focal;
    const d=cam.eye.map((v,i)=>v+(cam.f[i]+cam.r[i]*dx+cam.u[i]*dy)/depth[j]-m[i]);
    // The inverse of the joint rotation is its transpose.
    const offset=pivot.map((v,i)=>Number(((d[0]*m[3+i]+d[1]*m[6+i]+d[2]*m[9+i]-v)/grid).toFixed(4)));
    return {group,offset};
  }
  function point(time,cue){
    const local=mesh.groups[cue.group].pivot.map((v,i)=>v+cue.offset[i]*grid);
    return transform(poseTransform(scene,time)(cue.group),local);
  }
  return {render,rotate,project,pick,point};
}

export function editorData(cfgOrPath){
  const cfg=configOf(cfgOrPath);
  let specs={};
  if(existsSync(cfg.paths.effects)){
    try{specs=JSON.parse(readText(cfg.paths.effects))}
    catch(e){throw Error(cfg.paths.effects+": "+e.message)}
  }
  if(!specs||typeof specs!=="object"||Array.isArray(specs))throw Error(cfg.paths.effects+": expected effect dictionary");
  const size=448,items=[],meshes=Object.create(null);
  const names=new Set(),extra=cfg.generation.vfx?.scenes??[];
  if(!Array.isArray(extra)||extra.some(id=>typeof id!=="string"||!id))
    throw Error(cfg.file+": generation.vfx.scenes must list animated scene IDs");
  let catalog;
  function include(id){
    if(meshes[id])return meshes[id];
    catalog??=loadCatalog(cfg);
    const scene=catalog.build(id);
    if(!scene.clips?.length)throw Error(cfg.paths.catalog+": "+id+": expected an animation set for VFX");
    const view=viewFor(scene.restBoxes,"34");
    view.fov*=1.35;
    return meshes[id]={...editorMesh(scene,buildMesh(scene)),target:view.target,camera:camera(view,size,size),
      clips:scene.clips.map(({name,motion})=>({name,motion}))};
  }
  extra.forEach(include);
  for(const [id,spec] of Object.entries(specs)){
    if(names.has(id.toLowerCase()))throw Error(cfg.paths.effects+": duplicate effect "+id);
    names.add(id.toLowerCase());
    generateEffect(id,spec,cfg);
    if(spec.cue){
      const {scene,clip,group}=spec.cue,mesh=include(scene);
      if(!mesh.clips.some(c=>c.name===clip)||!Object.hasOwn(mesh.groups,group))
        throw Error(cfg.paths.effects+": "+id+": unknown clip or joint "+clip+" / "+group);
    }
    items.push({id});
  }
  return {size,items,specs,meshes,cfg:{defaultGrid:cfg.defaultGrid,unityUnitsPerStud:cfg.unityUnitsPerStud,
    generation:{vfx:cfg.generation.vfx},paths:{effects:"effects.json"}}};
}

export function editorPage(data){
  const source=file=>readText(new URL(file,import.meta.url));
  const engine=["aura.mjs","effect_forms.mjs","effect_geometry.mjs"].map(file=>source(file)
    .replace(/^import .*$/gm,"").replaceAll("export function ","function ")).join("\n");
  const script=[engine,triangles,ribbon,mulCF,eulerZYX,...poseFunctions,effectStage,
    "const IDENTITY="+JSON.stringify(IDENTITY)+",translation="+translation.toString()+";",
    "const groupParent=(scene,name)=>scene.groups[name].parent==='Root'?null:scene.groups[name].parent,groupPivot=g=>g.pivot;"]
    .join("\n").replaceAll("\r\n","\n");
  return source("effect_editor.html").replace("/*ENGINE*/",()=>script)
    .replace("/*DATA*/",()=>JSON.stringify(data).replaceAll("<","\\u003c"));
}

export function editor(cfgOrPath,check=false){
  const cfg=configOf(cfgOrPath),file=cfg.paths.export+"/Effects.html";
  const changed=writeOrCheck({[file]:editorPage(editorData(cfg))},check);
  if(check&&changed.length)throw Error("Out of date: "+file);
  return file;
}
if(process.argv[1]?.endsWith("effect_editor.mjs")){
  try{console.log(editor(undefined,process.argv.includes("--check")))}
  catch(e){console.error(e.message);process.exitCode=1}
}
