import test from "node:test";
import assert from "node:assert/strict";
import { tempProject, removeProject, RULES_RAW } from "./support.mjs";
import { configOf,normalizeConfig } from "../tools/config.mjs";
import { loadCatalog,main } from "../tools/catalog.mjs";
import { buildMesh,coplanarPairs } from "../tools/scene.mjs";
import { fromGLB, toGLB } from "../tools/bb2glb.mjs";
import { unityScene } from "../tools/bb2unity.mjs";
import { decodePNG } from "../tools/voxel_render.mjs";
import { studioFrame } from "../tools/studio.mjs";
import { partEditor } from "../tools/parts.mjs";
import { buildVariant } from "../tools/workbench.mjs";
import { viewFor } from "../tools/art_preview.mjs";

const sample = { metal: 0.6, rough: 0.3, wear: 0.7, mask: "g" };
function fixture(t) {
  const panel = { file: "panel.bbt", kind: "prop", finish: "steel" };
  const host = { name: "floor", asset: "panel" };
  const side = { name: "pillar", asset: "panel", at: [3,1,0] };
  const dir = tempProject("surfaces", {
    "art/catalog.json": JSON.stringify({ models: { panel }, layouts: {
      fixed: [host, side], moving: [host, { ...side, orbit: { seconds: 2, radius: 0, bob: 1 } }],
    } }),
    "art/panel.bbt": "model panel\npalette primary #445588 glow #32ABEC\ngroup Body 0 0 0\nbox Body plate 0 0 0 6 1 4 primary\nbox Body tip 0 0 4 1 1 1 glow neon\n",
  }, { finishes: { steel: { primary: sample } } });
  t.after(() => removeProject(dir));
  return { dir, ...loadCatalog(dir) };
}

test("Local finish overrides global edges and separates scratches and chips from grain",t=>{
  const {dir}=fixture(t),cfg=configOf(dir);
  const render=(chips,scratches)=>{
    const editor=partEditor([{key:"panel/Body/plate",finish:{bevel:0,detail:0,chips,scratches}}],assert.fail);
    const scene=loadCatalog({...cfg,edges:{...cfg.edges,mode:"micro",micro:.1}},editor.transform,editor.trace).build("fixed");
    editor.finish();
    assert.equal(scene.restBoxes[0].finish.bevel,0);
    assert.equal(scene.restBoxes[0].finish.metal,sample.metal);
    assert.equal(scene.restBoxes[1].finish,undefined);
    return buildMesh(scene).maps;
  };
  const clean=render(0,0),chips=render(1,0),scratches=render(0,1);
  assert.notDeepEqual(clean.normal,chips.normal);
  assert.notDeepEqual(clean.normal,scratches.normal);
  assert.notDeepEqual(clean.orm,chips.orm);
  assert.deepEqual(clean.orm,scratches.orm);
  assert.deepEqual(clean,render(0,0));
});

const oak={title:"Oak",pattern:"wood",tint:"#A17848",mix:.6,metal:0,rough:.62,wear:.5,detail:.8};
test("Patterned neon emits its actual tinted albedo at different atlas resolutions",t=>{
  const scene=fixture(t).build("panel");
  scene.restBoxes=scene.restBoxes.map(b=>({...b,finish:oak}));
  for(const texelsPerUnit of [1,2,4,8]){
    const mesh=buildMesh(scene,{texelsPerUnit});
    const neon=mesh.faces.filter(f=>f.mat==="neon");
    assert.ok(neon.length);
    for(const {rect:{x,y,w,h}} of neon){
      for(let j=y-1;j<=y+h;j++)for(let i=x-1;i<=x+w;i++){
        const o=(j*mesh.atlas.width+i)*4;
        const color=mesh.atlas.rgba.subarray(o,o+4);
        assert.deepEqual(mesh.maps.emission.subarray(o,o+4),color);
        assert.deepEqual(mesh.maps.studio.subarray(o,o+4),color);
      }
    }
  }
});
test("Material library validates references and permits slot overrides",()=>{
  const config=(m,material)=>normalizeConfig({...RULES_RAW,materials:{oak:m},
    finishes:{board:{primary:{material,rough:.37}}}});
  const cfg=config(oak,"oak");
  assert.equal(cfg.finishes.board.primary.rough,.37);
  assert.equal(cfg.finishes.board.primary.pattern,"wood");
  assert.equal(cfg.materials.oak.rough,.62);
  assert.throws(()=>config(oak,"missing"),/finishes.board.primary.*missing/);
  for(const patch of [{mix:-1},{pattern:"bad"},{tint:"red"},{metal:2}])
    assert.throws(()=>config({...oak,...patch},"oak"),/materials.oak/);
});

