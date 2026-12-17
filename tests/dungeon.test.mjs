import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync,existsSync } from "node:fs";
import { Script } from "node:vm";
import { tempProject,removeProject,readJson } from "./support.mjs";
import { inspectPlan,planDungeon } from "../tools/dungeon.mjs";
import { main as editor } from "../tools/dungeon_editor.mjs";
import { distantScene } from "../tools/lod.mjs";
import { main,loadCatalog } from "../tools/catalog.mjs";

const job={kind:"dungeon",rooms:4,width:3,gap:2,seed:77,step:2,height:1,batch:true,
  floor:"cube",wall:"cube",decor:["cube"],entry:"cube",gate:"cube",monsters:["bat"],boss:"king",title:"</script>"};
const lod={fill:1,minVolume:.1,screen:.2};

test("Room generation is repeatable and has a contiguous route around decorations",()=>{
  assert.deepEqual(planDungeon(job),planDungeon(job));
  assert.notDeepEqual(planDungeon(job),planDungeon({...job,seed:0}));
  for(let seed=0;seed<64;seed++){
    const plan=planDungeon({...job,seed}),route=inspectPlan(plan);
    assert.deepEqual(route[0],plan.start);
    assert.deepEqual(route.at(-1),plan.exit);
    assert.equal(plan.encounters.length,job.rooms-2);
    for(const [i,[x,z]] of route.entries()){
      assert.ok(!plan.accents.some(p=>String(p)===String([x,z])));
      if(i)assert.equal(Math.abs(x-route[i-1][0])+Math.abs(z-route[i-1][1]),1);
    }
  }
});

test("Plans reject disconnected paths, duplicate markers and misplaced actors",()=>{
  const plan={floor:[[0,0],[1,0],[2,0]],start:[0,0],exit:[2,0],accents:[],encounters:[]};
  assert.throws(()=>inspectPlan({...plan,accents:[[1,0]]}),/disconnect/);
  assert.throws(()=>inspectPlan({...plan,exit:plan.start}),/duplicate/);
  assert.throws(()=>inspectPlan({...plan,encounters:[[3,0]]}),/misplaced/);
  assert.throws(()=>planDungeon({...job,width:4}),/odd/);
});

test("Distant boxes preserve joints and neon and never mutate the original",()=>{
  const box=(x,group,material="metal",s=1)=>({group,material,cf:[x,0,0,1,0,0,0,1,0,0,0,1],size:[s,s,s]});
  const scene={id:"a",grid:1,restBoxes:[box(0,"A"),box(1,"A"),box(2,"B"),box(4,"A","neon",.1)]};
  const copy=structuredClone(scene);
  const low=distantScene(scene,{generation:{jobs:{a:{lod}}}});
  assert.deepEqual(scene,copy);
  assert.equal(low.restBoxes.length,3);
  assert.deepEqual(low.restBoxes[0].size,[2,1,1]);
  assert.ok(low.restBoxes.some(b=>b.material==="neon"));
  assert.ok(low.restBoxes.some(b=>b.group==="B"));
});

function setup(t){
  const bat={kind:"loadout",parts:[{name:"mob",choices:["cube"]}],seed:1,rarity:"common",lod,
    extra:[{name:"Fly",poses:{mob:{seconds:1,joints:{Body:{axis:"x",angles:[0,10,0,-10]}}}}}]};
  const root=tempProject("rooms",{
    "art/catalog.json":JSON.stringify({models:{cube:{kind:"prop",file:"cube.bbt"}}}),
    "art/cube.bbt":"model cube\npalette primary #778899\ngroup Body 0 0 0\nbox Body tile 0 0 0 2 1 2 primary\n"
  },{generation:{jobs:{map:job,bat,king:bat},styles:{common:{palettes:[{}]}}}});
  t.after(()=>removeProject(root));
  return root;
}

test("Offline editor runs, validates a blocked route and restores with undo",t=>{
  const root=setup(t),path=editor(["map"],root);
  editor(["map","--check"],root);
  const html=readFileSync(path,"utf8");
  const script=new Script(html.split("<script>")[1].split("</script>")[0]);
  const ctx=new Proxy({},{get:()=>()=>{}});
  const element=()=>({dataset:{},style:{},children:[],append(b){this.children.push(b)},getContext:()=>ctx,setAttribute(){}});
  const els={},document={querySelector:s=>els[s]??=element(),createElement:element};
  script.runInNewContext({document,structuredClone});
  assert.equal(els["#save"].disabled,false);
  els["#tools"].children[1].onclick();
  const p=planDungeon(job),[x,z]=p.floor[0];
  const offset=(v,k)=>(v-Math.min(...p.floor.map(q=>q[k]))+2)*28+14;
  els.canvas.onclick({offsetX:offset(x,0),offsetY:offset(z,1)});
  assert.equal(els["#save"].disabled,true);
  els["#undo"].onclick();
  assert.equal(els["#save"].disabled,false);
});

test("Custom export keeps originals intact and embeds route and enemies in Unity",t=>{
  const root=setup(t),file=root+"/map.json";
  const plan=planDungeon({...job,seed:5});
  writeFileSync(file,JSON.stringify(plan));
  editor(["map","--build",file],root);
  editor(["map","--build",file,"--check"],root);
  const base=root+"/out/export/custom/catalog/map";
  const data=readJson(base+".map.json"),unity=readJson(base+".vhkscene");
  assert.deepEqual(data.plan,plan);
  assert.deepEqual(unity.route,data.route.flat());
  assert.deepEqual(unity.spawns,data.spawns);
  assert.equal(data.spawns.length,job.rooms-1);
  assert.equal(data.spawns.at(-1).asset,"king");
  assert.deepEqual(data.spawns.at(-1).position,data.route.at(-1));
  assert.ok(!existsSync(root+"/out/export/catalog/map.glb"));
});

test("Standalone motion set exports a second animated detail level",t=>{
  const root=setup(t);
  assert.equal(loadCatalog(root).build("bat").clipName,"Fly");
  main(["bat"],root);
  const base=root+"/out/export/catalog/bat.lod1";
  assert.equal(readJson(base+".vhkscene").lodScreen,lod.screen);
  const buf=readFileSync(base+".glb");
  assert.equal(JSON.parse(buf.toString("utf8",20,20+buf.readUInt32LE(12))).animations[0].name,"Fly");
});
