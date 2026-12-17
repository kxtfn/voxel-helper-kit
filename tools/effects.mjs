import { auraGeometry } from "./aura.mjs";
import { configOf } from "./config.mjs";
import { readText, writeOrCheck } from "./files.mjs";

const tau = Math.PI * 2;
const add = (a,b) => a.map((v,k) => v+b[k]);
const mul = (a,s) => a.map(v => v*s);
const round = v => Math.round(v*100000)/100000;

// Pack triangles in Unity coordinates. The preview reads the exported frames back.
export function effect(id, spec, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const fail = msg => { throw new Error(cfg.paths.effects + ": " + id + ": " + msg); };
  const {seconds,fps,radius,seed,rings,sparks,shards,colors,cue} = spec ?? {};
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) fail("invalid effect name");
  if (![seconds,radius].every(n => Number.isFinite(n) && n>0) ||
      !Number.isInteger(fps) || fps<1 || !Number.isSafeInteger(seconds*fps) || seconds*fps<2)
    fail("expected positive radius, fps and duration with an integral frame count >= 2");
  if (![rings,sparks,shards].every(n => Number.isSafeInteger(n) && n>=0) ||
      !Number.isSafeInteger(seed) || !(rings+sparks+shards)) fail("invalid seed or particle counts");
  if (!Array.isArray(colors) || colors.length!==3 || colors.some(c => !/^#[0-9a-f]{6}$/i.test(c)))
    fail("expected three #RRGGBB colors");
  if (cue !== undefined && (!cue || ![cue.scene,cue.clip,cue.group].every(n => typeof n==="string" && n) ||
      !Number.isFinite(cue.phase) || cue.phase<0 || cue.phase>=1 ||
      !Array.isArray(cue.offset) || cue.offset.length!==3 || !cue.offset.every(Number.isFinite)))
    fail("invalid cue scene, clip, group, phase or offset");
  const aura = spec.kind==="aura";
  if (spec.kind!==undefined && !aura && spec.kind!=="burst") fail("unknown effect kind");
  if (aura && (!Number.isFinite(spec.height) || spec.height<=0)) fail("expected positive aura height");
  const trail = spec.trail;
  if (trail !== undefined && (!cue || aura || !trail || ![trail.start,trail.end,trail.width,trail.seconds].every(Number.isFinite) ||
      trail.start<0 || trail.start>=trail.end || trail.end>1 || trail.width<=0 || trail.seconds<=0))
    fail("expected a burst cue, trail interval within [0,1], positive width and seconds");
  const unit = cfg.defaultGrid * cfg.unityUnitsPerStud;
  const count = seconds*fps;
  // Bound allocation before expanding editable JSON to per-frame triangles.
  if ((96*rings+2*sparks+(aura ? 10 : 4)*shards+(aura && rings ? 24 : 0))*count > 1_000_000)
    fail("too many triangles across frames, reduce frame count or particles");
  const palette = colors.map(c => parseInt(c.slice(1),16));
  const frames = Array.from({length:count},(_,i) => {
    const t = i/count;
    let state = seed >>> 0;
    const random = () => (state = (Math.imul(state,1664525)+1013904223)>>>0)/4294967296;
    const xyz = [], rgba = [];
    function tri(a,b,c,col,alpha) {
      if (alpha<=0) return;
      for (const [x,y,z] of [a,b,c]) xyz.push(...[x,y,-z].map(v => round(v*radius*unit)));
      rgba.push(palette[col]*256 + Math.round(255*Math.min(1,alpha)) | 0);
    }
    function quad(a,b,c,d,col,alpha) {
      tri(a,b,c,col,alpha);
      tri(a,c,d,col,alpha);
    }
    if (aura) {
      auraGeometry(spec,t,quad,random);
      return {xyz,rgba};
    }
    for (let j=0;j<rings;j++) {
      const delay = j*Math.min(0.055,0.5/rings);
      const u = (t-delay)/(1-delay);
      if (t<delay) continue;
      const r = (0.12+0.88*(1-(1-u)**3))*(1-Math.min(0.09,0.75/rings)*j);
      const w = (0.05/(1+j))*(1-u);
      const point = (angle,d) => {
        const a = d*Math.cos(angle), b = d*Math.sin(angle);
        return j%2 ? [a,b,-u*0.42] : [a,b*0.14-j*0.05,b*0.84];
      };
      for (let k=0;k<48;k++) {
        const a = tau*k/48+t*(j+1), b = a+tau/48*(j ? 0.79 : 1);
        quad(point(a,r),point(b,r),point(b,r-w),point(a,r-w),j%2,(1-u)**1.6);
      }
    }
    for (let j=0;j<sparks+shards;j++) {
      const gem = j>=sparks, a = random()*tau, z = random()*1.7-1;
      const d = [Math.cos(a)*Math.sqrt(1-z*z),Math.sin(a)*Math.sqrt(1-z*z),z];
      const u = t/(0.55+random()*0.45);
      const speed = 0.48+0.72*random();
      const p = add(mul(d,(0.08+u*(2-u))*speed),[0,-0.43*u*u,-0.16*u]);
      const w = (gem ? 0.039 : 0.012)*(0.5+random())*(1-u);
      const edge = mul([-Math.sin(a),Math.cos(a),0],w);
      const col = j%5===0 ? 2 : j%2;
      if (u>=1) continue;
      const tip = add(p,mul(d,w*(gem?2:6)));
      const tail = add(p,mul(d,-w*(gem?1.5:15)));
      quad(tip,add(p,edge),tail,add(p,mul(edge,-1)),col,1-u*u);
      if (gem) {
        const side = [0,0,w];
        quad(tip,add(p,side),tail,add(p,mul(side,-1)),0,1-u);
      }
    }
    return {xyz,rgba};
  });
  return { schema:1,id,fps,frames,loop:aura || undefined,
    trail:trail && {...trail,width:trail.width*unit,color:palette[0]},
    cue:cue && {...cue,offset:cue.offset.map((v,k) => round(v*unit*(k===2?-1:1)))} };
}

export function loadEffects(cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  let entries;
  try { entries = JSON.parse(readText(cfg.paths.effects)); }
  catch(e) { throw new Error(cfg.paths.effects+": "+e.message); }
  if (!entries || typeof entries!=="object" || Array.isArray(entries))
    throw new Error(cfg.paths.effects+": expected effect dictionary");
  const ids = Object.keys(entries);
  if (!ids.length || new Set(ids.map(id=>id.toLowerCase())).size!==ids.length)
    throw new Error(cfg.paths.effects+": empty or duplicate effect names");
  return { ids, build:id => effect(id,Object.hasOwn(entries,id)?entries[id]:null,cfg) };
}

export function main(args,cfgOrPath) {
  const cfg = configOf(cfgOrPath), catalog = loadEffects(cfg);
  const ids = args.includes("--all") ? catalog.ids : args.filter(s => s!=="--check");
  if (!ids.length) throw new Error("Usage: node tools/effects.mjs <id ... | --all> [--check]");
  const files = {};
  for (const id of ids) {
    const fx = catalog.build(id);
    files[cfg.paths.export+"/effects/"+id+".vhkfx"] = JSON.stringify(fx)+"\n";
  }
  const check = args.includes("--check");
  const changed = writeOrCheck(files,check);
  if (check && changed.length) throw new Error("Out of date: "+changed.join(", "));
  console.log(Object.keys(files).join("\n"));
}
if (process.argv[1]?.endsWith("effects.mjs")) {
  try { main(process.argv.slice(2)); }
  catch(e) { console.error(e.message); process.exitCode = 1; }
}
