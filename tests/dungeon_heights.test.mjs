import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {createContext,runInContext} from "node:vm";
import {PROBE_BBT,tempProject,removeProject,readJson} from "./support.mjs";
import {inspectPlan,dungeonEntries} from "../tools/dungeon.mjs";
import {main as editor} from "../tools/dungeon_editor.mjs";

const plan={floor:[[0,0],[1,0],[2,0],[0,1],[1,1],[2,1]],start:[0,0],exit:[2,0],
  accents:[],encounters:[[0,1]],maxStep:1,heights:[[1,0,2],[1,1,1],[2,0,-1]]};
const job={kind:"dungeon",seed:7,width:3,rooms:2,gap:1,step:16,height:1,batch:true,
  floor:"probe",wall:"probe",gate:"probe",entry:"probe",decor:["probe"],monsters:["actor"],boss:"actor",plan};

function project(t){
  const root=tempProject("map-height",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{generation:{jobs:{map:job,actor:{kind:"loadout",parts:[{name:"mob",choices:["probe"]}],seed:1,rarity:"common",
    extra:[{name:"Move",poses:{mob:{seconds:1,joints:{Body:{axis:"x",angles:[0,1,0,-1]}}}}}]}},
    styles:{common:{palettes:[{}]}}}});
  t.after(()=>removeProject(root));
  return root;
}

test("A steep shortcut is bypassed and all other tiles remain reachable",()=>{
  assert.deepEqual(inspectPlan(plan),[[0,0,0],[0,1,0],[1,1,1],[2,1,0],[2,0,-1]]);
  assert.deepEqual(inspectPlan({...plan,maxStep:3}),[[0,0,0],[1,0,2],[2,0,-1]]);
  assert.throws(()=>inspectPlan({...plan,maxStep:0}),/disconnected.*1,0/);
  assert.throws(()=>inspectPlan({...plan,maxStep:undefined}),/maxStep/);
  assert.throws(()=>inspectPlan({...plan,heights:[[1,0,2],[1,0,1]]}),/duplicate.*1,0/);
  assert.throws(()=>inspectPlan({...plan,heights:[[3,3,1]]}),/misplaced.*3,3/);
  assert.throws(()=>inspectPlan({...plan,heights:[[1,0,0.5]]}),/invalid height/);
});

test("Floor supports, walls, decoration and actors follow the edited height",()=>{
  const raised={...plan,maxStep:5,heights:[[0,0,1],[0,1,3],[2,0,4],[1,0,2]],accents:[[1,0]]};
  const {entries,spawns}=dungeonEntries({...job,plan:raised},{probe:{}},()=>0,assert.fail);
  assert.deepEqual(entries[0].at,[0,1,0]);
  assert.deepEqual(entries.slice(-3).map(e=>e.at),[[16,3,0],[0,2,0],[32,5,0]]);
  assert.ok(entries.some(e=>String(e.at)==="40,5,0"));
  assert.ok(entries.some(e=>String(e.at)==="32,1,0"&&e.fit[1]===3));
  assert.deepEqual(spawns.map(s=>s.at),[[0,4,16],[32,5,0]]);
});

test("Non-square dungeon slabs fit rotated tiles and close exposed risers",()=>{
  const raised={...plan,maxStep:5,heights:[[2,0,4]]};
  const sizes={probe:[2,2,8],wall:[4,4,1]};
  const run=patch=>dungeonEntries({...job,wall:"wall",plan:raised,sizes,...patch},{probe:{},wall:{}},()=>1,assert.fail);
  const {entries}=run();
  assert.deepEqual(entries[0].fit,[8,.5,2]);
  assert.equal(entries[0].yaw,90);
  assert.deepEqual(entries.find(e=>e.asset==="wall").fit,[4,1,1]);
  assert.deepEqual(entries.find(e=>String(e.at)==="32,1,0").fit,[8,1.5,2]);
  assert.throws(()=>run({sizes:{probe:[1,0,1]}}),/size for probe/);
  for(const patch of [{step:"2"},{step:Number.MAX_VALUE},{height:-1}])assert.throws(()=>run(patch),/dimensions/);
});

test("Elevation brush works on markers, samples, checks reachability and supports undo",t=>{
  const root=project(t),page=readFileSync(editor(["map"],root),"utf8");
  const ctx=new Proxy({},{get:()=>()=>{}});
  const element=()=>({dataset:{},style:{},children:[],append(b){this.children.push(b)},getContext:()=>ctx,setAttribute(){}});
  const els={},document={querySelector:s=>els[s]??=element(),createElement:element};
  const context=createContext({document,structuredClone});
  runInContext(page.split("<script>")[1].split("</script>")[0],context);
  const pen=key=>els["#tools"].children.find(b=>b.dataset.key===key).onclick();
  const click=(x,z,shiftKey=false)=>els.canvas.onclick({offsetX:70+28*x,offsetY:70+28*z,shiftKey});
  pen("height");click(2,0,true);
  assert.equal(els["#offset"].value,-1);
  els["#offset"].valueAsNumber=6;
  click(0,0);
  assert.equal(els["#save"].disabled,true);
  els["#maxStep"].valueAsNumber=6;els["#maxStep"].onchange();
  assert.equal(els["#save"].disabled,false);
  els["#undo"].onclick();assert.equal(els["#save"].disabled,true);
  els["#undo"].onclick();assert.equal(els["#save"].disabled,false);
  pen("erase");click(1,0);
  assert.equal(runInContext("plan.heights.length",context),2);
  els["#flatten"].onclick();
  assert.equal(runInContext("plan.heights",context),undefined);
  els["#undo"].onclick();
  assert.equal(runInContext("plan.heights.length",context),2);
});

test("Custom route elevations match the Unity scene and spawn height",t=>{
  const root=project(t),file=root+"/edited.json";
  writeFileSync(file,JSON.stringify(plan));
  editor(["map","--build",file],root);
  editor(["map","--build",file,"--check"],root);
  const base=root+"/out/export/custom/catalog/map";
  const data=readJson(base+".map.json"),unity=readJson(base+".vhkscene");
  assert.deepEqual(data.plan,plan);
  assert.deepEqual(data.route.flat(),unity.route);
  assert.deepEqual(data.spawns,unity.spawns);
  assert.equal(data.route[2][1],2*data.route[0][1]);
  assert.equal(data.route.at(-1)[1],0);
  assert.deepEqual(data.spawns.at(-1).position,data.route.at(-1));
});
