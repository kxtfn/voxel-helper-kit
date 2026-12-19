import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {editorPage,effectStage} from "../tools/effect_editor.mjs";
import {effect} from "../tools/effects.mjs";
import {RULES} from "./support.mjs";

const camera={eye:[0,0,-10],focal:32};
const item={id:"wave",duration:1,target:[0,0,0],camera,
  motion:[{group:"near",times:[0,.5,1],direction:[0,0,1],degrees:[0,90,0]}]};
const plane=z=>[[-3,-3,z],[3,-3,z],[3,3,z],[-3,3,z]];
const mesh={groups:{near:{pivot:[0,0,-1],parent:"Root"},far:{pivot:[0,0,1],parent:"Root"}},
  width:1,height:1,texture:Buffer.from([20,30,40,255]).toString("base64"),
  faces:["near","far"].map((group,i)=>({group,world:plane(i?1:-1),uv:Array(4).fill([0,0])}))};
const size=32;
function context(){
  return {createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(image){this.image=image},
    save(){},restore(){},beginPath(){},arc(){},stroke(){}};
}

test("Surface picking follows the nearest animated joint and the depth test hides particles behind it",()=>{
  const ctx=context(),stage=effectStage(ctx,size,mesh,item,RULES.defaultGrid);
  const face=z=>({p:plane(z),color:"#ff0000",additive:1});
  const red=()=>ctx.image.data[4*(size*16+16)];
  stage.render(.5,[face(0)]);
  assert.equal(red(),20);
  assert.equal(stage.pick(0,0),null);
  const hit=stage.pick(18,16);
  assert.equal(hit.group,"near");
  assert.ok(hit.offset[1]>0);
  const [x,y]=stage.project(stage.point(.5,hit));
  assert.ok(Math.abs(x-18.5)<.001&&Math.abs(y-16.5)<.001);
  stage.render(.5,[face(-2)]);
  assert.equal(red(),255);
  stage.rotate(Math.PI,0,1.5);
  stage.render(.5,[]);
  assert.equal(stage.pick(16,16).group,"far");
});

test("Offline click, numeric tuning and reset update the exported cue in Unity axes",()=>{
  const spec={seconds:1,fps:8,seed:9,radius:7,colors:["#00DDFF","#FFF0AB","#123456"],
    sparks:7,rings:2,shards:3,cue:{scene:"a",clip:"wave",phase:.4,group:"far",offset:[1,2,-3]}};
  const html=editorPage({cfg:{defaultGrid:RULES.defaultGrid,unityUnitsPerStud:RULES.unityUnitsPerStud,paths:{effects:"effects.json"}},
    items:[item],specs:{wave:spec},size,meshes:{a:mesh}});
  const ctx=context(),ids={};
  const el=()=>({children:[],append(...args){this.children.push(...args)},replaceChildren(){this.children=[]},
    getContext(){return ctx},getBoundingClientRect(){return {width:64,height:64,left:4,top:2}},setAttribute(){},click(){}});
  const document={getElementById:id=>ids[id]??=el(),createElement:el};
  let bytes;
  const draw=runInNewContext(html.split("<script>")[1].split("</script>")[0]+"\n;draw",
    {document,structuredClone,atob,requestAnimationFrame(){},Blob:class{constructor(args){bytes=args[0]}},
      URL:{createObjectURL(){return "blob:x"}},setTimeout(){}});
  ids.pick.onclick();draw();
  ids.screen.onpointerdown({button:0,clientX:36,clientY:34});
  assert.equal(ids.joint.value,"near");
  const z=ids.offsets.children[2].children[1];
  z.valueAsNumber=2.5;z.onchange();ids.json.onclick();
  const edited=JSON.parse(bytes).wave;
  assert.equal(edited.cue.offset[2],2.5);
  ids.save.onclick();
  assert.equal(bytes,JSON.stringify(effect("wave",edited,RULES))+"\n");
  ids.reset.onclick();ids.json.onclick();assert.deepEqual(JSON.parse(bytes).wave,spec);
});
