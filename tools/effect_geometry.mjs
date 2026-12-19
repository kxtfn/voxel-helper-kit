import { auraGeometry } from "./aura.mjs";
import { proceduralEffect } from "./effect_forms.mjs";
const tau = Math.PI * 2;
const add = (a,b) => a.map((v,k) => v+b[k]);
const mul = (a,s) => a.map(v => v*s);
const round = v => Math.round(v*100000)/100000;

// Keep the outer boundary fixed. A second ring travels outward as the wind-up ends.
function floorWarning(progress,tri,quad,arc,start) {
  const point=(a,r)=>[r*Math.cos(a),0,r*Math.sin(a)];
  const pulse=0.5-0.5*Math.cos(tau*progress*3);
  for(let k=0;k<48;k++){
    const a=start+arc*k/48,b=start+arc*(k+1)/48;
    tri([0,0,0],point(a,1),point(b,1),0,.085+.15*progress);
    quad(point(a,1),point(b,1),point(b,.966),point(a,.966),0,.8+.2*pulse);
    const r=.07+.89*progress;
    quad(point(a,r),point(b,r),point(b,r-.026),point(a,r-.026),1,.8);
    if(k%4===0){
      const m=a+arc/96,w=Math.min(.064,arc/96);
      tri(point(m-w,.92),point(m+w,.92),point(m,.8+.05*pulse),2,.5+.45*pulse);
    }
  }
}

// Pack triangles in Unity coordinates. The preview reads the exported frames back.
export function generateEffect(id, spec, cfg) {
  const fail = msg => { throw new Error(cfg.paths.effects + ": " + id + ": " + msg); };
  const {seconds,fps,radius,seed,rings,sparks,shards,colors,cue} = spec ?? {};
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) fail("invalid effect name");
  const count=Math.round(seconds*fps);
  if (![seconds,radius].every(n => Number.isFinite(n) && n>0) ||
      !Number.isSafeInteger(fps) || fps<1 || fps>2147483647 || !Number.isSafeInteger(count) || count<2 ||
      Math.abs(count-seconds*fps)>Number.EPSILON*count)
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
  const warning=spec.kind==="telegraph";
  const procedural=["smoke","fire","lightning","ice"].includes(spec.kind);
  if (spec.kind!==undefined && !procedural && !aura && !warning && spec.kind!=="burst") fail("unknown effect kind");
  if(procedural&&(!sparks||!Number.isFinite(spec.height)||spec.height<=0||
    (spec.spread!==undefined&&(!Number.isFinite(spec.spread)||spec.spread<0||spec.spread>1))))
    fail("expected positive sparks and height, spread in [0,1]");
  const {arc=360,heading=0}=spec;
  if(!Number.isFinite(heading)||Math.abs(heading)>360||!Number.isFinite(arc)||arc<=0||arc>360||
     (!warning&&spec.arc!==undefined))fail("expected telegraph arc in (0,360] and heading in [-360,360]");
  const sweep=arc*Math.PI/180,start=sweep===tau?0:(heading-90-arc/2)*Math.PI/180;
  if (aura && (!Number.isFinite(spec.height) || spec.height<=0)) fail("expected positive aura height");
  const trail = spec.trail;
  if (trail !== undefined && (!cue || aura || !trail || ![trail.start,trail.end,trail.width,trail.seconds].every(Number.isFinite) ||
      trail.start<0 || trail.start>=trail.end || trail.end>1 || trail.width<=0 || trail.seconds<=0))
    fail("expected a burst cue, trail interval within [0,1], positive width and seconds");
  const unit = cfg.defaultGrid * cfg.unityUnitsPerStud;
  const {poolSize=0,maxLights=0}=cfg.generation?.vfx??{};
  if([poolSize,maxLights].some(v=>!Number.isInteger(v)||v<0||v>2147483647))
    fail("generation.vfx.poolSize and maxLights must be non-negative integers");
  if(spec.light!==undefined&&(!spec.light||![spec.light.range,spec.light.intensity].every(n=>Number.isFinite(n)&&n>0)))
    fail("expected positive light range and intensity");
  const warningFrames=warning?spec.warningFrames:0;
  if (warning && (!cue || trail!==undefined || !rings || !Number.isInteger(warningFrames) ||
      warningFrames<2 || warningFrames>count-2))
    fail("telegraph needs a cue, rings, no trail, and warningFrames leaving at least two frames per stage");
  if (!warning && spec.warningFrames!==undefined) fail("warningFrames requires kind telegraph");
  // Bound allocation before expanding editable JSON to per-frame triangles.
  const perFrame=procedural?sparks*(spec.kind==="lightning"?27:5):
    96*rings+2*sparks+(aura ? 10 : 4)*shards+(aura && rings ? 24 : 0);
  if (perFrame*(count-warningFrames)
      +252*warningFrames > 1_000_000)
    fail("too many triangles across frames, reduce frame count or particles");
  const palette = colors.map(c => parseInt(c.slice(1),16));
  const frames = Array.from({length:count},(_,i) => {
    const t = (i-warningFrames)/(count-warningFrames);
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
    if (i<warningFrames) {
      floorWarning(i/(warningFrames-1),tri,quad,sweep,start);
      return {xyz,rgba};
    }
    if (aura) {
      auraGeometry(spec,t,quad,random);
      return {xyz,rgba};
    }
    if(procedural){
      proceduralEffect(spec,t,tri,quad,random);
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
        if(warning)return [a,0,b];
        return j%2 ? [a,b,-u*0.42] : [a,b*0.14-j*0.05,b*0.84];
      };
      for (let k=0;k<48;k++) {
        const a = sweep*k/48+(arc===360?t*(j+1):start), b = a+sweep/48*(j ? 0.79 : 1);
        quad(point(a,r),point(b,r),point(b,r-w),point(a,r-w),j%2,(1-u)**1.6);
      }
    }
    for (let j=0;j<sparks+shards;j++) {
      const gem = j>=sparks, a = random()*tau, z = random()*1.7-1;
      const d = [Math.cos(a)*Math.sqrt(1-z*z),Math.sin(a)*Math.sqrt(1-z*z),z];
      if(arc<360){
        const theta=start+sweep*a/tau;
        d[0]=Math.cos(theta)*Math.sqrt(1-z*z);
        d[1]=Math.abs(z);d[2]=Math.sin(theta)*Math.sqrt(1-z*z);
      }
      if(warning)d[1]=Math.abs(d[1]);
      const u = t/(0.55+random()*0.45);
      const speed = (0.48+0.72*random())*(warning ? .72 : 1);
      const p = add(mul(d,(0.08+u*(2-u))*speed),[0,-0.43*u*u,arc===360?-0.16*u:0]);
      if(warning)p[1]=Math.max(.02,p[1]);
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
    alphaBlend:spec.kind==="smoke"||undefined,
    poolSize:!aura&&poolSize||undefined,
    light:spec.light&&{range:round(spec.light.range*unit),intensity:spec.light.intensity,color:palette[0],maxLights},
    warningFrames:warningFrames || undefined,
    trail:trail && {...trail,width:trail.width*unit,color:palette[0]},
    cue:cue && {...cue,offset:cue.offset.map((v,k) => round(v*unit*(k===2?-1:1)))} };
}

