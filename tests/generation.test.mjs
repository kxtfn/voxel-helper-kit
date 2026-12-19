import { review } from "../tools/quality.mjs";
import { outfits } from "../tools/wardrobe.mjs";
import { configOf } from "../tools/config.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { Script } from "node:vm";
import { tempProject,removeProject,nearList } from "./support.mjs";
import { loadCatalog,main } from "../tools/catalog.mjs";
import { gallery } from "../tools/gallery.mjs";
import { buildMesh } from "../tools/scene.mjs";
import { fromGLB } from "../tools/bb2glb.mjs";

const map = {kind:"ruins",seed:32,cells:17,step:2,height:2,floor:"cube",decor:["gem"],spacing:2,batch:true};
const kit = {kind:"loadout",rarity:"common",seed:5,title:"</script> & test",
  parts:[{name:"host",choices:["cube"],fit:[2,3,4],dyed:true}]};
function setup(t,jobs) {
  const bbt=id=>"model "+id+"\npalette primary #887755\ngroup Body 0 0 0\nbox Body cube -1 0 -1 2 2 2 primary\n";
  const models={
    cube:{kind:"prop",file:"cube.bbt",sockets:{top:{at:[1,2,1],group:"Body",slot:"slot"}}},
    gem:{kind:"equipment",file:"gem.bbt",slot:"slot"}
  };
  const styles={common:{palettes:[{primary:"#AA0000"}],addons:{cube:{socket:"top",choices:["gem"]}}}};
  const root=tempProject("generator",{
    "art/catalog.json":JSON.stringify({models}),"art/cube.bbt":bbt("cube"),"art/gem.bbt":bbt("gem")
  },{generation:{styles,jobs}});
  t.after(()=>removeProject(root));
  return root;
}

test("Connected maps preserve the floor and remove internal faces when batched",t=>{
  const c=loadCatalog(setup(t,{world:map,source:{...map,batch:false},other:{...map,seed:7}}));
  const entries=c.records.world.entries;
  assert.deepEqual(entries,c.records.source.entries);
  assert.notDeepEqual(entries,c.records.other.entries);
  const seen=new Set();
  for(const {asset,at:[x,y,z]} of entries){
    if(asset!=="cube")continue;
    assert.equal(y,0);
    assert.ok(!seen.size || [[x-2,z],[x+2,z],[x,z-2],[x,z+2]].some(p=>seen.has(String(p))));
    seen.add(String([x,z]));
  }
  assert.equal(seen.size,map.cells);
  const a=c.build("world"),b=c.build("source");
  assert.deepEqual(a.restBoxes.map(b=>b.cf),b.restBoxes.map(b=>b.cf));
  assert.equal(Object.keys(a.groups).length,1);
  assert.ok(buildMesh(a).triangles<buildMesh(b).triangles);
});

test("Fit scales sockets, optional trim follows the host and colors stay local",t=>{
  const c=loadCatalog(setup(t,{outfit:kit})), scene=c.build("outfit");
  nearList(scene.groups["hostTrim.Body"].pivot,[2,6,4]);
  nearList(scene.restBoxes[0].size,[4,6,8].map(v=>v*scene.grid));
  assert.notEqual(scene.restBoxes[0].color,c.build("cube").restBoxes[0].color);
  assert.deepEqual(c.build("outfit"),scene);
});

test("Generation rejects name collisions, bad rarity, invalid dimensions and unknown assets",t=>{
  for (const [jobs,pattern] of [
    [{Cube:kit},/duplicate/],[{bad:{...map,cells:0}},/cells/],
    [{bad:{...kit,rarity:"absent"}},/rarity/],
    [{bad:{...kit,parts:[{name:"x",choices:["typo"]}]}},/unknown asset/],
    [{bad:{...kit,parts:[{...kit.parts[0],fit:[0,1,1]}]}},/fit/],
  ]) assert.throws(()=>loadCatalog(setup(t,jobs)).build("bad"),pattern);
});

