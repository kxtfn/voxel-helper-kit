import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {RULES,tempProject,removeProject} from "./support.mjs";
import {effect} from "../tools/effects.mjs";
import {editorData,editorPage} from "../tools/effect_editor.mjs";

const spec={seconds:1,fps:8,seed:9,radius:7,height:5,colors:["#00DDFF","#FFF0AB","#123456"],
  sparks:3,rings:0,shards:0};
const config={...RULES,generation:{vfx:{poolSize:6,maxLights:2}}};

test("Procedural VFX use the same generator offline and in Node, with explicit Unity lighting budgets",()=>{
  const source=editorPage({}).split("<script>")[1].split("const data=")[0];
  for(const kind of ["fire","smoke","lightning","ice"]){
    const value={...spec,kind,spread:.4,heading:123,light:{range:4,intensity:1.75}};
    const fx=effect("v",value,config);
    assert.equal(fx.poolSize,6);
    assert.equal(fx.light.maxLights,2);
    assert.equal(fx.light.intensity,1.75);
    assert.equal(fx.light.range,4*config.defaultGrid*config.unityUnitsPerStud);
    assert.equal(!!fx.alphaBlend,kind==="smoke");
    assert.ok(fx.frames.every(f=>f.xyz.length===9*f.rgba.length&&f.xyz.length>0&&f.xyz.every(Number.isFinite)));
    assert.notDeepEqual(fx.frames[0],fx.frames.at(-1));
    const bytes=runInNewContext(source+'JSON.stringify(generateEffect("v",value,config))',{value,config});
    assert.equal(bytes,JSON.stringify(fx));
  }
  for(const patch of [{spread:2},{heading:Infinity},{light:{}},{height:-1},{sparks:1e6}])
    assert.throws(()=>effect("v",{...spec,kind:"fire",...patch},config),/effects.json: v/);
  assert.throws(()=>effect("v",spec,{...config,generation:{vfx:{poolSize:-2}}}),/poolSize/);
});

test("Telegraph arcs constrain the warning to the selected heading",()=>{
  const value={...spec,kind:"telegraph",rings:1,warningFrames:3,arc:60,heading:90,
    cue:{scene:"a",group:"b",clip:"wave",offset:[0,0,0],phase:0}};
  const fx=effect("v",value,config);
  for(const frame of fx.frames.slice(0,3)){
    for(let i=0;i<frame.xyz.length;i+=3){
      assert.equal(frame.xyz[i+1],0);
      assert.ok(Math.abs(frame.xyz[i+2])<=frame.xyz[i]*Math.tan(Math.PI/6)+.00001);
    }
  }
  for(const arc of [0,-5,361])assert.throws(()=>effect("v",{...value,arc},config),/arc/);
});

test("A blank effect collection supports creation, duplication, JSON import, reset and deletion",async t=>{
  const root=tempProject("blank-effects",{"art/effects.json":"{}"});
  t.after(()=>removeProject(root));
  const data=editorData(root),ids={};
  const ctx={createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(){}};
  const el=()=>({children:[],append(...args){this.children.push(...args)},replaceChildren(){this.children=[]},
    getContext(){return ctx},setAttribute(){},click(){}});
  const document={getElementById:id=>ids[id]??=el(),createElement:el};
  let bytes;
  const draw=runInNewContext(editorPage(data).split("<script>")[1].split("</script>")[0]+"\n;draw",
    {document,structuredClone,atob,requestAnimationFrame(){},Blob:class{constructor(args){bytes=args[0]}},
      URL:{createObjectURL(){return "blob:x"}},setTimeout(){}});
  assert.equal(ids.workspace.hidden,true);
  document.getElementById("newKind").value="smoke";
  document.getElementById("newName").value="First";ids.create.onclick();draw();
  assert.equal(ids.workspace.hidden,false);
  ids.newName.value="first";ids.duplicate.onclick();assert.equal(ids.list.children.length,1);
  ids.newName.value="Second";ids.duplicate.onclick();
  const color=ids.colors.children[0];color.value="#000000";color.oninput();
  ids.json.onclick();const saved=JSON.parse(bytes);
  assert.notDeepEqual(saved.First,saved.Second);
  ids.save.onclick();assert.equal(bytes,JSON.stringify(effect("Second",saved.Second,root))+"\n");
  ids.reset.onclick();ids.json.onclick();assert.deepEqual(JSON.parse(bytes).Second,saved.First);
  ids.remove.onclick();assert.equal(ids.list.children.length,1);
  const load=async content=>{
    ids.import.files=[{name:"effects.json",text:async()=>JSON.stringify(content)}];
    await ids.import.onchange();
  };
  await load({...saved,broken:{}});assert.equal(ids.list.children.length,1);
  await load(saved);ids.json.onclick();assert.deepEqual(JSON.parse(bytes),saved);
});
