import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inlay } from "../tools/inlay.mjs";
import { relief,stamp } from "../tools/relief.mjs";
import { tempProject,removeProject } from "./support.mjs";
import { colorways } from "../tools/colorways.mjs";
import { decodePNG } from "../tools/voxel_render.mjs";

const fail=msg=>{throw Error(msg)};
const ink={g:["accent",2],x:["glow",1,"neon"]};
const layer={name:"rune",at:[1,2,3],rows:["gg.x","gg.."]};
test("Masks merge contiguous runs and preserve depth, orientation and neon",()=>{
  assert.deepEqual(stamp(layer,ink,fail),["box Body rune_0 1 2 1 2 2 2 accent","box Body rune_1 4 3 2 1 1 1 glow neon"]);
  assert.equal(stamp({...layer,axes:"zyx"},ink,fail)[0],"box Body rune_0 -1 2 3 2 2 2 accent");
  assert.throws(()=>stamp({...layer,rows:["g?"]},ink,fail),/row 1/);
  assert.throws(()=>stamp({...layer,axes:"zzx"},ink,fail),/axes/);
});
test("Inlays preserve covered volume once, pick provenance and separate moving groups",()=>{
  const base={group:"Body",cf:[0,0,0,1,0,0,0,1,0,0,0,1],pick:{part:2},size:[4,4,4]};
  const core={...base,pick:{part:3},size:[2,2,2]};
  const boxes=inlay([base,core,{...base,group:"Head"}]);
  assert.equal(boxes.length,8);
  assert.equal(boxes.filter(b=>b.pick.part===2).length,7);
  assert.equal(boxes.reduce((sum,b)=>sum+b.size.reduce((a,n)=>a*n),0),128);
  assert.deepEqual(inlay([base,base]).map(b=>b.sourceIndex),[1]);
  assert.deepEqual(base.size,[4,4,4]);
});
test("Compiled templates export distinct reproducible palettes and full scenes",t=>{
  const root=tempProject("relief",{
    "art/catalog.json":JSON.stringify({models:{gem:{kind:"prop",file:"gem.bbt",inlay:true}}}),
    "art/design.json":JSON.stringify({palette:"accent #DD8844 glow #55FFFF",ink,templates:{gem:[layer]}})
  },{generation:{reliefs:"design.json",jobs:{badge:{kind:"assembly",seed:3,parts:[{name:"medal",choices:["gem"]}],
    colorways:{blue:{title:"Blue",tones:{"#DD8844":"#0066AA"}}}}}}});
  t.after(()=>removeProject(root));
  relief(root);relief(root,true);
  const dir=colorways("badge",root);
  colorways("badge",root,true);
  const read=file=>readFileSync(dir+"/"+file);
  assert.notDeepEqual(read("blue.glb"),read("default.glb"));
  assert.equal(JSON.parse(read("blue.vhkscene")).triangles,JSON.parse(read("default.vhkscene")).triangles);
  assert.equal(decodePNG(read("Lineup.png")).width,720);
});