test("Offline gallery embeds the exact GLB and escapes titles, including closing tags",t=>{
  const root=setup(t,{outfit:kit});
  main(["outfit"],root);
  const path=gallery(root);
  gallery(root,true);
  const html=readFileSync(path,"utf8");
  const script=html.split("<script>")[1].split("</script>")[0];
  new Script(script);
  const [item]=JSON.parse(script.match(/const items=(.*);/)[1]);
  assert.equal(item.name,kit.title);
  const glb=Buffer.from(item.bytes,"base64");
  assert.deepEqual(glb,readFileSync(root+"/out/export/catalog/outfit.glb"));
  assert.equal(item.triangles,fromGLB(glb).triangles.length);
});

test("Quality rejects stale LOD thresholds even when geometry still matches",t=>{
  const root=setup(t,{gear:{...kit,lod:{fill:1,minVolume:0,screen:.3}}});
  main(["gear"],root);
  const catalog=loadCatalog(root);
  const check=()=>review("gear",catalog,root);
  check();
  const base=root+"/out/export/catalog/gear.lod1";
  const source=JSON.parse(readFileSync(base+".vhkscene"));
  writeFileSync(base+".vhkscene",JSON.stringify({...source,lodScreen:.4}));
  assert.throws(check,/gear\.lod1\.vhkscene: expected lodScreen/);
  writeFileSync(base+".vhkscene",JSON.stringify(source));
  const bytes=readFileSync(base+".glb");
  const at=bytes.indexOf('"lodScreen":0.3');
  assert.ok(at>=20);
  bytes.write('"lodScreen":0.4',at);
  writeFileSync(base+".glb",bytes);
  assert.throws(check,/gear\.lod1\.glb: expected extras.lodScreen/);
});

test("Gallery keeps the exact separate GLB and preview for distant models",t=>{
  const root=setup(t,{gear:{...kit,lod:{fill:1,minVolume:0,screen:.3}}});
  main(["gear"],root);
  const html=readFileSync(gallery(root),"utf8");
  const [item]=JSON.parse(html.match(/const items=(.*);/)[1]);
  const elements=preview(html);
  assert.equal(elements["#save"].download,"gear.glb");
  elements["#detail"].click();
  assert.equal(elements["#save"].download,"gear.lod1.glb");
  assert.equal(elements["#still"].src,"data:image/png;base64,"+item.lod.preview);
  elements["#detail"].click();
  assert.equal(elements["#save"].download,"gear.glb");
  URL.revokeObjectURL(elements["#save"].href);
  const base=root+"/out/export/catalog/gear.lod1";
  assert.deepEqual(Buffer.from(item.lod.bytes,"base64"),readFileSync(base+".glb"));
  assert.deepEqual(Buffer.from(item.lod.preview,"base64"),readFileSync(base+".png"));
  assert.equal(item.lod.triangles,fromGLB(Buffer.from(item.lod.bytes,"base64")).triangles.length);
});

function preview(html){
  const elements={};
  const element=()=>({
    children:[],classList:{toggle(){}},getContext:()=>null,
    add(){},append(n){this.children.push(n)},replaceChildren(){this.children=[]},
    get firstChild(){return this.children[0]},click(){return this.onclick()}
  });
  const document={body:{dataset:{}},querySelector:s=>elements[s]??=element(),createElement:element};
  const script=new Script(html.split("<script>")[1].split("</script>")[0]);
  script.runInNewContext({document,Option:class{},Image:class{},Blob,URL,atob,requestAnimationFrame(){},console:{error(){}}});
  return elements;
}

