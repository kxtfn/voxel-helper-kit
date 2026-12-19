import test from "node:test";
import assert from "node:assert/strict";
import { terraceEntries } from "../tools/terraces.mjs";
import { loadCatalog,main } from "../tools/catalog.mjs";
import { tempProject,removeProject,readJson } from "./support.mjs";

const branches={heights:[[0,1,1],[0,null,1],[1,1,2]],start:[0,0],exit:[2,2],
  minWidth:8,maxRise:2,minTread:2};
const job={kind:"terraces",width:5,depth:5,span:3,levels:3,run:2,risers:4,rise:8,step:4,base:2,
  tile:"slab",stone:"slab",tread:"slab",parapet:"prop",decorations:["prop"],gate:"prop",
  monsters:["crawler"],boss:"chief",seed:15,batch:true,branches};
const generate=(patch={},params={})=>terraceEntries({...job,...params,branches:{...branches,...patch}},
  {slab:{},prop:{}},()=>0,why=>{throw Error(why)});

test("Branches reconnect around a void and the short path has solid floor under every step",()=>{
  const {plan,route,entries,spawns}=generate();
  assert.equal(plan.landings.length,8);
  assert.equal(plan.stairs.length+plan.bridges.length,8);
  assert.equal(plan.path.length,5);
  assert.equal(spawns.length,7);
  assert.deepEqual(spawns.at(-1),{asset:"chief",at:route.at(-1)});
  assert.deepEqual(route[0],[0,2,0]);
  assert.deepEqual(route.at(-1),[56,18,56]);
  for(const [x,y,z] of route){
    const support=entries.filter(e=>e.asset==="slab"&&y===e.at[1]&&
      Math.abs(e.at[0]-x)<e.fit[0]&&Math.abs(e.at[2]-z)<e.fit[2]);
    assert.equal(support.length,1);
    assert.ok(!entries.some(e=>e.asset==="prop"&&e.at[0]===x&&e.at[2]===z));
  }
  for(let i=1;i<route.length;i++){
    const [dx,dy,dz]=route[i].map((v,k)=>Math.abs(v-route[i-1][k]));
    assert.ok(dx+dz>0&&dx+dz<=job.step&&(!dx||!dz));
    assert.ok(dy<=branches.maxRise);
  }
  assert.ok(spawns.some(s=>!route.some(p=>String(p)===String(s.at))));
});

test("Routes in either direction use the same physical treads along both axes",()=>{
  const path=generate({heights:[[0,1],[null,0]],start:[0,0],exit:[1,1]});
  const back=generate({heights:[[0,1],[null,0]],start:[1,1],exit:[0,0]});
  assert.deepEqual(path.route,[...back.route].reverse());
  assert.equal(Math.max(...path.route.map(p=>p[1])),10);
});

test("Branch validation names the disconnected room or unsafe crossing",()=>{
  for(const [patch,re] of [
    [{heights:[[0,0,null],[null,null,null],[0,0,1]]},/unreachable room at \[0,2\]/],
    [{heights:[[0,2,null],[null,null,null],[0,0,1]]},/\[0,0\] to \[1,0\].*one level/],
    [{minWidth:13},/narrow/],[{maxRise:1},/high/],[{minTread:3},/shallow/],
    [{exit:[1,1]},/missing room/],[{exit:[0,1]},/gate/],[{exit:[0,0]},/different/],
    [{heights:[[0],[0,1]]},/rectangular/],[{heights:[[0,3]]},/level at/],
    [{heights:Array.from({length:15},()=>Array(15).fill(0)),exit:[14,14]},/4096/]
  ])assert.throws(()=>generate(patch),re);
  assert.throws(()=>generate({},{depth:4}),/odd depth/);
  assert.throws(()=>generate({},{maxRise:1}),/step too high/);
  assert.throws(()=>generate({},{minTread:3}),/tread too shallow/);
});

test("The branching route and every encounter survive the Unity coordinate conversion",t=>{
  const actor={kind:"loadout",parts:[{name:"mob",choices:["prop"]}],seed:1,rarity:"common",
    extra:[{name:"Idle",poses:{mob:{seconds:1,joints:{Body:{axis:"x",angles:[0,5]}}}}}]};
  const bbt=id=>"model "+id+"\npalette primary #778899\ngroup Body 0 0 0\nbox Body tile -1 -2 -1 2 2 2 primary\n";
  const root=tempProject("branches",{
    "art/catalog.json":JSON.stringify({models:{slab:{kind:"prop",file:"slab.bbt"},prop:{kind:"prop",file:"prop.bbt"}}}),
    "art/slab.bbt":bbt("slab"),"art/prop.bbt":bbt("prop")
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
  assert.deepEqual(data.route.at(-1),[56,18,-56].map(n=>n*data.unit));
});
