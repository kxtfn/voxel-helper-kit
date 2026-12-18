import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { tempProject,removeProject } from "./support.mjs";
import { combatProfile } from "../tools/combat.mjs";
import { arena } from "../tools/arena.mjs";

const step={clip:"swing",queueFrom:.4,queueUntil:.9,contact:.55,cancelFrom:.7};
const profile={idle:"rest",hit:"hurt",dodge:"roll",evadeStart:.1,evadeEnd:.4,combo:[step]};
const scene={clips:["rest","roll","hurt","swing"].map(name=>({name,loop:name==="rest"}))};
test("Combat profile validates every transition against the actual clips",()=>{
  const validate=p=>combatProfile(scene,p,msg=>{throw Error(msg)});
  assert.equal(validate(profile),profile);
  for(const bad of [{idle:"swing"},{hit:"roll"},{dodge:"absent"},{evadeEnd:.1},{combo:[]},
    ...[{contact:1},{clip:"rest"},{queueFrom:.95},{cancelFrom:.2}].map(s=>({combo:[{...step,...s}]}))])
    assert.throws(()=>validate({...profile,...bad}));
});

test("Training project verifies contact phases, armor sockets, warning and deterministic packaging",t=>{
  const settings={hero:"actor",boss:"foe",effects:["flash","ring"],distance:2,reach:3,unity:"6000.0.0f1",
    outfit:{set:"fitting",variant:"gold",groups:["shield"]}};
  const nodes=[{name:"shield",parent:"arm",offset:[1,0,0],parts:[{}]}];
  const flash={cue:{scene:"actor",clip:"swing",group:"shield",phase:.55}};
  const root=tempProject("training",{
    "art/effects.json":JSON.stringify({ring:{radius:12}}),
    "out/export/catalog/actor.vhkscene":JSON.stringify({...scene,nodes,combat:profile}),
    "out/export/catalog/foe.vhkscene":JSON.stringify({clips:[{name:"slam"}],nodes}),
    "out/export/effects/flash.vhkfx":JSON.stringify(flash),
    "out/export/effects/ring.vhkfx":JSON.stringify({warningFrames:8,cue:{scene:"foe",clip:"slam",group:"shield"}}),
    "out/export/fitting/catalog/gold.vhkscene":JSON.stringify({nodes})
  },{generation:{arena:settings}});
  t.after(()=>removeProject(root));
  const path=arena(root);
  arena(root,true);
  assert.ok(JSON.parse(readFileSync(path+"/Assets/arena.json","utf8")).radius>0);
  writeFileSync(path+"/Assets/arena.json","{}");
  assert.throws(()=>arena(root,true),/Out of date/);
  flash.cue.phase=.1;
  writeFileSync(root+"/out/export/effects/flash.vhkfx",JSON.stringify(flash));
  assert.throws(()=>arena(root),/phase mismatch/);
  nodes[0].offset[0]=4;
  writeFileSync(root+"/out/export/fitting/catalog/gold.vhkscene",JSON.stringify({nodes}));
  assert.throws(()=>arena(root),/incompatible socket shield/);
});