test("Material wear is confined to exposed edges and texture patterns are distinct",t=>{
  const scene=fixture(t).build("panel");
  const plate=scene.restBoxes[0];
  const render=(pattern,wear)=>buildMesh({...scene,restBoxes:[{...plate,finish:{...oak,pattern,wear}}]});
  const clean=render("wood",0),worn=render("wood",1);
  const {x,y,w,h}=clean.faces.find(f=>f.n[1]>0).rect;
  let edges=0,inside=0;
  for(let i=0;i<w;i++)for(let j=0;j<h;j++){
    const o=((y+j)*clean.atlas.width+x+i)*4;
    const edge=Math.min(i,j,w-1-i,h-1-j);
    if(edge>=2){
      assert.equal(clean.atlas.rgba[o],worn.atlas.rgba[o]);
      assert.equal(clean.maps.orm[o+1],worn.maps.orm[o+1]);inside++;
    }else if(clean.atlas.rgba[o]!==worn.atlas.rgba[o])edges++;
  }
  assert.ok(edges&&inside);
  const patterns=["wood","brushed","leather","weave","stone","polished"];
  assert.equal(new Set(patterns.map(p=>Buffer.from(render(p,0).maps.normal).toString("base64"))).size,patterns.length);
});

test("Block material and local edits export matching GLB and Unity maps",t=>{
  const cfg={...configOf(fixture(t).dir),materials:{oak}};
  const key="panel/Body/plate";
  const build=(material,finish)=>buildVariant({id:"panel",mode:"sharp",view:"front",edits:[{key,material,finish}]},cfg);
  const v=build("oak",{metal:.5});
  assert.deepEqual(v.files,build("oak",{metal:.5}).files);
  assert.notEqual(v.files["panel.orm.png"],build("oak").files["panel.orm.png"]);
  const bytes=Buffer.from(v.files["panel.glb"],"base64"),{json}=fromGLB(bytes);
  const unity=JSON.parse(Buffer.from(v.files["panel.vhkscene"],"base64"));
  for(const layer of ["orm","normal","emission"]){
    const view=json.bufferViews[json.images.find(i=>i.name===layer).bufferView];
    const start=28+bytes.readUInt32LE(12)+view.byteOffset;
    assert.equal(bytes.subarray(start,start+view.byteLength).toString("base64"),unity[layer]);
  }
  assert.throws(()=>build("missing"),/panel\/Body\/plate: invalid material/);
});

test("Surface inputs include file, finish and field in diagnostics", () => {
  for (const patch of [{ detail:-1 }, { bevel:1 }, { detail:"1" }, { metal: 2 }, { wear: -1 }, { mask: "z" }, { rough: "0" }]) {
    const finishes = { steel: { primary: { ...sample, ...patch } } };
    assert.throws(() => normalizeConfig({ ...RULES_RAW, finishes }), /voxel.config.json: finishes.steel.primary/);
  }
});

test("Contact occlusion changes at a fixed joint, excludes independently moving parts and leaves albedo clean", t => {
  const { build } = fixture(t);
  const a = buildMesh(build("fixed")), b = buildMesh(build("moving"));
  const top = a.faces.find(f => f.group === "floor.Body" && f.n[1] > 0 && !f.mat);
  const { x,y,w,h } = top.rect;
  const pixels = [];
  for (let j=y; j<y+h; j++) for (let i=x; i<x+w; i++) pixels.push((j*a.atlas.width+i)*4);
  assert.ok(pixels.some(o => a.maps.orm[o] < 255));
  assert.ok(pixels.every(o => b.maps.orm[o] === 255));
  assert.ok(pixels.every(o => a.maps.orm[o+2] === 153 && a.maps.mask[o+1] === 255));
  assert.ok(pixels.some(o => a.maps.normal[o] !== 128));
  assert.deepEqual(a.atlas.rgba,b.atlas.rgba);
  assert.notDeepEqual(a.maps.studio,b.maps.studio);
});

