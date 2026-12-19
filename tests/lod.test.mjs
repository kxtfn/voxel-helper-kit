import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PROBE_BBT,tempProject,removeProject,nearList} from "./support.mjs";
import {distantScene} from "../tools/lod.mjs";
import {assetFiles,loadCatalog} from "../tools/catalog.mjs";
import {fromGLB} from "../tools/bb2glb.mjs";
import {unityScene} from "../tools/bb2unity.mjs";
import {robloxScene} from "../tools/roblox.mjs";

const lod={screen:.371234567,fill:1,minVolume:0};
const config=settings=>({file:"voxel.config.json",generation:{jobs:{sample:{lod:settings}}}});

test("LOD merging uses relative fill and contact tolerances at every grid scale",()=>{
  for(const grid of [1,1e-4,1e-9,1e4]){
    const box=(x,y)=>({group:"A",size:[grid,grid,grid],cf:[x*grid,y*grid,0,1,0,0,0,1,0,0,0,1]});
    const count=(x,y)=>distantScene({id:"sample",grid,restBoxes:[box(0,0),box(x,y)]},config(lod)).restBoxes.length;
    assert.equal(count(1,.5),2,"partial face at grid "+grid);
    assert.equal(count(1,0),1,"full face at grid "+grid);
    assert.equal(count(1.001,0),2,"gap at grid "+grid);
  }
});

test("LOD thresholds must remain strictly inside (0,1) in Unity float32",()=>{
  for(const screen of [0,1,1-Number.EPSILON,1e-50,"0.3",NaN]){
    assert.throws(()=>distantScene({id:"sample",restBoxes:[]},config({...lod,screen})),/sample.*screen/);
  }
});

test("LOD uses the project grid when a scene inherits its scale",()=>{
  const box=(x,s)=>({group:"A",size:[s,s,s],cf:[x,0,0,1,0,0,0,1,0,0,0,1]});
  const scene={id:"sample",restBoxes:[box(0,1),box(3,.5),box(6,.25)]};
  const cfg={...config({...lod,minVolume:1}),defaultGrid:.5};
  assert.deepEqual(distantScene(scene,cfg).restBoxes,scene.restBoxes.slice(0,2));
  assert.deepEqual(distantScene({...scene,grid:1},cfg).restBoxes,scene.restBoxes.slice(0,1));
});

test("GLB, Unity and Roblox preserve the same LOD screen fraction and bind pose",t=>{
  const scale=3.25;
  const root=tempProject("lod-pair",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt",subdivision:2}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{targets:{unity:{unitsPerStud:scale}},generation:{jobs:{
    sample:{kind:"assembly",seed:1,parts:[{name:"part",choices:["probe"],scale:1.75,at:[2,3,-4],yaw:90}],lod}
  }}});
  t.after(()=>removeProject(root));
  const catalog=loadCatalog(root);
  const {scene,base,files}=assetFiles("sample",catalog,root);
  const rb=robloxScene(scene,root);
  assert.equal(rb.lod.screen,lod.screen);
  assert.equal(unityScene(distantScene(scene,root),root).lodScreen,lod.screen);
  for(const suffix of ["",".lod1"]){
    const data=files[base+suffix+".glb"],glb=fromGLB(data);
    const json=JSON.parse(data.toString("utf8",20,20+data.readUInt32LE(12)));
    const unity=JSON.parse(files[base+suffix+".vhkscene"]);
    assert.equal(json.extras?.lodScreen,suffix?lod.screen:undefined);
    assert.equal(unity.lodScreen,json.extras?.lodScreen);
    assert.equal(glb.triangles.length,unity.triangles);
    for(const joint of rb.joints){
      const node=glb.nodes.find(n=>n.name===joint.name);
      nearList(node.world,joint.pivot);
      const target=unity.nodes.find(n=>n.name===joint.name);
      nearList(target.offset,node.translation.map((v,k)=>v*scale*(k===2?-1:1)));
    }
  }
});
