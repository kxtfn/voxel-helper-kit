// Subtract later, axis-aligned layers within one rigid joint. Split into at most six slabs.
export function inlay(boxes){
  const layers=boxes.map((box,index)=>({
    box,index,lo:box.size.map((v,k)=>box.cf[k]-v/2),hi:box.size.map((v,k)=>box.cf[k]+v/2)
  }));
  const result=[];
  for(const entry of layers){
    const {box,index}=entry;
    if(box.shape){result.push({...box,sourceIndex:index});continue}
    let parts=[entry];
    for(let i=index+1;i<layers.length&&parts.length;i++){
      const cut=layers[i];
      if(cut.box.group!==box.group||cut.box.shape||!overlap(entry,cut))continue;
      const next=[];
      for(const piece of parts){
        if(!overlap(piece,cut)){next.push(piece);continue}
        const lo=[...piece.lo],hi=[...piece.hi];
        for(let k=0;k<3;k++){
          if(lo[k]<cut.lo[k]){
            const end=[...hi];end[k]=cut.lo[k];
            next.push({lo:[...lo],hi:end});lo[k]=cut.lo[k];
          }
          if(hi[k]>cut.hi[k]){
            const start=[...lo];start[k]=cut.hi[k];
            next.push({lo:start,hi:[...hi]});hi[k]=cut.hi[k];
          }
        }
      }
      parts=next;
    }
    for(const {lo,hi} of parts){
      const size=hi.map((n,k)=>n-lo[k]);
      const cf=[...lo.map((n,k)=>n+size[k]/2),...box.cf.slice(3)];
      result.push({...box,sourceIndex:index,size,cf});
    }
  }
  return result;
}
function overlap(a,b){
  for(let k=0;k<3;k++)if(Math.min(a.hi[k],b.hi[k])-Math.max(a.lo[k],b.lo[k])<1e-8)return false;
  return true;
}
