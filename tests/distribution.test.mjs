import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PROBE_BBT,tempProject,removeProject} from "./support.mjs";
import {loadCatalog,assetFiles} from "../tools/catalog.mjs";

function project(t,jobs){
  const root=tempProject("distribution",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{generation:{jobs}});
  t.after(()=>removeProject(root));
  return root;
}
const job={kind:"distribution",seed:3,step:2,choices:["probe"]};
const field=(n,p)=>Array.from({length:n},()=>Array(n).fill(p));
test("Inclusive slope and spacing bounds survive fractional units and masked cliffs",t=>{
  const steep={heights:[[0,Math.sqrt(3),0]],density:[[1,0,1]],minSlope:60,maxSlope:60};
  const spaced={density:[[1,0,0,1]],minDistance:2.1};
  const root=project(t,{
    cliffs:{...job,step:1,distribution:steep},
    exact:{...job,step:.7,distribution:spaced},
    tighter:{...job,step:.7,distribution:{...spaced,minDistance:2.10001}}
  });
  const {cliffs,exact,tighter}=loadCatalog(root).records;
  assert.deepEqual(cliffs.entries.map(e=>e.at),[[0,0,0],[2,0,0]]);
  assert.equal(exact.entries.length,2);
  assert.equal(tighter.entries.length,1);
});
test("Distribution uses the steepest adjacent rise, density, offsets and project units",t=>{
  const mask={origin:[-1,2],heights:[[2,2,4,4],[2,2,4,4]],density:[[1,1,1,1],[0,1,0,1]]};
  const root=project(t,{
    flat:{...job,distribution:{...mask,maxSlope:0}},
    edge:{...job,distribution:{...mask,minSlope:45,maxSlope:45},batch:true}
  });
  const catalog=loadCatalog(root);
  assert.deepEqual(catalog.records.flat.entries.map(e=>e.at),[[-2,2,4],[4,4,4],[4,4,6]]);
  assert.deepEqual(catalog.records.edge.entries.map(e=>e.at),[[0,2,4],[2,4,4],[0,2,6]]);
  assert.deepEqual(Object.keys(catalog.build("edge").groups),["Body"]);
  const files=assetFiles("edge",catalog,root).files;
  assert.deepEqual(assetFiles("edge",loadCatalog(root),root).files,files);
  assert.ok(Object.keys(files).some(name=>name.endsWith(".vhkscene")));
});
test("Spacing, limit and seeded sampling are independent of job order and masked neighbours",t=>{
  const density=field(12,.6),distribution={density,minDistance:4,limit:8};
  const a={...job,distribution},b={...a,seed:4};
  const first=loadCatalog(project(t,{a,b})).records;
  const second=loadCatalog(project(t,{b,a})).records;
  assert.deepEqual(first.a,second.a);
  assert.notDeepEqual(first.a.entries,first.b.entries);
  assert.equal(first.a.entries.length,8);
  for(const p of first.a.entries)for(const q of first.a.entries)
    if(p!==q)assert.ok(Math.hypot(p.at[0]-q.at[0],p.at[2]-q.at[2])>=4);
  const cut=structuredClone(density);
  cut[0].fill(0);
  const {full,partial}=loadCatalog(project(t,{
    full:{...job,distribution:{density}},partial:{...job,distribution:{density:cut}}
  })).records;
  assert.deepEqual(partial.entries,full.entries.filter(e=>e.at[2]>0));
});
test("Ruins mask filters only eligible decor and preserves the exact original floor and rotations",t=>{
  const ruins={kind:"ruins",seed:7,cells:20,step:1.5,floor:"probe",height:1,decor:["probe"],spacing:1};
  const distribution={density:field(41,1),origin:[-20,-20]};
  const {base,all,none,some}=loadCatalog(project(t,{
    base:ruins,all:{...ruins,distribution},
    none:{...ruins,distribution:{density:[[0]]}},some:{...ruins,distribution:{...distribution,limit:2}}
  })).records;
  assert.deepEqual(all.entries,base.entries);
  assert.deepEqual(none.entries,base.entries.filter(e=>e.name.startsWith("tile")));
  assert.equal(some.entries.length,ruins.cells+2);
  for(const row of some.entries)assert.deepEqual(row,base.entries.find(e=>e.name===row.name));
});
test("Invalid and empty distributions report the exact job before exporting",t=>{
  for(const patch of [
    {density:[[0]]},{density:[[1],[1,1]]},{density:[[1.2]]},{density:[[1]],heights:[[0,2]]},
    {heights:[[null]]},{density:[[1]],minSlope:90,maxSlope:5},{density:[[1]],origin:[2.5,0]},
    {density:[[1]],minDistance:-1},{density:[[1]],limit:0}
  ]){
    const root=project(t,{sample:{...job,distribution:patch}});
    assert.throws(()=>loadCatalog(root),/generation\.jobs\.sample: distribution/);
  }
});