test("GLB and Unity use matching ORM, normal and emissive maps; preview lighting stays local", t => {
  const { build, dir } = fixture(t);
  const scene = build("panel"), mesh = buildMesh(scene), bytes = toGLB(scene);
  const { json } = fromGLB(bytes), unity = unityScene(scene,dir);
  const offset = 28 + bytes.readUInt32LE(12);
  for (const name of ["normal","orm","emission"]) {
    const view = json.bufferViews[json.images.find(i=>i.name === name).bufferView];
    const png = bytes.subarray(offset+view.byteOffset,offset+view.byteOffset+view.byteLength);
    assert.equal(png.toString("base64"),unity[name]);
    assert.deepEqual([...decodePNG(png).rgba],[...mesh.maps[name]]);
  }
  assert.equal(json.materials[0].occlusionTexture.index, 1);
  assert.equal(json.materials[0].normalTexture.index, 2);
  assert.ok(unity.mask && !unity.studio);
  assert.ok(mesh.maps.emission.some((v,i)=>i%4===0 && v>0));
  const frame = bloom => studioFrame(mesh,scene.restBoxes,scene.restBoxes,viewFor(scene.restBoxes,"34"),
    { width:128, height:128, edges:false, bloom });
  assert.notDeepEqual(frame(true).rgba,frame(false).rgba);
  assert.deepEqual(toGLB(scene),bytes);
  assert.equal(buildMesh(scene,{textured:false}).maps,undefined);
});

test("Bevel is a closed mesh with a flat normal texture at zero detail",t=>{
  const scene=fixture(t).build("fixed");
  const plate=scene.restBoxes[0];
  scene.restBoxes=[{...plate,finish:{...sample,bevel:.3,detail:0}}];
  const mesh=buildMesh(scene);
  assert.equal(mesh.triangles,44);
  assert.equal(mesh.faces.length,26);
  const edges=new Map();
  for(const f of mesh.faces){
    const {x,y}=f.rect;
    const k=4*(y*mesh.atlas.width+x);
    assert.deepEqual([...mesh.maps.normal.slice(k,k+3)],[128,128,255]);
    for(let i=0;i<f.local.length;i++){
      const edge=[f.local[i],f.local[(i+1)%f.local.length]].map(String).sort().join("|");
      edges.set(edge,(edges.get(edge)??0)+1);
    }
  }
  assert.ok([...edges.values()].every(n=>n===2));
  assert.equal(fromGLB(toGLB(scene,{mesh})).triangles.length,44);
  assert.equal(unityScene(scene,undefined,mesh).triangles,44);
  assert.deepEqual(coplanarPairs(mesh),[]);
  scene.restBoxes.push(scene.restBoxes[0]);
  assert.equal(coplanarPairs(buildMesh(scene)).length,6);
});

test("Edge modes combine project defaults and overrides without touching cached source materials",t=>{
  const {dir}=fixture(t),cfg=configOf(dir);
  const source=cfg.finishes.steel.primary;
  source.bevel=.4;
  for(const [mode,expected] of [["sharp",0],["micro",.05],["soft",.4],["custom",.17]]){
    const settings={...cfg,edges:{mode,micro:.05,custom:.3,assets:{panel:.17}}};
    const scene=loadCatalog(settings).build("fixed");
    assert.equal(scene.restBoxes[0].finish.bevel,expected);
    assert.equal(scene.restBoxes[1].finish,undefined);
    assert.equal(source.bevel,.4);
  }
  assert.equal(loadCatalog(cfg).build("fixed").restBoxes[0].finish.bevel,0);
  assert.throws(()=>main(["fixed","--edges","../escape"],cfg),/edges/);
  assert.throws(()=>loadCatalog({...cfg,edges:{mode:"custom",assets:{absent:0}}}),/absent/);
  for(const edges of [{mode:"wrong"},{mode:"micro"},{mode:"sharp",custom:1},{mode:"custom",custom:0,assets:{a:-1}}])
    assert.throws(()=>normalizeConfig({...RULES_RAW,edges}),/edges/);
});
