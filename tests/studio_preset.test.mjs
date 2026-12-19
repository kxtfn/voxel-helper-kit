import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {normalizePreset} from "../tools/studio_preset.mjs";

const browser=runInNewContext("("+normalizePreset.toString()+")",{structuredClone});
const legacy={id:"test",mode:"sharp",view:"34",seed:null,detail:null,selection:{slot:"asset"},
  edits:[{key:"asset/Body/part",copy:{xyz:[0,1,-1,2,2,3],finish:{metal:.7}}}],
  body:{scales:{zone:[null,.8,1]}},grips:[{part:"item",at:[.2,0,1],yaw:90}],
  customClips:[{clip:"Move",seconds:1,loop:false}],
  animations:[{clip:"Move",tracks:[{group:"Body",axis:"x",interpolation:"smooth",keys:[[0,0],[100,15]]}]}],
  events:[{clip:"Move",percent:5,name:"Start"},{clip:"Move",percent:100,name:"End"}]};

test("Legacy Studio presets upgrade losslessly, without mutating editor state",()=>{
  for(const normalize of [normalizePreset,browser]){
    const updated=normalize(legacy);
    assert.equal(JSON.stringify(updated),JSON.stringify({...legacy,version:1}));
    assert.equal(JSON.stringify(normalize(updated)),JSON.stringify(updated));
    updated.animations[0].tracks[0].keys[0][1]=45;
    assert.equal(legacy.animations[0].tracks[0].keys[0][1],0);
    assert.equal(legacy.version,undefined);
    assert.equal(normalize({id:"minimal",mode:"soft",view:"rear"}).version,1);
  }
});

test("Newer Studio versions are diagnosed before incompatible fields are inspected",()=>{
  for(const normalize of [normalizePreset,browser]){
    assert.throws(()=>normalize({version:2}),/версии 2.*Обновите Studio/);
    for(const version of ["1",0,null,true,-1,1.5,NaN])assert.throws(()=>normalize({...legacy,version}),/version/);
    for(const invalid of [null,[],false,"text"])assert.throws(()=>normalize(invalid),/объект JSON/);
  }
});

test("Preset diagnostics identify broken settings and nested tracks before loading",()=>{
  for(const normalize of [normalizePreset,browser]){
    for(const [changes,field] of [
      [{id:" "},"id"],[{view:"bogus"},"view"],[{mode:"bogus"},"mode"],
      [{checkMotion:"false"},"checkMotion"],[{repairOverlaps:1},"repairOverlaps"],
      [{body:{scales:{arm:[0]}}},"body.scales.arm"],[{selection:[]},"selection"],
      [{edits:[null]},"edits[0].key"],[{grips:[{part:"item",yaw:1}]},"grips[0].yaw"],
      [{edits:[{key:"a",added:true}]},"edits[0].xyz"],
      [{edits:[{key:"a",added:true,xyz:[0,0,0,1,1,1]}]},"edits[0].color"],
      [{edits:[{key:"a",hidden:"false"}]},"edits[0].hidden"],
      [{edits:[{key:"a",copy:{xyz:[0,0,0,-1,1,1]}}]},"edits[0].copy.xyz"],
      [{events:[{clip:"test",name:"Event",percent:120}]},"events[0].percent"],
      [{customClips:[...legacy.customClips,...legacy.customClips]},"customClips[1].clip"],
      [{animations:[{clip:"Move",tracks:[{group:"Body",axis:"z",interpolation:"linear",keys:[[0,0],[0,2]]}]}]},
        "animations[0].tracks[0].keys[1]"]
    ])assert.throws(()=>normalize({...legacy,...changes}),e=>e.message.includes("Пресет Studio · "+field+" —"));
  }
});
