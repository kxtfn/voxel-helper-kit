import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tempProject,removeProject } from "./support.mjs";
import { buildVariant } from "../tools/workbench.mjs";
import { parseBBT } from "../tools/bbgen.mjs";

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
