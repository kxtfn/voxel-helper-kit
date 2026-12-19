// The same standalone planner is embedded in the offline editor.
export function planDungeon(options) {
  const {rooms,width,gap,seed} = options;
  if (![rooms,width,gap,seed].every(Number.isSafeInteger) || rooms<2 || rooms>64 ||
      width<3 || width%2!==1 || gap<1 || rooms*(width*width+gap)>4096)
    throw Error("expected 2..64 rooms, odd width >=3, gap >=1, integer seed and <=4096 tiles");
  let state = seed>>>0;
  function roll(n) {
    state = (Math.imul(1664525,state)+1013904223)>>>0;
    return Math.floor(n*state/4294967296);
  }
  const pitch=width+gap, edge=(width-1)/2;
  const cells=new Set(), centres=[[0,0]], occupied=new Set(["0,0"]);
  const dirs=[[1,0],[0,1],[-1,0],[0,-1]];
  const add=(x,z)=>cells.add(x+","+z);
  for(let i=1;i<rooms;i++){
    const choices=[];
    for(const [x,z] of centres) for(const [dx,dz] of dirs)
      if(!occupied.has([x+dx*pitch,z+dz*pitch].join(","))) choices.push([x,z,dx,dz]);
    const [x,z,dx,dz]=choices[roll(choices.length)];
    const p=[x+dx*pitch,z+dz*pitch];
    occupied.add(p.join(","));
    centres.push(p);
    for(let k=1;k<=gap;k++) add(x+dx*(edge+k),z+dz*(edge+k));
  }
  const accents=[];
  for(const [x,z] of centres) {
    for(let i=-edge;i<=edge;i++) for(let j=-edge;j<=edge;j++) add(x+i,z+j);
    for(const i of [-edge,edge]) for(const j of [-edge,edge])
      if (roll(3)!==0) accents.push([x+i,z+j]);
  }
  const distance=new Map([["0,0",0]]), queue=[[0,0]];
  for(const [x,z] of queue) for(const [dx,dz] of dirs) {
    const p=[x+dx,z+dz],key=p.join(",");
    if(cells.has(key) && !distance.has(key)) {
      queue.push(p); distance.set(key,distance.get([x,z].join(","))+1);
    }
  }
  const exit=centres.reduce((a,b)=>distance.get(String(a))>distance.get(String(b))?a:b);
  return {floor:[...cells].map(k=>k.split(",").map(Number)),start:[0,0],exit,accents,
    encounters:centres.filter(c=>c!==exit && c!==centres[0])};
}

export function inspectPlan(plan) {
  const point=p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=4096);
  const {floor,start,exit,accents,encounters,heights=[],maxStep}=plan??{};
  if(![floor,accents,encounters].every(a=>Array.isArray(a)&&a.length<=4096&&a.every(point)) ||
      !point(start)||!point(exit)) throw Error("invalid floor, markers or coordinates");
  const tiles=new Set(floor.map(String)),marks=[start,exit,...accents,...encounters].map(String);
  if(tiles.size!==floor.length || new Set(marks).size!==marks.length || marks.some(k=>!tiles.has(k)))
    throw Error("duplicate or misplaced tile or marker");
  if(!Array.isArray(heights)||heights.length>tiles.size)
    throw Error("invalid tile heights");
  if((heights.length||maxStep!==undefined)&&(!Number.isFinite(maxStep)||maxStep<0))
    throw Error("maxStep must be a nonnegative rise in grid units");
  const offsets=new Map();
  for(const p of heights){
    if(!Array.isArray(p)||p.length!==3||!point(p.slice(0,2))||!Number.isSafeInteger(p[2])||Math.abs(p[2])>4096)
      throw Error("invalid height at "+String(p));
    const key=String(p.slice(0,2));
    if(!tiles.has(key)||offsets.has(key))throw Error("duplicate or misplaced height at "+key);
    offsets.set(key,p[2]);
  }
  const blocked=new Set(accents.map(String));
  const queue=[start],parents=new Map([[String(start),null]]);
  for(const [x,z] of queue) for(const p of [[x+1,z],[x-1,z],[x,z+1],[x,z-1]]) {
    const k=String(p);
    if(tiles.has(k)&&!blocked.has(k)&&!parents.has(k)){
      if(offsets.size&&Math.abs((offsets.get(k)??0)-(offsets.get(String([x,z]))??0))>maxStep)continue;
      queue.push(p); parents.set(k,[x,z]);
    }
  }
  if(parents.size!==tiles.size-blocked.size){
    const missing=floor.find(p=>!blocked.has(String(p))&&!parents.has(String(p)));
    throw Error("disconnected walkable area at "+missing);
  }
  const route=[];
  for(let p=exit;p;p=parents.get(String(p)))route.push(p);
  route.reverse();
  return offsets.size?route.map(p=>[...p,offsets.get(String(p))??0]):route;
}

