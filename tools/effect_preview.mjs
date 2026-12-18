import { spawn } from "node:child_process";
import { mkdirSync,writeFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { configOf } from "./config.mjs";
import { loadEffects } from "./effects.mjs";
import { loadCatalog } from "./catalog.mjs";
import { ffmpegArgs } from "./art_video.mjs";
import { movingBoxes,poseTransform } from "./orbit.mjs";
import { groupPivot,mulCF,translation } from "./pose.mjs";
import { studioFrame } from "./studio.mjs";
import { buildMesh } from "./scene.mjs";
import { viewFor } from "./art_preview.mjs";
import { camera,boxCorners } from "./voxel_render.mjs";
import { encodePNG } from "./png.mjs";

export function triangles(frame,origin,scale) {
  const effects = [];
  if (!frame) return effects;
  for (let i=0;i<frame.rgba.length;i++) {
    const value = frame.rgba[i], additive = (value&255)/255;
    if (!additive) continue;
    const p = [0,3,6].map(j=>origin.map((v,k)=>v+frame.xyz[9*i+j+k]*(k===2?-1:1)/scale));
    effects.push({ p,n:[0,1,0],color:"#"+(value>>>8).toString(16).padStart(6,"0"),neon:true,additive });
  }
  return effects;
}

export function ribbon(trail,t,duration,point,scale) {
  const edges = [];
  if (!trail) return edges;
  const start = Math.max(trail.start*duration,t-trail.seconds);
  const end = Math.min(t,trail.end*duration);
  if (end<=start) return edges;
  const color = "#"+trail.color.toString(16).padStart(6,"0");
  let previous;
  for (let i=0;i<=24;i++) {
    const time = start+(end-start)*i/24;
    const fade = 1-(t-time)/trail.seconds;
    const p = point(time);
    const side = sign => p.map((v,k)=>k===1?v+sign*fade*trail.width/(2*scale):v);
    const pair = [side(-1),side(1)];
    if (previous) edges.push({p:[...previous,pair[1],pair[0]],n:[0,1,0],color,neon:true,additive:fade});
    previous = pair;
  }
  return edges;
}

export function preview(id,cfgOrPath,auraId) {
  const cfg = configOf(cfgOrPath), fx = loadEffects(cfg).build(id), cue = fx.cue;
  const fail = why=>{ throw new Error(cfg.paths.effects+": "+id+": "+why); };
  if (!cue) fail("preview needs a cue");
  const scene = loadCatalog(cfg).build(cue.scene);
  const clip = scene.clips?.find(c=>c.name===cue.clip);
  if (!clip || !Object.hasOwn(scene.groups,cue.group)) fail("unknown clip or group "+cue.clip+" / "+cue.group);
  scene.motion = clip.motion;
  const duration = clip.motion[0].times.at(-1), at = duration*cue.phase;
  const scale = cfg.unityUnitsPerStud;
  const local = groupPivot(scene.groups[cue.group],scene.grid).map((v,k)=>v+cue.offset[k]*(k===2?-1:1)/scale);
  const point = time => mulCF(poseTransform(scene,time)(cue.group),translation(...local)).slice(0,3);
  const origin = fx.loop ? [0,0,0] : point(at);
  const aura = auraId ? loadEffects(cfg).build(auraId) : null;
  if (aura && (!aura.loop || fx.loop)) fail("overlay requires one burst and one aura");
  const mesh = buildMesh(scene);
  if (!mesh.maps) fail("preview needs a model with a surface finish");
  const bounds = [...scene.restBoxes];
  for(let i=0;i<32;i++)bounds.push(...movingBoxes(scene,duration*i/32));
  const bodyCount=bounds.length;

  for (const frame of fx.frames) {
    const lo = [...origin], hi = [...origin];
    for (const {p} of triangles(frame,origin,scale)) for (const point of p){
      for (let k=0;k<3;k++) { lo[k]=Math.min(lo[k],point[k]); hi[k]=Math.max(hi[k],point[k]); }
    }
    bounds.push({cf:translation(...lo.map((v,k)=>(v+hi[k])/2)),size:hi.map((v,k)=>v-lo[k])});
  }
  const view = viewFor(bounds,"34");

  const cam=camera(view,2,2);
  let extent=0;
  function include(p){
    const [x,y]=cam.project(p);
    extent=Math.max(extent,Math.abs(x-1),Math.abs(y-1));
  }
  for(const box of bounds.slice(0,bodyCount))for(const p of boxCorners(box))include(p);
  for(const f of fx.frames)for(const tri of triangles(f,origin,scale))for(const p of tri.p)include(p);
  view.fov=360/Math.PI*Math.atan(extent/(cam.focal*.90));
  function frame(t) {
    const boxes = movingBoxes(scene,fx.loop ? t : Math.min(t,duration));
    const effects = triangles(fx.frames[Math.floor((t-at)*fx.fps+1e-8)],origin,scale);
    effects.push(...ribbon(fx.trail,t,duration,point,scale));
    if (aura) effects.push(...triangles(aura.frames[Math.floor(t*aura.fps)%aura.frames.length],[0,0,0],scale));
    return studioFrame(mesh,scene.restBoxes,boxes,view,{width:720,height:720,edges:false,
      shadow:false,background:"#141D30",effects});
  }
  const impact=at+(fx.warningFrames??0)/fx.fps;
  return {frame,at,impact,scene,mesh,view,point,duration,seconds:fx.loop ? fx.frames.length/fx.fps : Math.max(duration,at+fx.frames.length/fx.fps)};
}

async function exportPreview(id,still,auraId,cfgOrPath) {
  const cfg = configOf(cfgOrPath), dir = cfg.paths.export+"/effects";
  const {frame,seconds,at,impact} = preview(id,cfg,auraId);
  const name = auraId ? id+"-"+auraId : id;
  mkdirSync(dir,{recursive:true});
  if(impact>at){
    const warning=frame(at+.7*(impact-at));
    writeFileSync(dir+"/"+name+"-warning.png",encodePNG(warning.width,warning.height,warning.rgba));
  }
  const sample = frame(impact+0.15);
  writeFileSync(dir+"/"+name+".png",encodePNG(sample.width,sample.height,sample.rgba));
  if (still) return;
  const fps = 48;
  function* frames() {
    for(let i=0;i<Math.ceil(seconds*fps);i++) yield Buffer.from(frame(i/fps).rgba);
  }
  const ff = spawn("ffmpeg",ffmpegArgs(dir+"/"+name+".mp4",720,720,fps),{stdio:["pipe","ignore","pipe"]});
  let error = "";
  ff.stderr.on("data",chunk=>{error+=chunk;});
  const done = new Promise((ok,fail)=>{
    ff.on("error",fail);
    ff.on("close",code=>code===0?ok():fail(new Error(error)));
  });
  await Promise.all([done,pipeline(frames(),ff.stdin)]);
}
if (process.argv[1]?.endsWith("effect_preview.mjs"))
  exportPreview(process.argv[2],process.argv.includes("--still"),
    process.argv.includes("--aura") ? process.argv[process.argv.indexOf("--aura")+1] : undefined).catch(e=>{console.error(e.message);process.exitCode=1;});
