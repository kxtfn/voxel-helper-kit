// Normalized phases keep controller events independent of playback speed.
export function combatProfile(scene, profile, fail) {
  const phase=v=>Number.isFinite(v)&&v>=0&&v<1;
  const clips=new Map(scene.clips.map(c=>[c.name,c.loop]));
  const {idle,dodge,hit,combo,evadeStart,evadeEnd}=profile??{};
  if(clips.get(idle)!==true) fail("idle must be a looping clip: "+idle);
  for(const name of [dodge,hit])if(clips.get(name)!==false) fail("missing one-shot clip "+name);
  if(dodge===hit||!phase(evadeStart)||!phase(evadeEnd)||evadeStart>=evadeEnd)
    fail("expected distinct dodge and hit clips and an ordered evade window in [0,1)");
  if(!Array.isArray(combo)||!combo.length)fail("empty combo");
  for(const step of combo){
    const {clip,contact,queueFrom,queueUntil,cancelFrom}=step??{};
    if(clips.get(clip)!==false||[dodge,hit].includes(clip))fail("invalid attack clip "+clip);
    if(![contact,queueFrom,queueUntil,cancelFrom].every(phase)||queueFrom>=queueUntil||contact>cancelFrom)
      fail(clip+": invalid combo phases, queue window or cancellation before contact");
  }
  return profile;
}
