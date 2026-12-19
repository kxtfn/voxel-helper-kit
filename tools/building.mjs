// Standalone planner, also embedded in the offline editor. Plan coordinates
// are [column,row,storey]; exported world points are [x,y,z] in grid units.
export function buildingPlan(job){
  if(job.plan!==undefined)return job.plan;
  const {width,depth,levels,risers}=job;
  if(![width,depth,levels].every(n=>Number.isSafeInteger(n)&&n>0)||width<3||depth<3||
    width*depth*levels>4096)throw Error("expected width and depth >=3, levels >=1, <=4096 cells");
  const maps=Array.from({length:levels},()=>Array(depth).fill(".".repeat(width)));
  const stairs=[];
  for(let n=0;n<levels-1;n++){
    const z=n%2?depth-1:0,x=n%2?width-1:0;
    stairs.push({from:[x,z,n],to:[width-1-x,z,n+1],risers});
  }
  return {levels:maps,start:[0,1,0],exit:[width-1,depth-2,levels-1],stairs,
    openings:job.openings??[],interiors:job.interiors??[]};
}

export function buildingEntries(job,models,next,fail){
  const {step,height,rise,floor,wall,roof,corner,tread=floor}=job;
  const positive=v=>Number.isFinite(v)&&v>0;
  // Decimal dimensions can round to opposite sides of an inclusive bound.
  const exceeds=(value,limit)=>value>limit&&value-limit>4*Number.EPSILON*value;
  if(![step,height,rise].every(positive)||height>=rise||![step*4096,rise*4096].every(Number.isFinite))
    fail("expected positive step, height and rise, with height < rise");
  for(const field of ["minWidth","maxRise","minTread","headroom"])
    if(job[field]!==undefined&&!positive(job[field]))fail("invalid "+field);
  if(exceeds(job.minWidth,step)||exceeds(job.headroom,rise-height))fail("insufficient passage width or headroom");
  function module(id,label){
    if(typeof id!=="string"||!Object.hasOwn(models,id))fail(label+": unknown module "+id);
  }
  module(floor,"floor");module(wall,"wall");
  for(const key of ["roof","corner","door","window","tread","railing"])
    if(job[key]!==undefined)module(job[key],key);
  // Source dimensions in grid units. Slab origins are bottom centres.
  const sizes=job.sizes===undefined?{}:job.sizes;
  if(!sizes||typeof sizes!=="object"||Array.isArray(sizes))fail("invalid sizes");
  for(const [id,size] of Object.entries(sizes)){
    module(id,"sizes");
    if(!Array.isArray(size)||size.length!==3||!size.every(positive))fail("invalid size for "+id);
  }
  function fitTo(asset,w,h,d){
    if(!Object.hasOwn(sizes,asset))return;
    const fit=[w,h,d].map((n,i)=>n===undefined?1:n/sizes[asset][i]);
    if(!fit.every(positive))fail(asset+": invalid scale from sizes");
    return fit;
  }
  let plan;
  try{plan=buildingPlan(job)}catch(error){fail(error.message)}
  const {levels,start,exit,stairs=[],openings=[],interiors=[]}=plan??{};
  const width=levels?.[0]?.[0]?.length,depth=levels?.[0]?.length;
  if(!Array.isArray(levels)||!width||!depth||width*depth*levels.length>4096||
    levels.some(rows=>!Array.isArray(rows)||rows.length!==depth||
      rows.some(row=>typeof row!=="string"||row.length!==width||!/^[.#]+$/.test(row))))
    fail("levels must be equally sized grids of . and # with <=4096 cells");
  for(const [name,list] of Object.entries({stairs,openings,interiors}))
    if(!Array.isArray(list)||list.length>4*4096)fail("invalid "+name);

  const cells=new Map(),shaft=new Set(),reserved=new Set(),entries=[],interactions=[],flights=[];
  const sides={east:[1,0,90],west:[-1,0,-90],south:[0,1,0],north:[0,-1,180]};
  const world=([x,z,l])=>[x*step,l*rise+height,z*step];
  const put=(asset,at,yaw=0,fit)=>entries.push({name:"part"+entries.length,asset,at,yaw,...(fit?{fit}:{})});
  for(const [l,rows] of levels.entries())for(const [z,row] of rows.entries())for(let x=0;x<width;x++)
    if(row[x]===".")cells.set(String([x,z,l]),[x,z,l]);
  function tile(p,label){
    if(!Array.isArray(p)||p.length!==3||!p.every(Number.isSafeInteger)||!cells.has(String(p)))
      fail(label+": missing floor at ["+p+"]");
    return String(p);
  }
  const first=tile(start,"start"),last=tile(exit,"exit");
  if(first===last)fail("start and exit must be different");
  reserved.add(first);reserved.add(last);
  const links=new Map(),edges=new Map(),landings=new Set(),closed=new Set();
  const connect=(a,b,points)=>{
    if(!links.has(a))links.set(a,[]);
    links.get(a).push({key:b,points});
  };
  const edge=(a,b)=>a<b?a+"|"+b:b+"|"+a;
  let cost=cells.size;
  for(const [i,s] of stairs.entries()){
    const {from,to,risers}=s??{},label="stairs["+i+"]";
    const a=tile(from,label),b=tile(to,label);
    const dx=Math.sign(to[0]-from[0]),dz=Math.sign(to[1]-from[1]);
    const run=Math.abs(to[0]-from[0])+Math.abs(to[1]-from[1])-1;
    if(to[2]!==from[2]+1||dx*dz||run<1||!Number.isSafeInteger(risers)||risers<2)
      fail(label+": expected aligned landings one level apart with a clear run and >=2 risers");
    cost+=risers;
    if(cost>8192)fail(label+": exceeded 8192 floor and stair cells");
    const stride=step*run/risers,dy=rise/risers;
    if(exceeds(job.minTread,stride)||exceeds(dy,job.maxRise))fail(label+": tread too shallow or step too high");
    reserved.add(a);reserved.add(b);
    landings.add(edge(a,String([from[0]+dx,from[1]+dz,from[2]])));
    landings.add(edge(b,String([to[0]-dx,to[1]-dz,to[2]])));
    for(let d=1;d<=run;d++)for(const level of [from[2],to[2]]){
      const p=[from[0]+dx*d,from[1]+dz*d,level],key=tile(p,label);
      if(shaft.has(key)||reserved.has(key))fail(label+": occupied stairwell at ["+p+"]");
      shaft.add(key);
    }
    const [x,y,z]=world(from),points=[];
    for(let k=0;k<risers;k++){
      const d=step/2+(k+.5)*stride,top=y+dy*(k+1);
      const p=[x+dx*d,top,z+dz*d];
      points.push(p);
      // Slabs have their origin at bottom centre, like the dungeon floor.
      const fit=fitTo(tread,dx?stride:step,height,dz?stride:step);
      put(tread,[p[0],top-height,p[2]],0,fit??(dx?[stride/step,1,1]:[1,1,stride/step]));
    }
    flights.push({from,to,points});
    connect(a,b,points);connect(b,a,[...points].reverse());
  }
  for(const key of reserved)if(shaft.has(key))fail("landing inside stairwell at ["+key+"]");
  for(const [i,o] of openings.entries()){
    const {at,side,kind}=o??{},label="openings["+i+"]";
    const a=tile(at,label);
    if(!Object.hasOwn(sides,side)||!["door","window","open","wall"].includes(kind))
      fail(label+": invalid side or kind");
    const [dx,dz]=sides[side],b=String([at[0]+dx,at[1]+dz,at[2]]),key=edge(a,b);
    if(edges.has(key)||shaft.has(a)||shaft.has(b))fail(label+": duplicate edge or stairwell at ["+a+"]");
    if(kind==="window"||kind==="door")module(job[kind],label);
    if(o.locked!==undefined&&(kind!=="door"||typeof o.locked!=="boolean"))fail(label+": locked requires a door and a boolean");
    if(o.locked)closed.add(key);
    if(kind==="door"||kind==="open"){reserved.add(a);if(cells.has(b))reserved.add(b)}
    edges.set(key,{kind,owner:a});
  }
  const corners=new Set();
  for(const [a,cell] of cells){
    const [i,j,l]=cell,[x,y,z]=world(cell);
    if(!shaft.has(a))put(floor,[x,y-height,z],0,fitTo(floor,step,height,step));
    if(roof&&!cells.has(String([i,j,l+1])))put(roof,[x,y+rise-height,z],0,fitTo(roof,step,height,step));
    const outside=new Set();
    for(const [side,[dx,dz,yaw]] of Object.entries(sides)){
      const b=String([i+dx,j+dz,l]),inner=cells.has(b),key=edge(a,b),opening=edges.get(key),kind=opening?.kind;
      const pos=[x+dx*step/2,y,z+dz*step/2];
      if(!inner)outside.add(side);
      if(!inner||kind){
        if((!inner||opening.owner===a)&&kind!=="open"){
          const asset=kind?job[kind]:wall;
          put(asset,pos,yaw,fitTo(asset,step,rise-height));
        }
        if(!inner||kind==="wall"||kind==="window"||closed.has(key))continue;
      }
      if(shaft.has(a)||shaft.has(b)){
        if(job.railing&&!shaft.has(a)&&!landings.has(key))put(job.railing,pos,yaw,fitTo(job.railing,step));
        continue;
      }
      connect(a,b,[]);
    }
    if(corner)for(const [sx,sz,yaw] of [[1,1,0],[1,-1,90],[-1,-1,180],[-1,1,270]]){
      if(!outside.has(sx>0?"east":"west")||!outside.has(sz>0?"south":"north"))continue;
      const p=[x+sx*step/2,y,z+sz*step/2];
      if(!corners.has(String(p)))put(corner,p,yaw);
      corners.add(String(p));
    }
  }

  const occupied=new Set();
  function walk(){
    const queue=[first],via=new Map([[first,null]]);
    for(const a of queue)for(const {key,points} of links.get(a)??[]){
      if(via.has(key)||occupied.has(key))continue;
      queue.push(key);via.set(key,{a,points});
    }
    return via;
  }
  function missing(via){
    return [...cells.keys()].find(k=>!shaft.has(k)&&!occupied.has(k)&&!via.has(k));
  }
  const disconnected=missing(walk());
  if(disconnected)fail("unreachable floor at ["+disconnected+"]");
  let candidates=0;
  const zones=[];
  for(const [index,zone] of interiors.entries()){
    const {cells:area,choices,count}=zone??{},label="interiors["+index+"]";
    if(!Array.isArray(area)||!Array.isArray(choices)||!choices.length||!Number.isSafeInteger(count)||
      count<0||count>area.length||(candidates+=area.length)>8192)fail(label+": invalid cells, choices or count");
    for(const asset of choices)module(asset,label);
    const suitable=choices.filter(id=>!Object.hasOwn(sizes,id)||
      !exceeds(sizes[id][0],step)&&!exceeds(sizes[id][2],step)&&!exceeds(sizes[id][1],rise-height));
    if(count&&!suitable.length)fail(label+": modules exceed cell dimensions: "+choices.join(", "));
    const pool=area.map(p=>tile(p,label));
    if(new Set(pool).size!==pool.length)fail(label+": duplicate tile");
    if(count)zones.push({pool,label,suitable,count});
  }
  const access=a=>links.get(a)?.find(link=>!link.points.length&&!occupied.has(link.key));
  function draw(pool){
    const pick=next(pool.length),a=pool[pick];
    pool[pick]=pool.at(-1);pool.pop();
    return a;
  }
  // Keep the original PRNG call order and approach reservations for valid plans.
  function greedy(){
    const held=new Set(reserved),placed=[];
    for(const zone of zones){
      const pool=[...zone.pool];
      let remaining=zone.count;
      while(remaining&&pool.length){
        const key=draw(pool);
        if(shaft.has(key)||held.has(key)||occupied.has(key))continue;
        const walkup=access(key);
        if(!walkup)continue;
        occupied.add(key);
        if(missing(walk())){occupied.delete(key);continue}
        held.add(walkup.key);
        placed.push({key,asset:zone.suitable[next(zone.suitable.length)]});
        remaining--;
      }
      if(remaining)return null;
    }
    return placed;
  }
  function retry(){
    occupied.clear();
    const slots=[];
    for(const {pool,label,suitable,count} of zones){
      const order=[];
      while(pool.length){
        const a=draw(pool);
        if(!shaft.has(a)&&!reserved.has(a))order.push(a);
      }
      if(order.length<count)fail(label+": no accessible placement for "+count+" modules");
      for(let i=0;i<count;i++)slots.push({label,order,suitable,limit:order.length-count+i,cursor:0});
    }
    // Delay choosing approaches until all zones are occupied. Try alternative
    // placements if an early choice would starve a later, more restricted zone.
    let attempts=0,visits=0,deepest=0;
    for(let i=0;i<slots.length;){
      const slot=slots[i];
      deepest=Math.max(deepest,i);
      if(slot.cursor>slot.limit){
        if(!i)fail(slots[deepest].label+": no accessible placement");
        occupied.delete(slots[--i].key);
        continue;
      }
      if(++attempts>100000)fail(slot.label+": placement search limit, restrict candidate cells");
      const a=slot.order[slot.cursor++];
      if(occupied.has(a)||!access(a))continue;
      occupied.add(a);
      if((visits+=cells.size)>32000000)fail(slot.label+": placement search limit, restrict candidate cells");
      if(links.get(a).some(link=>occupied.has(link.key)&&!access(link.key))||missing(walk())){
        occupied.delete(a);continue;
      }
      slot.key=a;
      if(++i<slots.length)slots[i].cursor=slots[i].order===slot.order?slot.cursor:0;
    }
    return slots.map(({key,suitable})=>({key,asset:suitable[next(suitable.length)]}));
  }
  for(const {key,asset} of greedy()??retry()){
    const cell=cells.get(key),approach=cells.get(access(key).key);
    const yaw=Object.values(sides).find(([dx,dz])=>dx===approach[0]-cell[0]&&dz===approach[1]-cell[1])[2];
    put(asset,world(cell),yaw);
    interactions.push({asset,cell,approach,at:world(cell),access:world(approach),yaw});
  }
  const via=walk(),path=[];
  for(let key=last;key!==first;key=via.get(key).a)path.push(key);
  const route=[world(start)];
  for(const key of path.reverse())route.push(...via.get(key).points,world(cells.get(key)));
  return {entries,plan,route,spawns:[],interactions,flights,path:[start,...path.map(k=>cells.get(k))]};
}
