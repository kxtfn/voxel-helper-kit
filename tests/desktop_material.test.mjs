import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PROBE_BBT,tempProject,removeProject} from "./support.mjs";
import {loadCatalog} from "../tools/catalog.mjs";
import {partEditor} from "../tools/parts.mjs";
import {previewMaterials} from "../tools/desktop_material.mjs";
import {buildMesh} from "../tools/scene.mjs";
import {studioFrame} from "../tools/studio.mjs";
import {viewFor} from "../tools/art_preview.mjs";
import {toGLB,fromGLB} from "../tools/bb2glb.mjs";
import {unityScene} from "../tools/bb2unity.mjs";
import {robloxScene} from "../tools/roblox.mjs";

const key="probe/Body/torso";
function setup(t){
  const root=tempProject("desktop-material",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT),
  });
  t.after(()=>removeProject(root));
  return finish=>{
    const editor=partEditor([{key,finish}],assert.fail);
    const scene=loadCatalog(root,editor.transform,editor.trace).build("probe");
    const {parts}=editor.finish();
    const selected=new Set([parts.findIndex(p=>p.key===key)]);
    const mesh=buildMesh(scene),camera=viewFor(scene.restBoxes,"front");
    const draw=()=>studioFrame(mesh,scene.restBoxes,scene.restBoxes,camera,{width:96,height:96}).rgba;
    return {scene,mesh,root,parts,selected,camera,draw};
  };
}

test("Desktop preview reads metallic and roughness only on edited texture islands",t=>{
  const build=setup(t);
  const render=(metal,rough)=>{
    const {scene,mesh,camera,selected,draw}=build({metal,rough,wear:0,detail:0});
    const before=mesh.maps.studio.slice();
    previewMaterials(scene,mesh,new Set(),camera);
    assert.deepEqual(mesh.maps.studio,before);
    previewMaterials(scene,mesh,selected,camera);
    for(const {box,rect:{x,y}} of mesh.faces){
      if(selected.has(scene.restBoxes[box].pick.part))continue;
      const start=(x+y*mesh.atlas.width)*4;
      assert.deepEqual(mesh.maps.studio.slice(start,start+4),before.slice(start,start+4));
    }
    return draw();
  };
  assert.notDeepEqual(render(0,0),render(0,1));
  assert.notDeepEqual(render(.55,.35),render(1,.35));
  assert.deepEqual(render(.55,.35),render(.55,.35));
});

test("Desktop highlights never alter GLB or Unity maps, geometry or Roblox transparency",t=>{
  const build=setup(t);
  const {scene,mesh,camera,selected,parts,root}=build({metal:.8,rough:.4,wear:.9,detail:.8,bevel:.15,opacity:.35});
  const plain=build({metal:.8,rough:.4,wear:0,detail:0,bevel:0,opacity:.35});
  assert.ok(mesh.triangles>plain.mesh.triangles);
  const glb=toGLB(scene,{mesh}),unity=unityScene(scene,root,mesh);
  previewMaterials(scene,mesh,selected,camera);
  assert.deepEqual(glb,toGLB(scene,{mesh}));
  assert.deepEqual(unity,unityScene(scene,root,mesh));
  const glass=fromGLB(glb).json.materials.find(m=>m.alphaMode==="BLEND");
  assert.equal(glass.pbrMetallicRoughness.baseColorFactor[3],.35);
  assert.ok(unity.nodes.some(n=>n.parts.some(p=>p.opacity===.35)));
  const roblox=robloxScene(scene,root,parts),block=roblox.blocks.find(b=>b.source===key);
  assert.equal(block.material,"Metal");
  assert.equal(block.opacity,.35);
  assert.ok(roblox.warnings.some(w=>w.includes("Bevels")));
});
