import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {createContext,runInContext} from "node:vm";
import {buildingEntries,buildingPlan} from "../tools/building.mjs";
import {generationRandom} from "../tools/generation.mjs";
import {main as catalog} from "../tools/catalog.mjs";
import {main as editor} from "../tools/dungeon_editor.mjs";
import {PROBE_BBT,tempProject,removeProject,readJson} from "./support.mjs";

const job={kind:"building",seed:20,width:5,depth:4,levels:3,step:4,rise:6,height:1,risers:6,
  minTread:2,maxRise:1,headroom:5,minWidth:4,floor:"floor",wall:"wall",tread:"tread",roof:"roof",
  corner:"corner",door:"door",window:"window",railing:"rail",
  openings:[{at:[0,1,0],side:"west",kind:"door"},{at:[2,0,2],side:"north",kind:"window"}],
  interiors:[{cells:[[0,1,0],[1,1,0],[2,1,0],[3,1,0]],choices:["fixture"],count:1}]};
const modules={floor:1,wall:1,tread:1,roof:1,corner:1,door:1,window:1,fixture:1,rail:1};
const build=(options={})=>buildingEntries({...job,...options},modules,generationRandom(7),m=>{throw Error(m)});

test("Building floors share a footprint, cut out stairwells and preserve reversible flights",()=>{
  const result=build(),{entries,plan,path,route,interactions}=result;
  assert.deepEqual(result,build());
  const parts=name=>entries.filter(e=>e.asset===name);
  assert.equal(parts("roof").length,20);
  assert.equal(parts("corner").length,12);
  assert.equal(parts("floor").length,60-2*3*2);
  assert.equal(parts("door").length,1);assert.equal(parts("window").length,1);
  assert.ok(parts("rail").length);
  assert.deepEqual(parts("floor").filter(e=>e.at[0]===8&&e.at[2]===4).map(e=>e.at[1]),[0,6,12]);
  assert.equal(parts("floor").some(e=>e.at[0]===8&&e.at[2]===0&&e.at[1]===6),false);
  assert.deepEqual(route[0],[0,1,4]);assert.deepEqual(route.at(-1),[16,13,8]);
  assert.deepEqual(route.slice(2,8),parts("tread").slice(0,6).map(({at:[x,y,z]})=>[x,y+1,z]));
  assert.deepEqual(build({plan:{...plan,start:plan.exit,exit:plan.start}}).flights,result.flights);
  assert.equal(interactions.length,1);
  assert.ok(!path.some(p=>String(p)===String(interactions[0].cell)));
  assert.notDeepEqual(interactions[0].approach,interactions[0].cell);
  const descending=build({plan:{...plan,start:plan.stairs[0].to,exit:plan.stairs[0].from}});
  assert.deepEqual(descending.route.slice(1,-1),[...result.flights[0].points].reverse());
});

test("Unreachable rooms, blocked stairwells, unsafe steps and missing modules fail before export",()=>{
  const plan=buildingPlan(job);
  assert.throws(()=>build({plan:{...plan,stairs:[]}}),/unreachable/);
  assert.throws(()=>build({plan:{...plan,start:[1,0,1]}}),/occupied stairwell/);
  assert.throws(()=>build({plan:{...plan,stairs:[...plan.stairs,plan.stairs[0]]}}),/occupied stairwell/);
  assert.throws(()=>build({minTread:3}),/shallow/);
  assert.throws(()=>build({maxRise:.5}),/high/);
  assert.throws(()=>build({headroom:6}),/headroom/);
  assert.throws(()=>build({window:undefined}),/unknown module/);
  assert.throws(()=>build({width:2000}),/4096/);
  assert.throws(()=>build({plan:{...plan,levels:[["...."],["..."]]}}),/grids/);
});

test("A locked door forces a detour, or rejects a sealed room",()=>{
  const door={at:[0,0,0],side:"east",kind:"door"};
  const plan={levels:[["...","..."]],start:[0,0,0],exit:[2,0,0],openings:[door]};
  assert.equal(build({plan}).path.length,3);
  door.locked=true;
  assert.equal(build({plan}).path.length,5);
  plan.levels=[["..."]];
  assert.throws(()=>build({plan}),/unreachable/);
});

test("Interior openings keep the specified face even across a two-digit column",()=>{
  const plan={levels:[["...........","..........."]],start:[0,0,0],exit:[10,0,0]};
  for(const [at,side,yaw,position] of [
    [[1,0,0],"west",-90,[2,1,0]],
    [[9,0,0],"east",90,[38,1,0]],
    [[1,1,0],"north",180,[4,1,2]],
    [[1,0,0],"south",0,[4,1,2]],
  ]){
    const openings=[{at,side,kind:"door"}];
    const {entries,path}=build({plan:{...plan,openings}});
    const doors=entries.filter(e=>e.asset==="door");
    assert.equal(doors.length,1);
    assert.deepEqual(doors[0].at,position);
    assert.equal(doors[0].yaw,yaw);
    assert.equal(path.length,11);
  }
});

