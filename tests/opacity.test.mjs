import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PROBE_BBT,tempProject,removeProject,RULES_RAW,nearList} from "./support.mjs";
import {normalizeConfig} from "../tools/config.mjs";
import {buildVariant} from "../tools/workbench.mjs";
import {fromGLB} from "../tools/bb2glb.mjs";
import {renderTriangles} from "../tools/voxel_render.mjs";

const glass={title:"Glass",pattern:"polished",mix:0,tint:"#FFFFFF",metal:0,rough:.1,wear:0,detail:0,opacity:.35};
test("Crossing transparent sheets blend in ray order across triangulation and tile boundaries",()=>{
  const sheet=(slope,rgb)=>({p:[[-2,-2,-slope],[2,-2,slope],[2,2,slope],[-2,2,-slope]],
    n:[-slope/2,0,1],opacity:.5,texture:{width:1,height:1,rgba:[...rgb,255],lit:true},
    uv:[[0,0],[1,0],[1,1],[0,1]]});
  const red=sheet(1,[200,0,0]),blue=sheet(-1,[0,0,200]);
  const draw=tris=>renderTriangles(tris,{eye:[0,0,3],target:[0,0,0],fov:36},
    {width:38,height:39,shadow:false,edges:false,background:"#000000"}).rgba;
  const pixels=draw([red,blue]);
  assert.deepEqual(draw([blue,red]),pixels);
  const rotate=arr=>arr.slice(1).concat([arr[0]]);
  assert.deepEqual(draw([red,{...blue,p:rotate(blue.p),uv:rotate(blue.uv)}]),pixels);
  for(let i=0;i<pixels.length;i+=4)
    nearList(pixels.slice(i,i+4),i/4%38<19?[50,0,100,255]:[100,0,50,255]);
});
test("Library materials and slot finishes validate opacity independently",()=>{
  const config=(opacity,override)=>normalizeConfig({...RULES_RAW,materials:{glass:{...glass,opacity}},
    finishes:{test:{primary:{material:"glass",...override}}}});
  assert.equal(config(.35).finishes.test.primary.opacity,.35);
  assert.equal(config(.35,{opacity:0}).finishes.test.primary.opacity,0);
  for(const opacity of [-.01,1.1,null,"0.5",Infinity]){
    assert.throws(()=>config(opacity),/materials.glass.*opacity/);
    assert.throws(()=>config(.35,{opacity}),/finishes.test.primary.opacity/);
  }
});

test("Studio splits transparent originals and copies, preserving opacity through GLB, Unity and LOD",t=>{
  const root=tempProject("opacity",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{materials:{glass},generation:{jobs:{still:{kind:"assembly",seed:1,parts:[{name:"host",choices:["probe"]}],
    lod:{fill:.9,minVolume:0,screen:.2}}}}});
  t.after(()=>removeProject(root));
  const build=opacity=>buildVariant({id:"still",mode:"sharp",view:"front",
    edits:[{key:"probe/Body/torso",material:"glass",copy:{xyz:[4,4,-2,8,5,4],finish:{opacity}}}]},root);
  assert.throws(()=>build(1.1),/probe\/Body\/torso.*opacity/);
  const {files}=build(.6);
  assert.deepEqual(files,build(.6).files);
  for(const id of ["still","still.lod1"]){
    const unity=JSON.parse(Buffer.from(files[id+".vhkscene"],"base64"));
    const glb=fromGLB(Buffer.from(files[id+".glb"],"base64"));
    const parts=unity.nodes.find(n=>n.name==="host.Body").parts;
    assert.deepEqual(parts.map(p=>p.opacity).sort(),[.35,.6]);
    for(const part of parts){
      const m=glb.json.materials.find(m=>m.name===part.material);
      assert.equal(m.alphaMode,"BLEND");
      assert.equal(m.pbrMetallicRoughness.baseColorFactor[3],part.opacity);
      const tris=glb.triangles.filter(tri=>tri.material===part.material);
      assert.equal(tris.length*3,part.indices.length);
      assert.ok(tris.every(tri=>tri.group==="host.Body"&&tri.opacity===part.opacity));
    }
  }
});

test("Transparent textured faces composite over opaque pixels without diagonal seams",()=>{
  const front=(z,opacity,rgb)=>({p:[[-2,-2,z],[2,-2,z],[2,2,z],[-2,2,z]],n:[0,0,1],
    opacity,texture:{width:1,height:1,rgba:[...rgb,255],lit:true},uv:[[0,0],[1,0],[1,1],[0,1]]});
  const a=front(0,1,[0,0,200]),b=front(1,.5,[200,0,0]),c=front(2,.25,[0,200,0]);
  const draw=tris=>renderTriangles(tris,{eye:[0,0,3],target:[0,0,0]},{width:8,height:8,shadow:false,edges:false}).rgba;
  const result=draw([c,a,b]);
  assert.deepEqual(result,draw([a,b,c]));
  assert.deepEqual(draw([a,front(1,0,[255,255,255])]),draw([a]));
  assert.deepEqual(draw([a,front(-1,.8,[255,255,255])]),draw([a]));
  for(let i=0;i<result.length;i+=4)nearList(result.slice(i,i+4),[75,50,75,255]);
});
