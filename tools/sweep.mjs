// Offsets are relative to the first stamp. Keep a single token in BBT.
export function readPath(token,fail){
  if(typeof token!=="string"||!/^(-?\d+,-?\d+,-?\d+)(;-?\d+,-?\d+,-?\d+)*$/.test(token))
    fail("expected path x,y,z;x,y,z");
  return token.split(";").map(row=>row.split(",").map(Number));
}

export function checkPath(path,fail){
  if(!Array.isArray(path)||!path.length||path.length>64)fail("expected 1..64 path offsets");
  let prev=[0,0,0];
  for(const [i,p] of path.entries()){
    if(!Array.isArray(p)||p.length!==3||!p.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=4096))
      fail("invalid XYZ at path point "+(i+1));
    if(p.every((n,k)=>n===prev[k]))fail("duplicate path point "+(i+1));
    prev=p;
  }
}

// Sample an interpolating Catmull-Rom spline. Bridge diagonal steps through
// faces and union the stamps before producing non-overlapping cuboids.
export function sweep(block,path,fail){
  const reject=why=>fail(block.name+": "+why);
  checkPath(path,reject);
  const [w,h,d]=block.size;
  const volume=w*h*d;
  if(volume>32768)reject("reduce sweep profile");
  const points=[[0,0,0],...path],pos=[0,0,0],rows=new Map();
  let work=0;
  function stamp(){
    work+=volume;
    if(work>500000)reject("sweep too large, split the path");
    for(let y=0;y<h;y++)for(let z=0;z<d;z++){
      const dy=(2*y+1-h)/h,dz=(2*z+1-d)/d;
      const radius=1-dy*dy-dz*dz;
      if(radius<0)continue;
      const inset=Math.max(0,Math.ceil((w-1-w*Math.sqrt(radius))/2-1e-10));
      if(inset*2>=w)continue;
      const key=[pos[1]+y,pos[2]+z].join();
      if(!rows.has(key))rows.set(key,[]);
      rows.get(key).push([pos[0]+inset,pos[0]+w-inset]);
    }
  }
  stamp();
  for(let i=0;i<points.length-1;i++){
    const b=points[i],c=points[i+1],a=points[i-1]??b,dest=points[i+2]??c;
    const steps=2*Math.max(...c.map((v,k)=>Math.abs(v-b[k])));
    for(let j=1;j<=steps;j++){
      const t=j/steps;
      for(let k=0;k<3;k++){
        const delta=c[k]-b[k],m=(c[k]-a[k])/2,n=(dest[k]-b[k])/2;
        const target=Math.round(b[k]+t*(m+t*(3*delta-2*m-n+t*(m+n-2*delta))));
        while(pos[k]!==target){pos[k]+=Math.sign(target-pos[k]);stamp()}
      }
    }
  }
  const parts=[],last=new Map();
  const lines=Array.from(rows,([key,runs])=>[...key.split(",").map(Number),runs]);
  lines.sort(([y,z],[v,u])=>y-v||z-u);
  for(const [y,z,runs] of lines){
    runs.sort(([a],[b])=>a-b);
    for(let i=0;i<runs.length;){
      let [x,end]=runs[i++];
      while(i<runs.length&&runs[i][0]<=end)end=Math.max(end,runs[i++][1]);
      const key=[x,end,z].join(),prior=last.get(key);
      if(prior&&prior.at[1]+prior.size[1]===block.at[1]+y){prior.size[1]++;continue}
      if(parts.length>=4096)reject("too many sweep blocks, split the path");
      const part={...block,name:block.name+"_"+(parts.length+1),
        at:block.at.map((v,k)=>v+[x,y,z][k]),size:[end-x,1,1]};
      parts.push(part);last.set(key,part);
    }
  }
  // Merge identical rectangles along Z as well, including straight handles.
  const merged=[],tails=new Map();
  for(const part of parts){
    const [x,y,z]=part.at,[w,h]=part.size,key=[x,y,w,h].join();
    const tail=tails.get(key);
    if(tail&&tail.at[2]+tail.size[2]===z){tail.size[2]++;continue}
    part.name=block.name+"_"+(merged.length+1);
    tails.set(key,part);merged.push(part);
  }
  return merged;
}