test("Fractional module sizes exactly at the clearance and stair limits fit",()=>{
  const bounds={step:.7,minWidth:.7,rise:.3,height:.1,headroom:.2,risers:3,
    minTread:.7,maxRise:.1,sizes:{fixture:[.7,.2,.7]}};
  assert.equal(build(bounds).interactions.length,1);
  assert.throws(()=>build({...bounds,minTread:.70001}),/shallow/);
  assert.throws(()=>build({...bounds,headroom:.20001}),/headroom/);
});

test("Placement preserves the only walking corridor and reserves access cells",()=>{
  const plan={levels:[[".....","##.##"]],start:[0,0,0],exit:[4,0,0],
    interiors:[{cells:[[2,0,0],[2,1,0]],choices:["fixture"],count:1}]};
  const {interactions}=build({plan});
  assert.deepEqual(interactions[0].cell,[2,1,0]);
  assert.deepEqual(interactions[0].approach,[2,0,0]);
  plan.interiors[0].count=2;
  assert.throws(()=>build({plan}),/accessible placement/);
  plan.interiors=[];
  plan.openings=[{at:[1,0,0],side:"east",kind:"wall"}];
  assert.throws(()=>build({plan}),/unreachable/);
  plan.openings[0].kind="door";
  assert.equal(build({plan}).entries.filter(e=>e.asset==="door").length,1);
  plan.openings.push({at:[2,0,0],side:"west",kind:"door"});
  assert.throws(()=>build({plan}),/duplicate edge/);
});

function project(t){
  const options={kind:"building",seed:3,width:3,depth:3,levels:2,risers:2,step:16,height:2,rise:16,
    batch:true,floor:"probe",wall:"probe",title:"</script>",
    interiors:[{cells:[[1,2,0],[2,2,0]],choices:["probe"],count:1}]};
  const root=tempProject("building",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{generation:{jobs:{map:options}}});
  t.after(()=>removeProject(root));
  return {root,options};
}

test("Tight interiors can share available approaches and revisit earlier zones",()=>{
  const zone=(...cells)=>({cells,choices:["fixture"],count:1});
  const a=[0,0,0],b=[1,0,0],c=[2,0,0];
  const plan={levels:[["...","..."]],start:[0,1,0],exit:[2,1,0],interiors:[zone(a),zone(b)]};
  const run=()=>buildingEntries({...job,plan},modules,()=>0,assert.fail);
  const result=run();
  assert.deepEqual(result.interactions[0].approach,plan.start);
  assert.deepEqual(result.interactions.map(i=>i.cell),[a,b]);
  plan.interiors=[zone(a,c),zone(a)];
  assert.deepEqual(run().interactions.map(i=>i.cell),[c,a]);
  assert.deepEqual(run(),run());
  plan.interiors=[zone(a),zone(a)];
  assert.throws(run,/interiors\[1\].*accessible/);
});

test("A feasible unsized layout keeps the original draw order and module scales",()=>{
  const options={step:4,rise:6,height:1,floor:"slab",wall:"partition",
    plan:{levels:[[".....",".....","....."]],start:[0,1,0],exit:[4,1,0],interiors:[
      {cells:[[0,0,0],[1,0,0],[2,0,0],[3,0,0]],choices:["a","b","c"],count:2},
      {cells:[[2,2,0],[3,2,0],[4,2,0]],choices:["c","b","a"],count:1}
    ]}};
  const result=buildingEntries(options,{a:1,b:1,c:1,slab:1,partition:1},generationRandom(13),assert.fail);
  assert.deepEqual(result.interactions.map(({asset,cell,approach})=>[asset,cell,approach]),[
    ["b",[0,0,0],[1,0,0]],["a",[2,0,0],[3,0,0]],["b",[2,2,0],[3,2,0]]
  ]);
  assert.ok(result.entries.every(e=>!("fit" in e)));
});

test("Declared module sizes fit edges and reject furniture beyond the free volume",()=>{
  const sizes={floor:[8,2,2],roof:[2,1,2],wall:[2,10,1],door:[1,5,1],rail:[8,2,1],fixture:[4,5,4]};
  const parts=build({sizes}).entries;
  for(const [id,fit] of Object.entries({floor:[.5,.5,2],roof:[2,1,2],wall:[2,.5,1],door:[4,1,1],rail:[.5,1,1]}))
    assert.deepEqual(parts.find(p=>p.asset===id).fit,fit);
  for(const fixture of [[5,1,1],[1,6,1],[1,1,5]])
    assert.throws(()=>build({sizes:{fixture}}),/interiors\[0\].*fixture/);
  assert.throws(()=>build({sizes:{floor:[0,1,1]}}),/size for floor/);
  assert.throws(()=>build({sizes:{floor:[1,Number.MIN_VALUE,1]}}),/floor: invalid scale/);
});

