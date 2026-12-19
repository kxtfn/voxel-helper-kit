// A room occupies one matrix cell. Only orthogonal neighbours share a crossing.
function planBranches(job, fail){
  const {levels,width,depth,run,risers,rise,step,base}=job;
  const span=job.span??1;
  const {heights,start,exit,minWidth,maxRise,minTread}=job.branches??{};
  if(![minWidth,maxRise,minTread].every(n=>Number.isFinite(n)&&n>0))
    fail("branches expects positive minWidth, maxRise and minTread");
  if(depth%2!==1||span>depth-2)
    fail("branches needs odd depth with room for both side walls");
  const cols=heights?.[0]?.length;
  if(!Array.isArray(heights)||!cols||cols*heights.length>4096||
    heights.some(row=>!Array.isArray(row)||row.length!==cols))
    fail("branches.heights expects a rectangular matrix of <=4096 cells");
  if(!Number.isSafeInteger(step*(width+run)*cols)||!Number.isSafeInteger(step*(depth+run)*heights.length))
    fail("branch coordinates overflow");
  const rooms=new Map();
  for(let z=0;z<heights.length;z++)for(let x=0;x<cols;x++){
    const level=heights[z][x];
    if(level===null)continue;
    if(!Number.isInteger(level)||level<0||level>=levels)fail("invalid level at ["+x+","+z+"]");
    const cell=[x,z];
    rooms.set(String(cell),{cell,level,at:[x*(width+run)*step,base+level*rise,z*(depth+run)*step]});
  }
  for(const [key,p] of Object.entries({start,exit}))
    if(!Array.isArray(p)||p.length!==2||!p.every(Number.isSafeInteger)||!rooms.has(String(p)))
      fail("branches."+key+": missing room at ["+p+"]");
  if(String(start)===String(exit))fail("start and exit must be different");
  if(rooms.has(String([exit[0],exit[1]+1])))fail("gate at ["+exit+"] blocks the crossing towards +Z");

  const stairs=[],bridges=[],adjacent=new Map();
  let cost=rooms.size*width*depth;
  for(const [key,room] of rooms){
    const [x,z]=room.cell;
    const neighbours=[];
    for(const [dx,dz] of [[1,0],[0,1],[-1,0],[0,-1]]){
      const other=rooms.get(String([x+dx,z+dz]));
      if(!other)continue;
      neighbours.push(other);
      if(dx<0||dz<0)continue;
      const label="crossing ["+key+"] to ["+other.cell+"]: ";
      const diff=other.level-room.level;
      if(Math.abs(diff)>1)fail(label+"more than one level between rooms");
      if(span*step<minWidth)fail(label+"passage too narrow");
      if(diff&&rise/risers>Math.min(maxRise,job.maxRise??Infinity))fail(label+"step too high");
      if(diff&&run*step/risers<Math.max(minTread,job.minTread??0))fail(label+"tread too shallow");
      const edge={from:room.cell,to:other.cell};
      if(diff)stairs.push(edge);
      else bridges.push(edge);
      cost+=diff?risers:span*run;
    }
    adjacent.set(room,neighbours);
  }
  if(cost>4096)fail("branches exceeds 4096 floor and stair cells");

  const entry=rooms.get(String(start)),goal=rooms.get(String(exit));
  const queue=[entry],parent=new Map([[entry,null]]);
  for(const node of queue)for(const neighbour of adjacent.get(node)){
    if(parent.has(neighbour))continue;
    parent.set(neighbour,node);
    queue.push(neighbour);
  }
  for(const room of rooms.values())if(!parent.has(room))
    fail("unreachable room at ["+room.cell+"] from ["+start+"]");
  const path=[];
  for(let room=goal;room;room=parent.get(room))path.push(room.cell);
  path.reverse();
  return {kind:"terraces",width,depth,step,rise,run,span,risers,base,start,exit,
    landings:[...rooms.values()],stairs,bridges,path};
}

export function branchEntries(job,next,fail,{entries,slab,put}){
  const plan=planBranches(job,fail);
  const {width,depth,step,rise,run,span,risers,base,landings,start,exit,stairs,bridges,path}=plan;
  const {tile,stone,tread,parapet,decorations,gate,monsters,boss}=job;
  const rooms=new Map(landings.map(room=>[String(room.cell),room]));
  const ex=(width-1)/2,ez=(depth-1)/2;
  const spawns=[];
  for(const {cell,at} of landings){
    const [x,y,z]=at;
    const final=String(cell)===String(exit);
    if(y>base)slab(stone,x,y-base,z,width*step,y-base,depth*step);
    for(let i=-ex;i<=ex;i++)for(let j=-ez;j<=ez;j++)
      slab(tile,x+i*step,y,z+j*step,step,base,step);
    // Keep every central lane clear. Decorations only use corner tiles.
    const flip=next(2)?1:-1;
    for(const sign of [-1,1]){
      const dz=sign*flip;
      if(final&&dz>0)continue;
      put(decorations[next(decorations.length)],[x+sign*ex*step,y,z+dz*ez*step]);
    }
    if(!rooms.has(String([cell[0],cell[1]-1]))&&String(cell)!==String(start))
      put(parapet,[x,y,z-ez*step]);
    if(final)put(gate,[x,y,z+depth*step/2]);
    else if(String(cell)!==String(start))spawns.push({asset:monsters[next(monsters.length)],at});
  }
  spawns.push({asset:boss,at:rooms.get(String(exit)).at});

  // Each edge has a canonical direction. Reuse its tread centres in reverse when descending.
  const crossings=new Map();
  for(const {from,to} of [...stairs,...bridges]){
    const [x,y,z]=rooms.get(String(from)).at;
    const endY=rooms.get(String(to)).at[1];
    const dx=to[0]-from[0],dz=to[1]-from[1],edge=dx?ex:ez;
    const count=endY===y?run:risers;
    const stride=run*step/count;
    const points=[];
    for(let i=1;i<=edge;i++)points.push([x+i*dx*step,y,z+i*dz*step]);
    for(let i=0;i<count;i++){
      const d=(edge+.5)*step+(i+.5)*stride;
      const tx=x+dx*d,tz=z+dz*d;
      const top=y===endY?y:Math.min(y,endY)+rise*(endY>y?i+1:count-i)/risers;
      if(y===endY){
        for(let lane=-(span-1)/2;lane<=(span-1)/2;lane++)
          slab(tile,tx+dz*lane*step,top,tz+dx*lane*step,step,base,step);
      }else{
        slab(tread,tx,top,tz,dx?stride:step*span,Math.min(top,base+rise/risers),dz?stride:step*span);
      }
      points.push([tx,top,tz]);
    }
    for(let i=1;i<=edge;i++){
      const d=(edge+run+i)*step;
      points.push([x+dx*d,endY,z+dz*d]);
    }
    crossings.set(from+"|"+to,points);
    crossings.set(to+"|"+from,[...points].reverse());
  }
  const route=[rooms.get(String(start)).at];
  for(let i=1;i<path.length;i++){
    route.push(...crossings.get(path[i-1]+"|"+path[i]),rooms.get(String(path[i])).at);
  }
  return {entries,plan,route,spawns};
}
