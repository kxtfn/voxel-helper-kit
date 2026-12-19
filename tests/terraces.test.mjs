import test from "node:test";
import assert from "node:assert/strict";
import { tempProject,removeProject,readJson } from "./support.mjs";
import { loadCatalog, main } from "../tools/catalog.mjs";
import { terraceEntries } from "../tools/terraces.mjs";

const job={kind:"terraces",levels:4,width:7,depth:3,step:6,base:2,risers:8,rise:10,run:2,
  tile:"slab",stone:"slab",tread:"slab",parapet:"slab",gate:"slab",decorations:["slab"],
  monsters:["crawler"],boss:"chief",span:3,seed:11,batch:true};
const generate=patch=>terraceEntries({...job,...patch},{slab:{}},n=>n-1,msg=>{throw Error(msg)});

test("Every terrace is reached via its own flight, never through an occupied lane",()=>{
  const {plan,route,entries,spawns}=generate({});
  assert.equal(plan.stairs.length,job.levels-1);
  assert.equal(spawns.length,job.levels);
  assert.equal(spawns.at(-1).asset,"chief");
  assert.deepEqual(route[0],[0,job.base,0]);
  assert.equal(route.at(-1)[1],job.base+(job.levels-1)*job.rise);
  for(const s of spawns) assert.ok(route.some(p=>String(p)===String(s.at)));
  let climbs=0;
  for(let i=1;i<route.length;i++){
    const [x,y,z]=route[i].map((v,k)=>v-route[i-1][k]);
    assert.ok(y>=0&&z>=0&&Math.abs(x)+z<=job.step);
    if(y){climbs++;assert.equal(y,job.rise/job.risers);assert.equal(x,0);}
  }
  assert.equal(climbs,job.risers*(job.levels-1));
  assert.equal(entries.filter(e=>e.fit?.[0]===job.step*job.span/2).length,climbs);
  for(const flight of plan.stairs)assert.ok(Math.abs(flight.x)/job.step+job.span/2<=job.width/2-1);
});

test("Unsafe dimensions, bad assets and stairs without clearance are rejected",()=>{
  for(const patch of [{risers:0},{span:2},{width:4},{span:7},{run:1e6},{tile:"missing"},
    {boss:"../exit"},{sizes:{slab:[2,0,2]}},{levels:1}])assert.throws(()=>generate(patch));
});

test("Linear flights enforce the same walkability limits as branch crossings",()=>{
  const bounds={minWidth:18,maxRise:1.25,minTread:1.5};
  assert.deepEqual(generate(bounds),generate({}));
  assert.throws(()=>generate({minWidth:19}),/narrow/);
  assert.throws(()=>generate({maxRise:1}),/high/);
  assert.throws(()=>generate({minTread:2}),/shallow/);
  assert.throws(()=>generate({minWidth:0}),/minWidth/);
  assert.throws(()=>generate({sizes:{slab:[1,1,Number.MIN_VALUE]}}),/scale for slab/);
});

test("Unity and sidecar agree on elevation, route and actor positions",t=>{
  const actor={kind:"loadout",parts:[{name:"mob",choices:["slab"]}],seed:1,rarity:"common",
    extra:[{name:"Idle",poses:{mob:{seconds:1,joints:{Body:{axis:"x",angles:[0,5]}}}}}]};
  const root=tempProject("terraces",{
    "art/catalog.json":JSON.stringify({models:{slab:{kind:"prop",file:"slab.bbt"}}}),
    "art/slab.bbt":"model slab\npalette primary #778899\ngroup Body 0 0 0\nbox Body tile -1 -2 -1 2 2 2 primary\n"
  },{generation:{jobs:{hall:job,crawler:actor,chief:actor},styles:{common:{palettes:[{}]}}},targets:{unity:{unitsPerStud:3}}});
  t.after(()=>removeProject(root));
  const record=loadCatalog(root).records.hall;
  main(["hall"],root);
  main(["hall","--check"],root);
  const base=root+"/out/export/catalog/hall";
  const unity=readJson(base+".vhkscene"),data=readJson(base+".map.json");
  assert.deepEqual(data.route.flat(),unity.route);
  assert.deepEqual(data.spawns,unity.spawns);
  assert.deepEqual(record.plan,data.plan);
  assert.equal(data.route.at(-1)[1],(job.base+(job.levels-1)*job.rise)*data.unit);
  assert.ok(data.route.at(-1)[2]<0);
});