test("Unity route rests on exported floor and tread geometry for both stair axes",t=>{
  const models={slab:{kind:"prop",file:"slab.bbt"}};
  const jobs={};
  for(const [id,from,to] of [["across",[0,0,0],[3,0,1]],["along",[0,3,0],[0,0,1]]]){
    jobs[id]={kind:"building",seed:2,step:6,height:2,rise:8,floor:"slab",wall:"slab",sizes:{slab:[2,1,4]},
      plan:{levels:Array(2).fill(Array(4).fill("....")),start:from,exit:to,stairs:[{from,to,risers:4}]}};
  }
  const root=tempProject("stair-mesh",{
    "art/catalog.json":JSON.stringify({models}),
    "art/slab.bbt":"model slab\npalette primary #778899\ngroup Body 0 0 0\nbox Body tile -1 0 -2 2 1 4 primary\n"
  },{generation:{jobs},targets:{unity:{unitsPerStud:3}}});
  t.after(()=>removeProject(root));
  catalog(Object.keys(jobs),root);
  for(const id of Object.keys(jobs)){
    const base=root+"/out/export/catalog/"+id;
    const scene=readJson(base+".vhkscene"),data=readJson(base+".map.json");
    const triangles=[];
    for(const node of scene.nodes)for(const {indices,positions} of node.parts){
      for(let i=0;i<indices.length;i+=3)triangles.push(indices.slice(i,i+3).map(index=>
        node.offset.map((v,k)=>v+positions[3*index+k])));
    }
    assert.deepEqual(data.route.flat(),scene.route);
    assert.equal(data.route.length,6);
    for(const [x,y,z] of data.route){
      const cross=([ax,,az],[bx,,bz])=>(bx-ax)*(z-az)-(bz-az)*(x-ax);
      assert.ok(triangles.some(tri=>{
        if(!tri.every(p=>Math.abs(p[1]-y)<1e-6))return false;
        const sides=tri.map((a,i)=>cross(a,tri[(i+1)%3]));
        return sides.every(v=>v>=-1e-6)||sides.every(v=>v<=1e-6);
      }),id+": unsupported route point "+[x,y,z]);
    }
  }
});

test("Offline floor editor and custom export agree on stairs, route, access and saved plan",t=>{
  const {root,options}=project(t);
  const page=readFileSync(editor(["map"],root),"utf8");
  editor(["map","--check"],root);
  class Element{
    style={};children=[];value="";
    append(b){this.children.push(b)}
    add(b){this.append(b)}
    replaceChildren(...list){this.children=list}
  }
  const els={},get=id=>els[id]??=new Element();
  get("tool").value="floor";
  const context=createContext({document:{getElementById:get,querySelector:get,createElement:()=>new Element()},
    Option:Element,structuredClone});
  runInContext(page.split("<script>")[1].split("</script>")[0],context);
  assert.equal(get("map").children.length,9);assert.equal(get("save").disabled,false);
  get("tool").value="stairs";get("tool").onchange();
  get("map").children[0].onclick();assert.equal(get("save").disabled,true);
  get("undo").onclick();assert.equal(get("save").disabled,false);
  get("redo").onclick();assert.equal(get("save").disabled,true);
  get("map").children[0].onclick();assert.equal(get("level").value,1);
  get("risers").valueAsNumber=2;
  get("map").children[2].onclick();assert.equal(get("save").disabled,false);
  const plan=JSON.parse(runInContext("JSON.stringify(plan)",context));
  assert.deepEqual(plan,buildingPlan(options));
  const file=root+"/edited.json";
  writeFileSync(file,JSON.stringify(plan));
  editor(["map","--build",file],root);editor(["map","--build",file,"--check"],root);
  const base=root+"/out/export/custom/catalog/map";
  const map=readJson(base+".map.json"),scene=readJson(base+".vhkscene");
  assert.deepEqual(map.plan,plan);assert.deepEqual(scene.route,map.route.flat());
  assert.equal(map.stairs.length,1);assert.equal(map.interactions.length,1);
  for(const p of map.stairs[0].points)assert.ok(map.route.some(q=>String(p)===String(q)));
  const expected=JSON.parse(runInContext("JSON.stringify(inspect(plan).interactions[0])",context));
  const unity=([x,y,z])=>[x,y,-z].map(n=>Number((n*map.unit).toFixed(7)));
  assert.deepEqual(map.interactions[0].position,unity(expected.at));
  assert.deepEqual(map.interactions[0].access,unity(expected.access));
});
