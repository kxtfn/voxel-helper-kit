import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tempProject,removeProject,nearList } from "./support.mjs";
import { outfits } from "../tools/wardrobe.mjs";
import { loadCatalog } from "../tools/catalog.mjs";
import { lineup } from "../tools/lineup.mjs";
import { clearance } from "../tools/quality.mjs";
import { configOf } from "../tools/config.mjs";
import { customizeBody } from "../tools/physique.mjs";
import { buildVariant,inventory } from "../tools/workbench.mjs";
import { groundTrack,movingBoxes } from "../tools/orbit.mjs";
import { fromGLB } from "../tools/bb2glb.mjs";

function setup(t){
  const models={
    puppet:{kind:"character",file:"p.bbt",sockets:{
      sole:{at:[0,0,0],group:"Legs",slot:"boot"},
      shell:{at:[1,6,0],group:"Body",slot:"armor"},
      grip:{at:[2,6,0],group:"Body",slot:"weapon"}}},
    shell:{kind:"equipment",file:"s.bbt",slot:"armor",anchor:[1,0,0]},
    sword:{kind:"equipment",file:"w.bbt",slot:"weapon"}
  };
  const bbt=id=>"model "+id+"\npalette primary #778899\ngroup Body 0 0 0\nbox Body metal 0 0 0 2 2 2 primary\n";
  const puppet="model puppet\npalette primary #778899\ngroup Legs 0 4 0 Root\nbox Legs thigh -1 0 -1 2 4 2 primary\ngroup Body 0 4 0 Legs\nbox Body rib -1 4 -1 2 2 2 primary\n";
  const root=tempProject("figures",{"art/catalog.json":JSON.stringify({models}),"art/p.bbt":puppet,
    "art/s.bbt":bbt("shell"),"art/w.bbt":bbt("sword")},{generation:{
    jobs:{actor:{kind:"loadout",seed:2,rarity:"common",parts:[{name:"host",choices:["puppet"]},
      {name:"armor",choices:["shell"],attach:"host.shell"},{name:"blade",choices:["sword"],attach:"host.grip"}]}},
    styles:{common:{palettes:[{}]}},
    rigs:{puppet:{zones:{base:["Legs"],top:["Body"]},fitSlots:["armor"],floorSocket:"sole"}},
    physiques:{normal:{base:[1,1,1],top:[1,1,1]},tall:{base:[1,2,1],top:[2,1,1]}},
    wardrobe:{heroes:["actor"],slots:{size:{target:"host",type:"physique",items:{normal:{title:"A"},tall:{title:"B"}}}}}
  }});
  t.after(()=>removeProject(root));
  return root;
}

test("Custom proportions inherit the selected profile, refit equipment and leave the project intact",t=>{
  const cfg=configOf(setup(t)),g=cfg.generation;
  g.bodyEditor={min:.5,max:2,labels:{top:"Torso"}};
  const original=structuredClone(g);
  assert.equal(inventory(cfg).items.find(i=>i.id==="actor").body.zones[1].title,"Torso");
  const options={id:"actor",view:"front",mode:"sharp",set:"wardrobe",selection:{size:"tall"}};
  const body={scales:{top:[1.5,null,null]}};
  const base=buildVariant(options,cfg),edited=buildVariant({...options,body},cfg);
  assert.notEqual(base.files["actor-tall.glb"],edited.files["actor-tall.glb"]);
  assert.deepEqual(buildVariant({...options,body},cfg).files,edited.files);
  assert.deepEqual(g,original);
  const fitted=outfits(structuredClone(cfg));
  customizeBody("actor-tall",body,fitted);
  const scene=loadCatalog(fitted).build("actor-tall");
  nearList(scene.groups["host.Body"].pivot,[0,8,0]);
  nearList(scene.groups["blade.Body"].pivot,[3,10,0]);
  const width=name=>scene.restBoxes.find(b=>b.group===name).size[0];
  assert.equal(width("armor.Body"),1.5*width("blade.Body"));
  for(const body of [{profile:"missing",scales:{}},{scales:{top:[0,1,1]}},{scales:{bad:[1,1,1]}},{scales:{base:[1]}}])
    assert.throws(()=>buildVariant({...options,body},cfg),/actor-tall .*body/);
});

