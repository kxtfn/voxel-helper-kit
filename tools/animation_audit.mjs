import { configOf } from "./config.mjs";

// Read the packed float channels written by bb2glb without decoding textures or meshes.
function samples(data,bin,index,type,width,fail){
  const a=data.accessors?.[index],view=data.bufferViews?.[a?.bufferView];
  if(!a||a.componentType!==5126||a.type!==type||!Number.isSafeInteger(a.count)||a.count<2||
     !view||view.buffer!==0||view.byteStride||a.sparse)
    fail("invalid "+type+" accessor "+index);
  const base=view.byteOffset??0,offset=a.byteOffset??0,bytes=a.count*width*4;
  if(![base,offset,view.byteLength].every(n=>Number.isSafeInteger(n)&&n>=0)||
     (base+offset)%4||offset+bytes>view.byteLength||base+view.byteLength>bin.length)
    fail("out-of-bounds accessor "+index);
  return {count:a.count,at:i=>bin.readFloatLE(base+offset+4*i)};
}

const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=1e-6*Math.max(1,Math.abs(a),Math.abs(b));

function checkMarkers(glb=[],unity=[],duration,loop,fail){
  if(!Array.isArray(glb)||!Array.isArray(unity)||glb.length!==unity.length)fail("event count differs");
  const seen=new Set();
  for(const [i,event] of glb.entries()){
    const {name,time,percent}=event??{},other=unity[i];
    if(!other||name!==other.name||time!==other.time||percent!==other.percent)
      fail("event "+i+" differs");
    if(typeof name!=="string"||!name.trim()||/[\x00-\x1f\x7f]/.test(name)||!Number.isFinite(time))
      fail("invalid event "+i);
    const key=Math.fround(time)+":"+name;
    if(!Number.isFinite(percent)||percent<0||percent>100||
       !near(time,duration*percent/100)||time<0||Math.fround(time)>duration||
       (loop&&(Math.fround(percent)===100||Math.fround(time)===duration))||(i>0&&time<glb[i-1].time)||seen.has(key))
      fail("invalid event "+i+" ("+name+")");
    seen.add(key);
  }
}

// GLB turns the rest pose around Y; Unity reflects Z and uses project units.
// Thus translation flips X and scales, and the quaternion flips Y and Z.
function checkChannel(data,bin,sampler,track,rotation,scale,loop,fail){
  if(!sampler||sampler.interpolation!=="LINEAR")fail("invalid sampler or interpolation");
  const width=rotation?4:3;
  const times=samples(data,bin,sampler.input,"SCALAR",1,fail);
  const keys=samples(data,bin,sampler.output,rotation?"VEC4":"VEC3",width,fail);
  const stamps=rotation?track.rotationTimes:track.times;
  const values=rotation?track.rotations:track.positions;
  if(!Array.isArray(stamps)||!Array.isArray(values)||times.count!==keys.count||
     stamps.length!==times.count||values.length!==times.count*width)fail("key count differs");
  const factors=rotation?[1,-1,-1,1]:[-scale,scale,scale];
  for(let i=0;i<times.count;i++){
    const time=times.at(i);
    if(!Number.isFinite(time)||!Number.isFinite(stamps[i])||Math.fround(stamps[i])!==time||
       (i===0?time!==0:time<=times.at(i-1)))fail("invalid or mismatched time at key "+i);
    const start=i*width;
    let norm=0,dot=0;
    if(rotation){
      for(let j=0;j<4;j++){
        const q=keys.at(start+j);
        norm+=q*q;dot+=values[start+j]*q*factors[j];
      }
      if(!near(norm,1))fail("non-unit quaternion at key "+i);
    }
    // q and -q represent the same orientation.
    const sign=dot<0?-1:1;
    for(let j=0;j<width;j++){
      if(!near(values[start+j],keys.at(start+j)*factors[j]*sign))fail("value differs at key "+i);
    }
  }
  const duration=times.at(times.count-1);
  if(loop){
    const last=(keys.count-1)*width;
    const closed=sign=>{
      for(let j=0;j<width;j++)if(!near(keys.at(j),sign*keys.at(last+j)))return false;
      return true;
    };
    if(!closed(1)&&!(rotation&&closed(-1)))fail("loop seam differs from the initial pose");
  }
  const input=data.accessors[sampler.input];
  if(input.min?.[0]!==0||input.max?.[0]!==duration)fail("invalid duration bounds");
  return duration;
}

export function auditAnimations(glb,unity,file,cfgOrPath){
  const scale=configOf(cfgOrPath).unityUnitsPerStud;
  const fail=why=>{throw Error(file+": "+why)};
  if(glb.length<28||glb.toString("ascii",0,4)!=="glTF"||glb.readUInt32LE(4)!==2||
     glb.readUInt32LE(8)!==glb.length||glb.readUInt32LE(16)!==0x4e4f534a)fail("invalid GLB header");
  const end=20+glb.readUInt32LE(12);
  if(end+8>glb.length||glb.readUInt32LE(end+4)!==0x004e4942||end+8+glb.readUInt32LE(end)!==glb.length)
    fail("invalid GLB binary chunk");
  let data;
  try{data=JSON.parse(glb.toString("utf8",20,end))}catch{fail("invalid GLB JSON")}
  const bin=glb.subarray(end+8);
  const animations=data.animations??[];
  const clips=unity.clips??(unity.nodes.some(n=>n.times||n.rotationTimes)?
    [{name:unity.clipName??"Orbit",tracks:unity.nodes}]:[]);
  if(!Array.isArray(clips)||!Array.isArray(animations)||animations.length!==clips.length||
     animations.some((a,i)=>a.name!==clips[i]?.name)||new Set(clips.map(c=>c.name)).size!==clips.length)
    fail("GLB and Unity clip names differ");
  const nodes=new Set(unity.nodes.map(n=>n.name));
  for(const [index,anim] of animations.entries()){
    const clip=clips[index];
    const reject=why=>fail(anim.name+": "+why);
    if(anim.extras?.loop!==clip.loop)reject("loop mode differs");
    if(!Array.isArray(clip.tracks)||!Array.isArray(anim.channels)||!anim.channels.length)reject("missing tracks");
    const pending=new Map();
    for(const track of clip.tracks){
      if(!nodes.has(track.name))reject("unknown joint "+track.name);
      for(const [path,times,values] of [["translation","times","positions"],["rotation","rotationTimes","rotations"]]){
        if(track[times]===undefined&&track[values]===undefined)continue;
        const key=track.name+"/"+path;
        if(pending.has(key))reject("duplicate Unity channel "+key);
        pending.set(key,track);
      }
    }
    let duration;
    for(const {target,sampler} of anim.channels){
      const name=data.nodes?.[target?.node]?.name,key=name+"/"+target?.path;
      const track=pending.get(key);
      if(!track)reject("unexpected or duplicate GLB channel "+key);
      pending.delete(key);
      const seconds=checkChannel(data,bin,anim.samplers?.[sampler],track,target.path==="rotation",scale,clip.loop,
        why=>reject(key+": "+why));
      if(duration!==undefined&&duration!==seconds)reject(key+": clip duration differs");
      duration=seconds;
    }
    if(pending.size)reject("missing GLB channel "+pending.keys().next().value);
    checkMarkers(anim.extras?.events,clip.events,duration,clip.loop,reject);
  }
  return data;
}