export function dungeonEntries(job,models,next,fail) {
  let plan,route;
  try {
    plan=job.plan??planDungeon(job);
    route=inspectPlan(plan);
  } catch(e){fail(e.message);}
  const {step,height,floor,wall,decor,entry,gate,monsters,boss}=job;
  if(!(step>0) || !Number.isFinite(step) || !Number.isFinite(step*4097) || !Number.isFinite(height) || height<0 ||
     !Array.isArray(decor) || !decor.length || !Array.isArray(monsters) || !monsters.length ||
     ![...monsters,boss].every(n=>typeof n==="string" && /^[a-z0-9_-]+$/i.test(n)) ||
     [floor,wall,entry,gate,...decor].some(k=>typeof k!=="string"||!Object.hasOwn(models,k))) fail("unknown dungeon modules or missing dimensions");
  const sizes=job.sizes===undefined?{}:job.sizes;
  if(!sizes||typeof sizes!=="object"||Array.isArray(sizes))fail("invalid sizes");
  for(const [id,size] of Object.entries(sizes))
    if(!Object.hasOwn(models,id)||!Array.isArray(size)||size.length!==3||!size.every(v=>Number.isFinite(v)&&v>0))
      fail("invalid size for "+id);
  const fitTo=(asset,w,h,d)=>{
    if(!Object.hasOwn(sizes,asset))return;
    const fit=[w,h,d].map((n,i)=>n===undefined?1:n/sizes[asset][i]);
    if(!fit.every(v=>Number.isFinite(v)&&v>0))fail(asset+": invalid scale from sizes");
    return fit;
  };
  const entries=[],tiles=new Set(plan.floor.map(String));
  const offsets=new Map((plan.heights??[]).map(([x,z,y])=>[String([x,z]),y]));
  const shift=(x,z)=>offsets.get(String([x,z]))??0;
  const surface=(x,z)=>height+shift(x,z);
  if(offsets.size&&height<=0)fail("raised floors require a positive tile height");
  const put=(asset,x,z,y,yaw=0,fit)=>entries.push({name:"piece"+entries.length,asset,at:[x*step,y,z*step],yaw,...(fit?{fit}:{})});
  const tileFit=fitTo(floor,step,height,step),wallFit=fitTo(wall,step);
  for(const [x,z] of plan.floor) {
    const y=shift(x,z),yaw=90*next(4);
    put(floor,x,z,y,yaw,tileFit);
    let bottom=y;
    for(const [dx,dz,angle] of [[1,0,90],[-1,0,-90],[0,1,0],[0,-1,180]]){
      if(!tiles.has(String([x+dx,z+dz])))put(wall,x+dx/2,z+dz/2,height+y,angle,wallFit);
      else if(offsets.size)bottom=Math.min(bottom,surface(x+dx,z+dz));
    }
    // Close exposed risers without stretching the visible walking surface.
    if(bottom<y){
      put(floor,x,z,bottom,yaw,fitTo(floor,step,y-bottom,step)??[1,(y-bottom)/height,1]);
    }
  }
  for(const [x,z] of plan.accents)put(decor[next(decor.length)],x,z,surface(x,z),90*next(4));
  put(entry,...plan.start,surface(...plan.start));
  put(gate,...plan.exit,surface(...plan.exit));
  const point=([x,z])=>[x*step,surface(x,z),z*step];
  const spawns=plan.encounters.map(p=>({asset:monsters[next(monsters.length)],at:point(p)}));
  spawns.push({asset:boss,at:point(plan.exit)});
  return {entries,plan,route,spawns};
}
