// Standalone geometry shared by the Node exporter and the offline editor.
export function proceduralEffect(spec,t,tri,quad,random){
  const {kind,sparks,radius,height,spread=.35,heading=0}=spec;
  const turn=Math.PI*2,h=height/radius,direction=heading*Math.PI/180;
  const point=(a,d,y)=>[Math.sin(a)*d,y,-Math.cos(a)*d];
  for(let i=0;i<sparks;i++){
    const a=direction+turn*(i+random()*.65)/sparks;
    const length=.55+.45*random(),phase=random(),fade=1-t;
    if(kind==="lightning"){
      // Locked endpoints and branching inner segments that flicker together.
      const dx=Math.cos(direction),dz=Math.sin(direction);
      let prev=[0,0,0];
      for(let j=1;j<=12;j++){
        const u=j/12,zig=spread*Math.sin(Math.PI*u)*(random()-.5+Math.sin(phase*turn+j*4+t*26)*.25);
        const p=point(direction,u,h*u);
        p[0]+=dx*zig;p[1]+=zig*(random()-.5);p[2]+=dz*zig;
        const width=.016*fade*(1.3-.6*u);
        const side=(v,k)=>[v[0]+dx*k,v[1],v[2]+dz*k];
        quad(side(prev,width),side(p,width),side(p,-width),side(prev,-width),i%2,fade);
        if(j%3===0&&j<12){
          const end=point(direction+.35*Math.sign(zig),u+.1,h*(u+.08));
          tri(side(prev,width),side(prev,-width),end,2,fade*.75);
        }
        prev=p;
      }
    }else if(kind==="ice"){
      const size=length*(1-(1-Math.min(1,t*3+.12))**3);
      const p=point(a,size,0),left=point(a+spread*.15,size*.63,0),right=point(a-spread*.15,size*.68,0);
      const tip=point(a,size*.85,h*size*fade),root=[0,0,0];
      tri(root,left,tip,0,fade);tri(root,tip,right,1,fade);
      tri(left,p,tip,2,fade);tri(right,tip,p,0,fade);
      tri(root,point(a-.018,size,0),point(a+.018,size,0),1,fade);
    }else{
      const smoke=kind==="smoke",u=Math.max(0,(t-phase*.25)/(1-phase*.25));
      const y=h*length*u,drift=spread*(smoke?u+.12:1-u)*length;
      const center=point(a+u*2,drift,y);
      const width=(smoke ? .04+u*.17 : .09*fade)*length;
      const peak=h*(smoke ? .14 : .28)*length*fade;
      const alpha=fade*(smoke ? .24 : .95);
      for(let k=0;k<2;k++){
        const left=[...center],right=[...center];
        left[2*k]-=width;right[2*k]+=width;
        const tip=point(a+u*2+.45,drift,y+peak);
        const base=[center[0],Math.max(0,y-peak*.45),center[2]];
        quad(tip,left,base,right,Math.min(2,Math.floor((u+phase*.2)*2.5)),alpha);
      }
    }
  }
}
