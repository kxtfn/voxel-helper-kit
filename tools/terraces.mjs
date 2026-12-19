import { branchEntries } from "./branches.mjs";

// Walkable landings use tile coordinates. Stair treads and route points use grid units.
export function terraceEntries(job,models,next,fail) {
  const {levels,width,depth,run,risers,rise,step,base,tile,stone,tread,parapet,
    decorations,gate,monsters,boss}=job;
  const span=job.span??1;
  const integers=[span,levels,width,depth,run,risers,rise,step,base];
  if(!integers.every(v=>Number.isSafeInteger(v)&&v>0)||levels<2||width<5||width%2!==1||
    depth<3||risers<2||levels*(width*(depth+run)+risers)>4096||
    !Number.isSafeInteger(step*levels*(run+depth)*width)||!Number.isSafeInteger(levels*rise+base))
    fail("expected positive terrace dimensions, >=2 levels, odd width >=5, depth >=3, >=2 risers and <=4096 cells");
  if(!Array.isArray(decorations)||!decorations.length||
    [tile,stone,tread,parapet,gate,...decorations].some(id=>!Object.hasOwn(models,id)))
    fail("missing terrace module");
  if(!Array.isArray(monsters)||!monsters.length||[...monsters,boss].some(id=>
    typeof id!=="string"||!/^[a-z0-9][a-z0-9_-]*$/i.test(id)))fail("invalid encounter assets");
  if(span%2!==1||span>width-2)fail("stair span must be odd with room for both side walls");
  const margin=(span-1)/2;
  const entries=[],route=[],spawns=[],stairs=[],landings=[];
  const edge=(width-1)/2, pitch=depth+run, dz=run*step/risers;
  for(const field of ["minWidth","maxRise","minTread"])
    if(job[field]!==undefined&&!(Number.isFinite(job[field])&&job[field]>0))fail("invalid "+field);
  if(span*step<job.minWidth)fail("passage too narrow");
  if(job.branches===undefined){
    if(rise/risers>job.maxRise)fail("step too high");
    if(dz<job.minTread)fail("tread too shallow");
  }
  const put=(asset,at,fit,yaw=0)=>entries.push({name:"part"+entries.length,asset,at,fit,yaw});
  // Slab modules have their top at local y=0.
  const slab=(asset,x,y,z,w,h,d)=>{
    const size=job.sizes?.[asset]??[2,2,2];
    if(!Array.isArray(size)||size.length!==3||!size.every(v=>Number.isFinite(v)&&v>0))fail("invalid slab size for "+asset);
    const fit=[w/size[0],h/size[1],d/size[2]];
    if(!fit.every(v=>Number.isFinite(v)&&v>0))fail("invalid slab scale for "+asset);
    put(asset,[x,y,z],fit);
  };
  if(job.branches!==undefined)
    return branchEntries(job,next,fail,{entries,put,slab});
  let lane=0;
  for(let level=0;level<levels;level++){
    const y=base+level*rise, start=level*pitch;
    const last=level===levels-1;
    const exit=last?0:next(width-span-1)-edge+1+margin;
    landings.push({level,y,start,end:start+depth-1,entry:lane,exit});
    const mid=Math.floor(depth/2);
    for(let j=0;j<depth;j++){
      const z=(start+j)*step;
      for(let x=-edge;x<=edge;x++){
        slab(tile,x*step,y,z,step,base,step);
        if(level)slab(stone,x*step,y-base,z,step,y-base,step);
        if(Math.abs(x)===edge && j!==mid)put(decorations[next(decorations.length)],[x*step,y,z]);
      }
      route.push([lane*step,y,z]);
      if(j===mid){
        while(lane!==exit){lane+=Math.sign(exit-lane);route.push([lane*step,y,z]);}
        spawns.push({asset:last?boss:monsters[next(monsters.length)],at:[lane*step,y,z]});
      }
    }
    const front=(start+depth-.5)*step;
    if(last){
      put(gate,[0,y,front]);
      break;
    }
    stairs.push({level,x:lane*step,z:front,risers});
    for(let i=0;i<risers;i++){
      const top=y+rise*(i+1)/risers,z=front+(i+.5)*dz;
      slab(tread,lane*step,top,z,step*span,top,dz);
      route.push([lane*step,top,z]);
    }
    for(let x=-edge;x<=edge;x++)if(Math.abs(x-lane)>margin){
      const z=front+run*step/2;
      slab(stone,x*step,y+rise-base,z,step,y+rise-base,run*step);
      for(let j=0;j<run;j++)slab(tile,x*step,y+rise,front+(j+.5)*step,step,base,step);
      put(parapet,[x*step,y+rise,front+step/2]);
    }
  }
  return {entries,plan:{kind:"terraces",width,depth,step,rise,run,span,risers,base,landings,stairs},route,spawns};
}