test("Fitted colliders share local bounds across Unity, GLB and LOD without equipment",t=>{
  const cfg={...configOf(setup(t)),unityUnitsPerStud:3};
  cfg.generation.bodyEditor={min:.5,max:2};
  cfg.generation.rigs.puppet.capsuleGroup="Body";
  cfg.generation.jobs.actor.lod={fill:.8,minVolume:1,screen:.2};
  const build=(colliders,profile="tall")=>buildVariant({id:"actor",mode:"sharp",view:"34",
    body:{profile,scales:{}},colliders},cfg);
  const files=build("both").files;
  const read=(files,key="actor")=>JSON.parse(Buffer.from(files[key+".vhkscene"],"base64"));
  const scene=read(files),low=read(files,"actor.lod1");
  const glb=fromGLB(Buffer.from(files["actor.glb"],"base64")).json;
  const scale=3*cfg.defaultGrid;
  nearList(scene.capsule.center,[0,5*scale,0]);
  nearList([scene.capsule.height,scene.capsule.radius],[10*scale,2*scale]);
  assert.deepEqual(scene.capsule,low.capsule);
  assert.equal(scene.nodes.filter(n=>n.boxCollider).length,2);
  for(const node of scene.nodes){
    const box=node.boxCollider;
    assert.equal(!!box,node.name.startsWith("host."));
    if(!box)continue;
    assert.equal(box.trigger,true);
    assert.deepEqual(low.nodes.find(n=>n.name===node.name).boxCollider,box);
    const info=glb.nodes.find(n=>n.name===node.name).extras.voxelCollider;
    nearList(box.center,info.center.map((v,i)=>i===0?-3*v:3*v));
    nearList(box.size,info.size.map(v=>3*v));
  }
  const normal=read(build("capsule","normal").files);
  assert.ok(normal.capsule.height<scene.capsule.height);
  assert.ok(!normal.nodes.some(n=>n.boxCollider));
  const joints=read(build("joints").files);
  assert.equal(joints.capsule,undefined);
  assert.equal(joints.nodes.find(n=>n.boxCollider).boxCollider.trigger,false);
  assert.throws(()=>build("invalid"),/colliders: unknown mode/);
});

test("Between-key ground correction protects rotating soles",t=>{
  const scene=loadCatalog(outfits(setup(t))).build("actor-normal");
  scene.motion=[{group:"host.Legs",times:[0,1,2],direction:[0,0,1],degrees:[-25,25,-25]}];
  groundTrack(scene,{root:"host.Legs",feet:["host.Legs"],checkBetweenKeys:true},assert.fail);
  scene.clips=[{name:"Tilt",motion:scene.motion}];
  assert.equal(clearance(scene,{part:"host",samples:9,floor:0})[0].belowFloor,false);
});

test("Ground keys include a short dip on the parent even with a denser second channel",t=>{
  const scene=loadCatalog(outfits(setup(t))).build("actor-tall");
  scene.motion=[
    {group:"host.Body",times:[0,.11,1],deltas:[[0,0,0],[0,-3,0],[0,0,0]]},
    {group:"host.Legs",times:[0,.25,.5,.75,1],direction:[0,0,1],degrees:[0,0,0,0,0]}
  ];
  const floor=t=>{const box=movingBoxes(scene,t).find(b=>b.group==="blade.Body");return box.cf[1]-box.size[1]/2};
  const base=floor(0);
  scene.clips=[{name:"Dip",motion:scene.motion,loop:true}];
  const [hit]=clearance(scene,{part:"blade",samples:2,floor:base});
  assert.equal(hit.seconds,.11);
  assert.equal(hit.minimum,-3);
  groundTrack(scene,{root:"host.Legs",feet:["blade.Body"]},assert.fail);
  assert.equal(floor(.11),base);
  nearList([floor(-.89)],[floor(.11)]);
  assert.equal(clearance(scene,{part:"blade",samples:101,floor:base})[0].belowFloor,false);
});

test("One-shot foot clearance includes a held final pose while loops wrap in both directions",t=>{
  const scene=loadCatalog(outfits(setup(t))).build("actor-normal");
  scene.motion=[{group:"host.Body",times:[0,.2,1],deltas:[[0,0,0],[0,2,0],[0,-3,0]]}];
  scene.clips=[{name:"Drop",motion:scene.motion,loop:false}];
  const at=t=>movingBoxes(scene,t).find(b=>b.group==="blade.Body").cf[1];
  assert.equal(at(-.5),at(.5));
  assert.equal(at(.1),at(0)+1);
  assert.equal(at(1),at(0));
  const [hit]=clearance(scene,{part:"blade",samples:2,floor:0});
  assert.equal(hit.seconds,1);
  scene.motion[0].holdEnd=true;
  assert.equal(at(-.25),at(0));
  assert.equal(at(2),at(0)-3);
});

test("Floor stays fixed while child pivots, armor and weapon sockets follow the parent",t=>{
  const root=setup(t),cfg=outfits(root),catalog=loadCatalog(cfg);
  const a=catalog.build("actor-normal"),b=catalog.build("actor-tall");
  nearList(b.groups["host.Body"].pivot,[0,8,0]);
  nearList(b.groups["armor.Body"].pivot,[0,10,0]);
  nearList(b.groups["blade.Body"].pivot,[4,10,0]);
  const box=(scene,key)=>scene.restBoxes.find(v=>v.group===key);
  assert.equal(box(b,"host.Legs").cf[1]-box(b,"host.Legs").size[1]/2,0);
  assert.equal(box(b,"armor.Body").size[0],box(a,"armor.Body").size[0]*2);
  assert.deepEqual(box(a,"blade.Body").size,box(b,"blade.Body").size);
  assert.deepEqual(a,catalog.build("actor-normal"));
  cfg.generation.physiques.tall.top[0]=0;
  assert.throws(()=>loadCatalog(cfg).build("actor-tall"),/host.*invalid zone top/);
  const file=lineup("wardrobe","size",root);
  assert.equal(readFileSync(file).readUInt32BE(16),768);
  lineup("wardrobe","size",root,true);
});

