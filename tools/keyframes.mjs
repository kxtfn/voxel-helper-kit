import { groundTrack } from "./orbit.mjs";

// One-percent keys, subdivided so even a 360-degree change never crosses
// the quaternion shortest-path boundary between neighbouring samples.
const samplesPerPercent = 4;
const steps = 100 * samplesPerPercent;
const axes = ["x","y","z"];
const validDuration=seconds=>Number.isFinite(seconds)&&Number.isFinite(Math.fround(seconds))&&Math.fround(seconds/steps)>0;

function retime(motion,seconds){
  const duration=motion[0].times.at(-1);
  if(seconds===duration)return;
  for(const t of motion)t.times=t.times.map(v=>v/duration*seconds);
}

// Embedded into the browser preview as well as used for export.
export function angleAt(keys,percent,interpolation,loop){
  if(percent<=0)return keys[0][1];
  const endAngle=loop?keys[0][1]:keys.at(-1)[1];
  if(percent>=100)return endAngle;
  const next=keys.findIndex(([p])=>p>=percent);
  const [start,a]=keys[next<0?keys.length-1:next-1];
  const end=next<0?100:keys[next][0];
  const b=end===100?endAngle:keys[next][1];
  if(percent===end)return b;
  const u=(percent-start)/(end-start);
  const t=interpolation==="linear"?u:u*u*(3-2*u);
  return a+(b-a)*t;
}

function originalTrack({group,direction,degrees},loop){
  const axis=direction.findIndex(n=>Math.abs(n)===1);
  const keys=[];
  // Source poses have twelve samples per interval. UI offsets are percentages.
  for(let i=0;i<degrees.length-1;i+=12){
    const percent=Math.round(100*i/(degrees.length-1));
    if(percent>=100||percent===keys.at(-1)?.[0])continue;
    keys.push([percent,degrees[i]*direction[axis]||0]);
  }
  if(!loop)keys.push([100,degrees.at(-1)*direction[axis]||0]);
  return {group,axis:axes[axis],keys,interpolation:"smooth"};
}

function rotation(track,seconds,loop,fail){
  const {group,axis,keys,interpolation}=track;
  const reject=why=>fail(group+": "+why);
  if(!axes.includes(axis))reject("expected axis x, y or z");
  if(!["linear","smooth"].includes(interpolation))reject("expected linear or smooth interpolation");
  if(!Array.isArray(keys)||!keys.length||keys.length>101)reject("expected 1..101 rotation keys");
  let prev=-1;
  for(const key of keys){
    if(!Array.isArray(key)||key.length!==2||!Number.isInteger(key[0])||
        key[0]<=prev||key[0]>100||!Number.isFinite(key[1])||Math.abs(key[1])>180)
      reject("expected increasing integer percentages 0..100 and angles in [-180,180]");
    prev=key[0];
  }
  if(keys[0][0]!==0)reject("first key must start at 0%");
  const times=[],degrees=[];
  for(let i=0;i<=steps;i++){
    times.push(seconds*(i/steps));
    degrees.push(angleAt(keys,i/samplesPerPercent,interpolation,loop));
  }
  return {group,direction:axes.map(k=>Number(k===axis)),times,degrees};
}

// Edit freshly assembled tracks before ground correction and reset channels.
// The original keys remain available to Studio without serializing them in assets.
export function animationEditor(edits,fail){
  const pending=new Map(),data=[];
  if(!Array.isArray(edits))fail("expected an array of animation edits");
  for(const edit of edits){
    if(typeof edit?.clip!=="string"||!edit.clip||pending.has(edit.clip)||!Array.isArray(edit.tracks))
      fail("invalid or duplicate animation edit "+edit?.clip);
    pending.set(edit.clip,edit);
  }
  function apply(frame,clip,loop,duration){
    const originalSeconds=duration??frame.motion[0].times.at(-1);
    const tracks=frame.motion.filter(t=>t.degrees).map(t=>originalTrack(t,loop));
    data.push({clip,seconds:originalSeconds,loop,tracks});
    const edit=pending.get(clip);
    if(!edit)return;
    pending.delete(clip);
    const reject=why=>fail(clip+": "+why);
    const seconds=edit.seconds===undefined?originalSeconds:edit.seconds;
    if(!validDuration(seconds))reject("invalid duration in seconds");
    if(frame.motion.length)retime(frame.motion,seconds);
    const changed=new Set();
    for(const track of edit.tracks){
      const group=track?.group;
      if(typeof group!=="string"||!Object.hasOwn(frame.groups,group)||changed.has(group))
        reject("unknown or duplicate joint "+group);
      changed.add(group);
      const index=frame.motion.findIndex(t=>t.group===group&&t.degrees);
      const next=rotation(track,seconds,loop,reject);
      if(index===-1)frame.motion.push(next);
      else frame.motion[index]=next;
    }
    return seconds;
  }
  function finish(){
    if(pending.size)fail("unknown animation clip "+pending.keys().next().value);
    return data;
  }
  return {apply,finish};
}

// Duplicate only raw catalog motion. Neither user edits nor a previously
// computed root-height correction should leak into an independent clip.
export function assembleClips(scene,originals,customClips,editor,fail){
  if(!Array.isArray(customClips))fail("expected an array of custom clips");
  const sources=new Map(originals.map(clip=>[clip.name,clip]));
  const names=new Set(sources.keys());
  const additions=customClips.map(spec=>{
    const {clip:name,seconds,loop,source}=spec??{};
    if(typeof name!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)||names.has(name))
      fail("invalid or duplicate custom clip "+name);
    names.add(name);
    if(!validDuration(seconds)||typeof loop!=="boolean")fail(name+": invalid duration or loop");
    if(source===undefined)return {name,seconds,loop,motion:[]};
    if(!sources.has(source))fail(name+": unknown source clip "+source);
    const original=sources.get(source),motion=structuredClone(original.motion);
    retime(motion,seconds);
    return {name,seconds,loop,motion,ground:original.ground};
  });
  const clips=[...originals,...additions].map(({name,seconds,loop,motion,ground})=>{
    const frame={...scene,motion};
    const duration=editor.apply(frame,name,loop,seconds)??seconds;
    if(!motion.length){
      // Both exporters require at least one channel, even for a rest pose.
      const group=Object.keys(scene.groups)[0];
      if(!group)fail(name+": no joint for neutral pose");
      motion.push({group,times:[0,duration],direction:[1,0,0],degrees:[0,0]});
    }
    if(!loop)for(const track of motion)track.holdEnd=true;
    if(ground)groundTrack(frame,ground,msg=>fail(name+": "+msg));
    return {name,loop,motion};
  });
  // Reset unused channels when switching between clips.
  const defaults=new Map(),channel=t=>t.group+(t.degrees?"/r":"/t");
  for(const clip of clips)for(const t of clip.motion)defaults.set(channel(t),t);
  for(const clip of clips){
    const present=new Set(clip.motion.map(channel));
    for(const [key,t] of defaults){
      if(present.has(key))continue;
      const times=[0,clip.motion[0].times.at(-1)];
      clip.motion.push({group:t.group,times,...(t.degrees?
        {direction:t.direction,degrees:[0,0]}:{deltas:[[0,0,0],[0,0,0]]})});
    }
  }
  scene.clips=clips;
  scene.motion=clips[0].motion;
  scene.clipName=clips[0].name;
}
