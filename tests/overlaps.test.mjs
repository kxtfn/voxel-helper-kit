import test from "node:test";
import assert from "node:assert/strict";
import { near,nearList,tempProject,removeProject } from "./support.mjs";
import { buildMesh,coplanarPairs } from "../tools/scene.mjs";
import { fromGLB,toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";
import { eulerZYX,translation } from "../tools/pose.mjs";
import { buildVariant } from "../tools/workbench.mjs";

const plate={group:"Body",cf:translation(0,0,0),size:[4,1,4],color:"#446688",grid:1,seed:1};
const layer={...plate,size:[2,1,2],color:"#DD9933",material:"metal"};
const joint={pivot:[0,0,0],blocks:[]};
const scene=(...restBoxes)=>({id:"test",grid:1,groups:{Body:joint,Head:joint},restBoxes});
const repairOverlaps=true;

test("Overlapping insert preserves uncovered area, interpolated UVs and winding",()=>{
  const input=scene(plate,layer);
  const original=buildMesh(input),mesh=buildMesh(input,{repairOverlaps});
  assert.equal(mesh.repaired,2);
  assert.deepEqual(coplanarPairs(mesh),[]);
  assert.deepEqual(original.atlas,mesh.atlas);
  const upper=f=>f.n[1]>.99;
  const base=original.faces.find(upper);
  let total=0;
  for(const f of mesh.faces.filter(upper)){
    const [a,...points]=f.world;
    for(let i=1;i<points.length;i++){
      const b=points[i-1],c=points[i];
      const area=((b[2]-a[2])*(c[0]-a[0])-(b[0]-a[0])*(c[2]-a[2]))/2;
      assert.ok(area>0);
      total+=area;
    }
    if(f.box===1){assert.equal(f.mat,"metal");continue}
    for(const [i,p] of f.world.entries()){
      nearList(f.local[i],p);
      const expected=base.uv[0].map((v,k)=>{
        const axis=[0,2].find(j=>base.world[0][j]!==base.world[1][j]);
        const j=k===0?axis:2-axis;
        const end=k===0?1:3;
        return v+(base.uv[end][k]-v)*(p[j]-base.world[0][j])/(base.world[end][j]-base.world[0][j]);
      });
      nearList(f.uv[i],expected);
    }
  }
  near(total,16);
  const glb=toGLB(input,{mesh});
  assert.equal(fromGLB(glb).triangles.length,unityScene(input,undefined,mesh).triangles);
  assert.deepEqual(glb,toGLB(input,{repairOverlaps}));
});

test("Coincident rotated bevels are removed, but moving joints and touching edges survive",()=>{
  const box={...plate,cf:eulerZYX(13,27,42),finish:{bevel:.22,metal:.4,rough:.4,wear:.3}};
  assert.equal(coplanarPairs(buildMesh(scene(box,box)),{allPlanes:true}).length,26);
  const mesh=buildMesh(scene(box,box),{repairOverlaps});
  assert.deepEqual(coplanarPairs(mesh,{allPlanes:true}),[]);
  assert.equal(mesh.repaired,26);
  assert.equal(mesh.faces.length,26);
  assert.ok(mesh.faces.every(f=>f.box===1));
  assert.equal(buildMesh(scene(box,{...box,group:"Head"}),{repairOverlaps}).repaired,0);
  assert.equal(buildMesh(scene(plate,{...plate,cf:translation(4,0,0)}),{repairOverlaps}).repaired,0);
});

test("Studio cleans both levels without modifying source blocks or changing disabled exports",t=>{
  const root=tempProject("overlap",{
    "art/catalog.json":JSON.stringify({models:{rock:{kind:"prop",file:"rock.bbt"}}}),
    "art/rock.bbt":"model rock\npalette primary #778899\ngroup Body 0 0 0\nbox Body base 0 0 0 6 1 6 primary\nbox Body top 1 0 1 3 1 3 primary metal\n"
  },{generation:{jobs:{pile:{kind:"assembly",seed:2,parts:[{name:"stone",choices:["rock"]}],lod:{fill:.9,minVolume:0,screen:.2}}}}});
  t.after(()=>removeProject(root));
  const build=repairOverlaps=>buildVariant({id:"pile",mode:"sharp",view:"34",repairOverlaps},root);
  const before=build(false),after=build(true);
  assert.deepEqual(after.repairs,{full:2,lod1:2});
  assert.deepEqual(before.parts,after.parts);
  for(const suffix of ["",".lod1"]){
    const id="pile"+suffix;
    assert.notEqual(before.files[id+".glb"],after.files[id+".glb"]);
    const glb=fromGLB(Buffer.from(after.files[id+".glb"],"base64"));
    const unity=JSON.parse(Buffer.from(after.files[id+".vhkscene"],"base64"));
    assert.equal(glb.triangles.length,unity.triangles);
  }
  assert.deepEqual(build().files,before.files);
  assert.throws(()=>build("yes"),/repairOverlaps/);
});
