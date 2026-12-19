import {applyEvents} from "./events.mjs";

function numbers(csv,fail){
  return csv.split(",").map(token=>{
    const n=Number(token);
    if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)||!Number.isFinite(Math.fround(n)))
      fail("expected finite decimal keys");
    return n;
  });
}

function editChannel(track,kind,loop,fields,fail){
  const times=numbers(fields[3],fail), values=numbers(fields[4],fail);
  const width=kind==="degrees"?1:3;
  if(times.length<2||times[0]!==0||times.some((v,i)=>i&&Math.fround(v)<=Math.fround(times[i-1])))
    fail("expected increasing Float32 key times starting at zero");
  if(values.length!==width*times.length)fail("expected "+width+" values per key");
  if(width===1&&values.some((v,i)=>Math.abs(v)>180||(i&&Math.abs(v-values[i-1])>180)))
    fail("angles and neighbouring angular steps must be within 180 degrees");
  if(loop)for(let k=0;k<width;k++){
    const diff=values.at(k-width)-values[k];
    if(Math.abs(width===1?diff%360:diff)>1e-7)fail("loop endpoint differs from the initial pose");
  }
  const keys=width===1?values:times.map((_,i)=>values.slice(i*3,i*3+3));
  return {...track,times,[kind]:keys,...(!loop&&{holdEnd:true})};
}

// Expose the baked channels, including reset tracks, in stable catalog order.
// Validate an entire draft before replacing any tracks used by the exporters.
export function applyDesktopAnimation(scene,edits,fail){
  const clips=scene.clips??(scene.motion?.length?
    [{name:scene.clipName??"Orbit",loop:true,motion:scene.motion}]:[]);
  const pending=new Map(),updates=[];
  let rows="",saved="";
  for(const fields of edits){
    const [tag,name,index]=fields,key=name+"\t"+index;
    if(tag!=="@edit"||fields.length!==5||!name||!/^(0|[1-9]\d*)$/.test(index)||pending.has(key))
      fail(name+"/"+index+": invalid or duplicate animation edit");
    pending.set(key,fields);
  }
  for(const clip of clips){
    const {name,loop=true,motion}=clip;
    if(motion.some(t=>t.quaternions||!!t.degrees===!!t.deltas))continue;
    rows+=["@clip",name,Number(loop)].join("\t")+"\n";
    const next=motion.slice();
    let changed=false;
    for(const [index,track] of motion.entries()){
      const kind=track.degrees?"degrees":"deltas",key=name+"\t"+index;
      const original=track.times.join(",")+"\t"+track[kind].flat().join(",");
      rows+=["@track",key,track.group,kind,original].join("\t")+"\n";
      if(!pending.has(key))continue;
      const reject=why=>fail(name+"/"+track.group+" ("+kind+"): "+why);
      const edit=editChannel(track,kind,loop,pending.get(key),reject);
      pending.delete(key);
      const data=edit.times.join(",")+"\t"+edit[kind].flat().join(",");
      if(data===original)continue;
      next[index]=edit;
      changed=true;
      saved+="@edit\t"+key+"\t"+data+"\n";
    }
    if(!changed)continue;
    const seconds=next[0].times.at(-1);
    for(const track of next)if(track.times.at(-1)!==seconds)
      fail(name+"/"+track.group+": all channels must have the same duration");
    const updated={...clip,motion:next};
    if(clip.events?.length&&seconds!==motion[0].times.at(-1))
      applyEvents({clips:[updated]},clip.events.map(e=>({...e,clip:name})),fail);
    updates.push([clip,updated]);
  }
  if(pending.size){
    const [,name,index]=pending.values().next().value;
    fail(name+"/"+index+": unknown animation channel");
  }
  for(const [clip,updated] of updates){
    if(scene.motion===clip.motion)scene.motion=updated.motion;
    Object.assign(clip,updated);
  }
  return {rows,saved};
}
