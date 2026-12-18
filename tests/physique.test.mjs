import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tempProject,removeProject,nearList } from "./support.mjs";
import { outfits } from "../tools/wardrobe.mjs";
import { loadCatalog } from "../tools/catalog.mjs";
import { lineup } from "../tools/lineup.mjs";
import { clearance } from "../tools/quality.mjs";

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

test("Ground report finds a mid-clip penetration inherited from a parent",t=>{
  const scene=loadCatalog(outfits(setup(t))).build("actor-normal");
  scene.clips=[{name:"Swing",motion:[{group:"host.Body",times:[0,1,2],deltas:[[0,0,0],[0,-7*scene.grid,0],[0,0,0]]}]}];
  const [hit]=clearance(scene,{part:"blade",samples:5,floor:0});
  assert.equal(hit.belowFloor,true);
  assert.equal(hit.seconds,1);
  assert.equal(hit.group,"blade.Body");
  assert.throws(()=>clearance(scene,{part:"missing",samples:5,floor:0}),/missing/);
});
