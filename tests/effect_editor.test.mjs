import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { editorPage } from "../tools/effect_editor.mjs";
import { effect } from "../tools/effects.mjs";
import { nearList } from "./support.mjs";

test("Offline VFX editor draws a burst, edits its color and exports the same Unity bytes as Node",()=>{
  const cfg={defaultGrid:.25,unityUnitsPerStud:3,paths:{effects:"effects.json"}};
  const spec={seconds:1,fps:8,seed:9,radius:7,colors:["#00DDFF","#FFF0AB","#123456"],
    sparks:7,rings:2,shards:3,cue:{scene:"a",clip:"wave",phase:.4,group:"arm",offset:[1,2,-3]},
    trail:{start:.1,end:.6,width:3,seconds:.2}};
  const camera={eye:[0,0,-10],r:[1,0,0],u:[0,1,0],f:[0,0,1],focal:100};
  const item={id:"wave",duration:1,frames:[""],camera,path:[[0,0,0],[1,1,1]]};
  const html=editorPage({cfg,specs:{wave:spec},items:[item],size:448});
  let fills=0,bytes;
  const ctx={save(){},restore(){},drawImage(){},moveTo(){},lineTo(){},beginPath(){},closePath(){},fill(){fills++}};
  const el=()=>({children:[],append(...args){this.children.push(...args)},replaceChildren(){this.children=[]},
    getContext(){return ctx},setAttribute(){},click(){}});
  const ids={},document={getElementById:id=>ids[id]??=el(),createElement:el};
  const api=runInNewContext(html.split("<script>")[1].split("</script>")[0]+"\n;({draw,poseTransform})",
    {document,structuredClone,requestAnimationFrame(){},Image:class{complete=true;naturalWidth=1},
      Blob:class{constructor(args){bytes=args[0]}},URL:{createObjectURL(){return "blob:x"}},setTimeout(){}});
  const scene={groups:{arm:{parent:"Root",pivot:[0,0,0]}},
    motion:[{group:"arm",times:[0,1],quaternions:[[0,0,0,1],[0,0,1,0]],deltas:[[0,0,0],[2,4,6]]}]};
  nearList(api.poseTransform(scene,.5)("arm"),[1,2,3,0,-1,0,1,0,0,0,0,1]);
  ids.impact.onclick();api.draw();assert.ok(fills>0);
  const save=()=>{ids.save.onclick();return bytes};
  const expected=JSON.stringify(effect("wave",spec,cfg))+"\n";
  assert.equal(save(),expected);
  const picker=ids.colors.children[0];
  picker.value="#ff0000";picker.oninput();
  assert.notEqual(save(),expected);
  ids.reset.onclick();assert.equal(save(),expected);
});
