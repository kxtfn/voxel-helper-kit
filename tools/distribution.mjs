import {fnv1a32} from "./colors.mjs";

// Coordinates in the mask are grid cells. Heights and spacing are in project units.
// The mask owns an independent random stream so it cannot change the base layout.
export function distributionMask(job,random,fail){
  const {step,distribution:mask}=job;
  const invalid=why=>fail("distribution."+why);
  if(!mask||typeof mask!=="object"||Array.isArray(mask))invalid("expected mask object");
  const {density,heights,minSlope=0,maxSlope=90,minDistance=0,limit=10000,origin=[0,0]}=mask;
  if(!Number.isFinite(step)||step<=0)invalid("step must be positive");
  if(!Array.isArray(origin)||origin.length!==2||!origin.every(Number.isSafeInteger))
    invalid("origin expects two integer cell offsets");
  if(!Number.isFinite(minSlope)||!Number.isFinite(maxSlope)||minSlope<0||minSlope>maxSlope||maxSlope>90)
    invalid("minSlope and maxSlope must be ordered angles in 0..90 degrees");
  if(!Number.isFinite(minDistance)||minDistance<0)invalid("minDistance must be nonnegative");
  if(!Number.isSafeInteger(limit)||limit<1||limit>10000)invalid("limit must be an integer in 1..10000");
  const grid=density??heights;
  if(!Array.isArray(grid)||!Array.isArray(grid[0])||!grid[0].length||grid.length*grid[0].length>10000)
    invalid("density or heights must contain a nonempty grid of at most 10000 cells");
  const w=grid[0].length,h=grid.length;
  for(const [key,rows] of Object.entries({density,heights})){
    if(rows===undefined)continue;
    if(!Array.isArray(rows)||rows.length!==h)invalid(key+": inconsistent row count");
    for(let z=0;z<h;z++){
      if(!Array.isArray(rows[z])||rows[z].length!==w)invalid(key+"["+z+"]: inconsistent width");
      for(let x=0;x<w;x++){
        const n=rows[z][x];
        if(!Number.isFinite(n)||(key==="density"&&(n<0||n>1)))
          invalid(key+"["+z+"]["+x+"]: "+(key==="density"?"expected probability in 0..1":"expected finite height"));
      }
    }
  }
  const [ox,oz]=origin;
  if(![ox,oz,ox+w-1,oz+h-1].every(v=>Number.isSafeInteger(v)&&Number.isFinite(v*step)))
    invalid("origin or step exceeds coordinate range");
  const next=random(fnv1a32(job.seed+"/distribution"));
  // Allow for rounding in atan2, degree conversion and grid scaling at inclusive limits.
  const below=(value,bound)=>value<bound&&bound-value>4*Number.EPSILON*bound;
  const candidates=[];
  for(let z=0;z<h;z++)for(let x=0;x<w;x++){
    // Draw both random values even for masked cells to keep neighbouring choices stable.
    const sample=next(4294967296)/4294967296,rank=next(4294967296);
    if(sample>=(density?.[z][x]??1))continue;
    const y=heights?.[z][x]??0;
    let rise=0;
    if(heights)for(const n of [heights[z-1]?.[x],heights[z+1]?.[x],heights[z][x-1],heights[z][x+1]])
      if(n!==undefined)rise=Math.max(rise,Math.abs(n-y));
    const slope=Math.atan2(rise,step)*180/Math.PI;
    if(below(slope,minSlope)||below(maxSlope,slope))continue;
    candidates.push({x:x+ox,z:z+oz,y,rank,index:z*w+x});
  }
  // A sparse spatial hash bounds neighbour checks even for large dense grids.
  return function select(eligible=()=>true){
    const result=[],buckets=new Map();
    const span=Math.max(1,minDistance/step);
    for(const cell of candidates.filter(eligible).sort((a,b)=>a.rank-b.rank||a.index-b.index)){
      const {x,z}=cell,bx=Math.floor((x-ox)/span),bz=Math.floor((z-oz)/span);
      let blocked=false;
      for(let i=bx-1;i<=bx+1;i++)for(let j=bz-1;j<=bz+1;j++){
        const nearby=buckets.get(i+","+j);
        if(nearby?.some(p=>below(Math.hypot(p.x-x,p.z-z)*step,minDistance)))blocked=true;
      }
      if(blocked)continue;
      const key=bx+","+bz;
      if(!buckets.has(key))buckets.set(key,[]);
      buckets.get(key).push(cell);
      result.push(cell);
      if(result.length>=limit)break;
    }
    return result.sort((a,b)=>a.index-b.index);
  };
}
