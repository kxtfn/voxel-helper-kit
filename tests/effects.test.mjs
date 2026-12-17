import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { tempProject,removeProject,nearList } from "./support.mjs";
import { auraGeometry } from "../tools/aura.mjs";
import { effect,main } from "../tools/effects.mjs";
import { ribbon, triangles } from "../tools/effect_preview.mjs";
import { configOf } from "../tools/config.mjs";
import { renderTriangles } from "../tools/voxel_render.mjs";

const spec = { seconds:1, fps:8, seed:9, radius:7, colors:["#00DDFF","#FFF0AB","#123456"],
  sparks:7, rings:2, shards:3, cue:{scene:"a",clip:"wave",phase:0.4,group:"arm",offset:[1,2,-3]} };

test("VFX export is deterministic and converts Unity coordinates back for preview",t=>{
  const root = tempProject("effects",{"art/effects.json":JSON.stringify({flare:spec})},
    {targets:{unity:{unitsPerStud:3}}});
  t.after(()=>removeProject(root));
  const cfg = configOf(root);
  main(["--all"],root);
  const path = cfg.paths.export+"/effects/flare.vhkfx";
  const fx = JSON.parse(readFileSync(path,"utf8"));
  assert.equal(fx.frames.length,8);
  nearList(fx.cue.offset,[3,6,9].map(v=>v*cfg.defaultGrid),1e-5);
  for (const f of fx.frames) {
    assert.equal(f.xyz.length,f.rgba.length*9);
    assert.ok(f.xyz.every(Number.isFinite));
  }
  const first = triangles(fx.frames[0],[1,2,3],3)[0];
  nearList(first.p[0],[1+spec.radius*cfg.defaultGrid*0.12,2,3],1e-5);
  assert.equal(first.color,"#00ddff");
  assert.notDeepEqual(fx.frames[0],effect("flare",{...spec,seed:10},cfg).frames[0]);
  main(["flare","--check"],root);
  writeFileSync(path,"stale");
  assert.throws(()=>main(["--all","--check"],root),/flare.vhkfx/);
  assert.equal(readFileSync(path,"utf8"),"stale");
});

test("VFX rejects bad cue, dimensions, unsafe expansion and output paths",()=>{
  for (const patch of [{rings:-1},{fps:0},{seed:0.1},{radius:0},{colors:[]},
    {cue:{...spec.cue,phase:1}},{sparks:1e9}])
    assert.throws(()=>effect("flare",{...spec,...patch}),/effects.json: flare/);
  assert.throws(()=>effect("../bad",spec),/invalid effect name/);
});

test("Additive layers combine and are occluded behind solid geometry",()=>{
  const draw = tris => {
    const {rgba} = renderTriangles(tris,{eye:[0,0,-4],target:[0,0,0],fov:40},
      {width:16,height:16,background:"#000000",shadow:false,edges:false});
    return Array.from(rgba.slice(544,547));
  };
  const plane = (z,color) => ({p:[[-2,-2,z],[2,-2,z],[0,2,z]],n:[0,0,-1],neon:true,color});
  const a = {...plane(0,"#ff0000"),additive:0.5}, b = {...plane(1,"#00ff00"),additive:0.5};
  assert.deepEqual(draw([a,b]),draw([b,a]));
  assert.ok(draw([a,b])[0]>0 && draw([a,b])[1]>0);
  const wall = plane(-1,"#0000ff");
  assert.deepEqual(draw([wall,a,b]),draw([wall]));
});

test("Aura closes at one period and stays within the export budget",()=>{
  const aura = {...spec,kind:"aura",height:20,cue:{...spec.cue,phase:0}};
  const fx = effect("ward",aura);
  assert.equal(fx.loop,true);
  assert.equal(fx.frames.length,8);
  assert.notDeepEqual(fx.frames[0],fx.frames.at(-1));
  assert.deepEqual(fx,effect("ward",aura));
  const points = t=>{
    const values = [];
    auraGeometry(aura,t,(...args)=>values.push(...args.flat()),()=>0.37);
    return values;
  };
  nearList(points(0),points(1));
  assert.throws(()=>effect("ward",{...aura,height:0}),/height/);
  assert.throws(()=>effect("ward",{...aura,shards:20000}),/too many/);
});

test("Ribbon follows sampled motion only during its active window and fades after release",()=>{
  const trail = {start:0.2,end:0.6,width:2,seconds:0.25};
  const fx = effect("cast",{...spec,trail});
  const sample = t=>ribbon(fx.trail,t,1,u=>[u,0,0],1);
  assert.equal(sample(0.1).length,0);
  assert.equal(sample(0.86).length,0);
  assert.equal(sample(0.5).at(-1).color,spec.colors[0].toLowerCase());
  nearList([sample(0.5).at(-1).p[2][0],sample(0.7).at(-1).p[2][0]],[0.5,0.6]);
  assert.ok(sample(0.7).at(-1).additive < sample(0.5).at(-1).additive);
  for (const patch of [{cue:undefined},{kind:"aura",height:10},{trail:{...trail,end:0.1}}])
    assert.throws(()=>effect("cast",{...spec,trail,...patch}),/trail/);
});
