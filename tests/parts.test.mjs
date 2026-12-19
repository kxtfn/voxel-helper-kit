import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tempProject,removeProject } from "./support.mjs";
import { buildVariant } from "../tools/workbench.mjs";
import { parseBBT } from "../tools/bbgen.mjs";
import { partEditor } from "../tools/parts.mjs";
import { toneHex } from "../tools/colors.mjs";

const text="model cap\npalette primary #778899\ngroup Body 0 0 0\nbox Body rim -4 0 -4 8 2 8 primary\nboxm Body stud 1 1 1 1 1 1 primary neon\n";
function setup(t){
  const root=tempProject("parts",{
    "art/catalog.json":JSON.stringify({models:{cap:{kind:"prop",file:"cap.bbt"}}}),
    "art/cap.bbt":text
  });
  t.after(()=>removeProject(root));
  return root;
}
const params={id:"cap",mode:"sharp",view:"34"};
const key="cap/Body/rim";
test("Repeated source names can be edited independently",()=>{
  const edit=partEditor([{key:key+"/2",color:"#123456"}],assert.fail);
  const output=edit.transform("cap",text+"box Body rim 0 2 0 1 1 1 primary\n");
  assert.ok(output.startsWith(text));
  assert.match(output,/primary#123456\n$/);
  assert.deepEqual(edit.finish().parts.map(p=>p.key),[key,"cap/Body/stud",key+"/2"]);
});
test("Added blocks preserve their source data and selection when rebuilt, removed and restored",t=>{
  const root=setup(t);
  const block={key:"cap/Body/extra",added:true,xyz:[3,7,-1,4,2,2],color:"#AACCEE",
    copy:{xyz:[3,12,-1,4,2,2]}};
  const build=edits=>buildVariant({...params,version:1,edits},root);
  const base=build([]),first=build([block]),removed=build([]),restored=build([structuredClone(block)]);
  assert.deepEqual(removed,base);
  assert.deepEqual(restored,first);
  const i=first.parts.findIndex(p=>p.key===block.key);
  assert.deepEqual(first.parts[i].xyz,block.xyz);
  assert.equal(first.parts[i].color,block.color);
  assert.deepEqual(first.geometry.handles.filter(h=>h.part===i).map(h=>h.copy),[false,true]);
  const source=Buffer.from(first.files["cap.bbt"],"base64").toString();
  assert.match(source,/extra_copy 3 12 -1 4 2 2 primary#AACCEE/);
  assert.equal(readFileSync(root+"/art/cap.bbt","utf8"),text);
});
test("Tone modifiers and comment words cannot change the editing metadata or tags",()=>{
  const bbt=text.replace("8 2 8 primary","8 2 8 primary+ # neon  wedge #778899");
  const edit=partEditor([{key,finish:{bevel:.1}}],why=>{throw Error(why)},{"#778899":"#557799"});
  const result=edit.transform("cap",bbt);
  const {parts}=edit.finish();
  assert.equal(parts[0].color,toneHex("#557799",1));
  assert.equal(parts[0].canBevel,true);
  assert.equal(parts[0].neon,false);
  assert.match(result,/primary\+ # neon  wedge #778899/);
});
test("Sweep paths round-trip through BBT and preserve independent copy controls",t=>{
  const root=setup(t),path=[[0,4,0],[3,7,-4],[2,11,0]];
  const edits=[{key,shape:"sweep",xyz:[0,0,0,1,1,1],path,copy:{shape:"sweep",xyz:[5,0,0,1,1,1],path:[[0,0,8]]}}];
  const v=buildVariant({...params,edits},root);
  const source=Buffer.from(v.files["cap.bbt"],"base64").toString();
  const blocks=parseBBT(source).groups[0].blocks;
  assert.equal(blocks.length,v.blocks);
  assert.deepEqual(blocks.filter(b=>b.name.startsWith("rim_copy")).map(b=>b.size),[[1,1,9]]);
  const second=tempProject("curves",{
    "art/catalog.json":JSON.stringify({models:{cap:{kind:"prop",file:"cap.bbt"}}}),
    "art/cap.bbt":source
  });
  t.after(()=>removeProject(second));
  const again=buildVariant(params,second);
  assert.deepEqual(again.parts[0].path,path);
  assert.equal(again.files["cap.glb"],v.files["cap.glb"]);
  for(const malformed of [[],[[1,2]],[[0,0,0]],[[1,2,"3"]],[[0,0,1],[0,0,1]]])
    assert.throws(()=>buildVariant({...params,edits:[{key,shape:"sweep",path:malformed}]},root),/cap\/Body\/rim/);
});
test("Studio saves cloth and curved copies as editable BBT and exports matching triangle counts",t=>{
  const root=setup(t);
  const edits=[{key,shape:"cloth",sag:2,folds:2,bend:-3,copy:{shape:"horn",xyz:[1,6,0,4,9,4],bend:5}}];
  const v=buildVariant({...params,view:"rear",edits},root);
  const bbt=Buffer.from(v.files["cap.bbt"],"base64").toString();
  assert.match(bbt,/cloth Body rim .*primary 2 2 -3/);
  assert.match(bbt,/horn Body rim_copy .*primary 5/);
  assert.equal(parseBBT(bbt).groups[0].blocks.length,v.blocks);
  assert.equal(JSON.parse(Buffer.from(v.files["cap.vhkscene"],"base64")).triangles,v.triangles);
  assert.deepEqual(buildVariant({...params,view:"rear",edits},root).files,v.files);
});
test("Local bevel changes exported geometry independently for the original and its copy",t=>{
  const root=setup(t);
  const build=(bevel,copyBevel)=>buildVariant({...params,edits:[{key,finish:{bevel},
    copy:{xyz:[-4,5,-4,8,2,8],finish:{bevel:copyBevel}}}]},root);
  const sharp=build(0,0),one=build(.2,0),other=build(0,.2);
  assert.equal(one.triangles,sharp.triangles+32);
  assert.equal(other.triangles,one.triangles);
  assert.notEqual(other.files["cap.glb"],one.files["cap.glb"]);
  assert.equal(build(.2,.2).triangles,sharp.triangles+64);
  assert.deepEqual(build(.2,0).files,one.files);
  for(const finish of [{bevel:1},{detail:-1},{chips:2},{rough:"0"},{unknown:1}])
    assert.throws(()=>buildVariant({...params,edits:[{key,finish}]},root),/cap\/Body\/rim: invalid finish/);
  assert.throws(()=>buildVariant({...params,edits:[{key:"cap/Body/stud",finish:{metal:1}}]},root),/emissive/);
});
test("Studio edits generate reusable BBT, preserve mirrored tags and isolate the original file",t=>{
  const root=setup(t);
  const edits=[{key,shape:"octagon",color:"#998877",copy:{shape:"ring",xyz:[-3,3,0,6,6,1],wall:1}},
    {key:"cap/Body/stud",xyz:[2,2,2,1,1,1]}];
  const variant=buildVariant({...params,edits},root);
  const source=Buffer.from(variant.files["cap.bbt"],"base64").toString();
  assert.match(source,/octagon Body rim .*primary#998877/);
  assert.match(source,/boxm Body stud 2 2 2 1 1 1 primary neon/);
  assert.equal(parseBBT(source).groups[0].blocks.length,variant.blocks);
  assert.equal(readFileSync(root+"/art/cap.bbt","utf8"),text);
  const hidden=buildVariant({...params,edits:[{key,hidden:true}]},root);
  assert.equal(hidden.blocks,2);
  assert.notEqual(hidden.files["cap.glb"],variant.files["cap.glb"]);
});
test("Studio rejects unknown, ambiguous and malformed edits",t=>{
  const root=setup(t);
  for(const edits of [[{key:"other"}],[{key},{key}],[{key,shape:"boxm"}],[{key,color:"primary"}],
      [{key,xyz:[0,0,0,0,1,1]}],[{key,shape:"ring",wall:0}],[{key,shape:"dome",xyz:[0,0,0,50,100,100]}]])
    assert.throws(()=>buildVariant({...params,edits},root),/Studio/);
});