test("Opposite body scale limits preserve floor and attachment pivots during a rotated pose",t=>{
  const cfg=configOf(setup(t)),job=cfg.generation.jobs.actor;
  cfg.generation.bodyEditor={min:.5,max:2};
  job.parts[0].yaw=90;
  job.parts[0].pose={seconds:1,joints:{Body:{axis:"x",angles:[0,90,-90,0]}}};
  for(const [base,top] of [[.5,2],[2,.5]]){
    const variant=structuredClone(cfg);
    customizeBody("actor",{scales:{base:[1,base,1],top:[top,top,1]}},variant);
    const scene=loadCatalog(variant).build("actor");
    const grid=scene.grid,hinge=4*base;
    nearList(scene.groups["host.Body"].pivot,[0,hinge,0]);
    nearList(scene.groups["blade.Body"].pivot,[0,hinge+2*top,-2*top]);
    for(const seconds of [0,.25,.5,1]){
      const boxes=movingBoxes(scene,seconds);
      const sole=boxes.find(b=>b.group==="host.Legs");
      assert.equal(sole.cf[1]-sole.size[1]/2,0);
      const blade=boxes.find(b=>b.group==="blade.Body");
      const pin=[0,1,2].map(i=>blade.cf[i]-grid*blade.cf.slice(3+i*3,6+i*3).reduce((s,n)=>s+n));
      const reach=Math.hypot(pin[0],pin[1]-grid*hinge,pin[2]);
      nearList([reach],[grid*2*top*Math.SQRT2]);
    }
  }
});

test("Ground report finds a mid-clip penetration inherited from a parent",t=>{
  const scene=loadCatalog(outfits(setup(t))).build("actor-normal");
  scene.clips=[{name:"Swing",motion:[{group:"host.Body",times:[0,1,2],deltas:[[0,0,0],[0,-7*scene.grid,0],[0,0,0]]}]}];
  const [hit]=clearance(scene,{part:"blade",samples:5,floor:0});
  assert.equal(hit.belowFloor,true);
  assert.equal(hit.seconds,1);
  assert.equal(hit.group,"blade.Body");
  assert.throws(()=>clearance(scene,{part:"missing",samples:5,floor:0}),/missing/);
});

test("Fitted slots combine body dimensions and rotated attachment axes without scaling held items",t=>{
  const cfg=outfits(setup(t)),job=cfg.generation.jobs["actor-tall"];
  const [host,armor]=job.parts;
  host.fit=[1.5,1.25,2];host.scale=2;
  armor.yaw=90;armor.fit=[1,.5,1];armor.scale=.75;
  const scene=loadCatalog(cfg).build("actor-tall");
  const box=key=>scene.restBoxes.find(b=>b.group===key);
  const unit=scene.grid*2;
  nearList(box("armor.Body").size,[unit*4*.75,unit*2.5*.5*.75,unit*6*.75]);
  nearList(box("blade.Body").size,[unit,unit,unit]);
  delete host.physique;
  const plain=loadCatalog(cfg).build("actor-tall");
  nearList(plain.restBoxes.find(b=>b.group==="armor.Body").size,[unit*4*.75,unit*2.5*.5*.75,unit*3*.75]);
});

test("Optional equipment boxes follow refitting on both LODs without changing the body capsule",t=>{
  const cfg=configOf(setup(t)),job=cfg.generation.jobs.actor;
  cfg.generation.rigs.puppet.capsuleGroup="Body";
  job.parts[0].physique="tall";
  job.lod={fill:.8,minVolume:1,screen:.2};
  const params={id:"actor",mode:"sharp",view:"34",colliders:"both"};
  const read=(files,key="actor")=>JSON.parse(Buffer.from(files[key+".vhkscene"],"base64"));
  const before=read(buildVariant(params,cfg).files);
  job.parts[1].collider=true;
  const files=buildVariant(params,cfg).files,scene=read(files);
  assert.deepEqual(scene.capsule,before.capsule);
  const equipment=s=>s.nodes.find(n=>n.name==="armor.Body").boxCollider;
  const box=equipment(scene);
  assert.deepEqual(box,equipment(read(files,"actor.lod1")));
  nearList(box.size,[4,2,2].map(n=>n*cfg.defaultGrid*cfg.unityUnitsPerStud));
  assert.equal(box.trigger,true);
  const glb=fromGLB(Buffer.from(files["actor.glb"],"base64")).json;
  const item=glb.nodes.find(n=>n.name==="armor.Body").extras.voxelCollider;
  nearList(box.size,item.size.map(n=>n*cfg.unityUnitsPerStud));
  job.parts[1].collider="yes";
  assert.throws(()=>buildVariant(params,cfg),/armor.*boolean collider/);
});
