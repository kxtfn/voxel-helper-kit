import test from "node:test";
import assert from "node:assert/strict";
import { cycleGear,outfits } from "../tools/wardrobe.mjs";
import { tempProject,removeProject } from "./support.mjs";

test("Cycling covers all combinations, respects locks and is reversible",()=>{
  const fields=[3,2,3,3].map(length=>({length,selectedIndex:0}));
  const key=()=>fields.map(f=>f.selectedIndex).join("/");
  for(const count of [54,18,1]){
    const first=key(),seen=new Set();
    for(let i=0;i<count;i++){
      seen.add(key());
      assert.equal(cycleGear(fields),count);
      for(const field of fields)if(field.locked)assert.equal(field.selectedIndex,1);
    }
    assert.equal(key(),first);
    assert.equal(seen.size,count);
    cycleGear(fields,-1);
    assert.equal(key(),[...seen].at(-1));
    for(const f of fields.slice(0,count===54?1:4)){f.locked=true;f.selectedIndex=1}
  }
});

test("A single requested fitting agrees with batch enumeration",t=>{
  const slot={items:{first:{title:"A",scale:1},second:{title:"B",scale:2}}};
  const kit={heroes:["hero"],slots:{head:slot,hand:slot}};
  const parts=["head","hand"].map(name=>({name,attach:"body."+name,choices:["first"]}));
  const root=tempProject("kits",{}, {generation:{jobs:{hero:{kind:"loadout",parts}},fittings:{kits:kit}}});
  t.after(()=>removeProject(root));
  const jobs=request=>outfits(root,"kits",request).generation.jobs;
  const all=jobs();
  assert.equal(Object.keys(all).length,4);
  for(const [id,job] of Object.entries(all))assert.deepEqual(jobs(job),{[id]:job});
  assert.deepEqual(jobs({hero:"hero",selection:{head:"unknown"}}),{});
});