test("Wardrobe switches the active model, thumbnail and Unity download while keeping LOD",t=>{
  const root=setup(t,{actor:{...kit,parts:[...kit.parts,{name:"crest",attach:"host.top",choices:["gem"]}],
    lod:{fill:1,minVolume:0,screen:.3}}});
  const cfg=configOf(root);
  const file=cfg.paths.catalog;
  const source=JSON.parse(readFileSync(file,"utf8"));
  source.models.jewel={...source.models.gem,file:"jewel.bbt"};
  writeFileSync(file,JSON.stringify(source));
  writeFileSync(root+"/art/jewel.bbt",readFileSync(root+"/art/gem.bbt","utf8").replace("model gem","model jewel"));
  delete cfg.generation.styles.common.addons;
  cfg.generation.wardrobe={heroes:["actor"],slots:{crest:{title:"Crest",items:{
    jewel:{title:"Jewel",scale:.5},gem:{title:"Gem",scale:1}}}}};
  const wardrobe=outfits(cfg);
  const ids=Object.keys(wardrobe.generation.jobs);
  assert.deepEqual(ids,["actor-gem","actor-jewel"]);
  assert.deepEqual(cfg.generation.jobs.actor.parts[1].choices,["gem"]);
  main(ids,wardrobe);
  const html=readFileSync(gallery(wardrobe,false,true),"utf8");
  const elements=preview(html);
  const [label,unity]=elements["#outfit"].children;
  const picker=label.firstChild;
  assert.equal(elements["#save"].download,"actor-gem.glb");
  elements["#detail"].click();
  picker.value="jewel";
  picker.onchange();
  assert.equal(elements["#save"].download,"actor-jewel.lod1.glb");
  assert.equal(unity.href,"catalog/actor-jewel.lod1.vhkscene");
  assert.equal(elements["#still"].src,"data:image/png;base64,"+
    readFileSync(wardrobe.paths.export+"/catalog/actor-jewel.lod1.png","base64"));
  URL.revokeObjectURL(elements["#save"].href);
  cfg.generation.wardrobe.slots.crest.items.gem.scale=0;
  assert.throws(()=>outfits(cfg),/crest.*gem/);
});

test("An assembly preserves orbit clips and detects damaged Unity indices",t=>{
  const job={kind:"assembly",seed:2,satin:true,parts:[
    {name:"stone",choices:["cube"]},
    {name:"spark",choices:["gem"],orbit:{radius:3,bob:1,seconds:2}}
  ]};
  const root=setup(t,{hall:job});
  main(["hall"],root);
  const catalog=loadCatalog(root);
  assert.deepEqual(review("hall",catalog,root).exports[0].clips,["hall"]);
  const path=root+"/out/export/catalog/hall.vhkscene";
  const data=JSON.parse(readFileSync(path,"utf8"));
  assert.equal(data.satin,true);
  data.nodes.find(n=>n.parts.length).parts[0].indices[0]=-1;
  writeFileSync(path,JSON.stringify(data));
  assert.throws(()=>review("hall",catalog,root),/invalid geometry/);
  job.parts[1].choices=["unknown"];
  assert.throws(()=>loadCatalog(setup(t,{hall:job})),/unknown asset for spark/);
});

test("Named fittings swap both sides and bind the chosen action",t=>{
  const parts=["left","right"].map(name=>({name,attach:"host.top",choices:["gem"]}));
  const root=setup(t,{actor:{...kit,parts},swing:{...kit,extra:[{name:"Strike"}]}});
  const cfg=configOf(root);
  cfg.generation.fittings={armor:{heroes:["actor"],slots:{left:{targets:["left","right"],
    items:{blade:{title:"Blade",scale:.9,action:"swing"}}}}}};
  const job=outfits(cfg,"armor").generation.jobs["actor-blade"];
  assert.deepEqual(job.parts.map(p=>p.choices),[["blade"],["blade"]]);
  assert.equal(job.extra[0].name,"Strike");
  assert.throws(()=>outfits(cfg,"../escape"),/invalid wardrobe/);
  cfg.generation.fittings.armor.slots.left.items.blade.action="missing";
  assert.throws(()=>outfits(cfg,"armor"),/unknown action/);
});
