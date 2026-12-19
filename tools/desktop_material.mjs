// Approximate a broad studio light on edited parts. Lighting stays in the
// preview atlas so sharing this mesh with an exporter never bakes highlights.
export function previewMaterials(scene,mesh,editedIndices,camera){
  if(!mesh.maps||!editedIndices?.size)return;
  const {studio,orm}=mesh.maps;
  const {width,rgba}=mesh.atlas;
  const view=camera?camera.eye.map((v,k)=>v-camera.target[k]):[0,0,-1];
  const distance=Math.hypot(...view);
  const seen=new Set();
  for(const {box,n,rect,mat} of mesh.faces){
    if(mat==="neon"||!editedIndices.has(scene.restBoxes[box].pick?.part)||seen.has(rect))continue;
    // Overlap repair may split one texture island into several polygons.
    seen.add(rect);
    const facing=Math.max(0,Math.min(1,n.reduce((s,v,i)=>s+v*view[i],0)/distance));
    const rim=(1-facing)**5;
    const {x,y,w,h}=rect;
    for(let j=y-1;j<=y+h;j++)for(let i=x-1;i<=x+w;i++){
      const offset=(j*width+i)*4;
      const ao=orm[offset]/255,rough=orm[offset+1]/255,metal=orm[offset+2]/255;
      const light=ao*(.12+.55*(1-rough)**2)*(.45+.55*facing);
      for(let c=0;c<3;c++){
        const base=rgba[offset+c]/255;
        const reflectance=.04*(1-metal)+base*base*metal;
        const specular=light*(reflectance+(1-reflectance)*rim);
        const diffuse=(studio[offset+c]/255)**2*(1-.75*metal);
        studio[offset+c]=Math.min(255,Math.round(Math.sqrt(diffuse+specular)*255));
      }
    }
  }
}
