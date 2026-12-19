import test from "node:test";
import assert from "node:assert/strict";
import { tempProject,removeProject } from "./support.mjs";
import { buildVariant,inventory } from "../tools/workbench.mjs";
import { styles,styleScene } from "../tools/styles.mjs";
import { colorways } from "../tools/colorways.mjs";

const ink={title:"Ink",ramp:["#000000","#CC3366","#FFFFFF"],mix:1,levels:4,
  finish:{rough:.8,detail:.2,wear:.5}};
function setup(t,profile=ink){
  const root=tempProject("styles",{
    "art/catalog.json":JSON.stringify({models:{gem:{kind:"prop",file:"gem.bbt"}}}),
    "art/gem.bbt":"model gem\npalette primary #778899 glow #45FFAA\ngroup Body 0 0 0\nbox Body rim 0 0 0 4 3 2 primary\nbox Body tip 0 3 0 1 1 1 glow neon\n"
  },{generation:{jobs:{},artStyles:{ink:profile}}});
  t.after(()=>removeProject(root));
  return root;
}

test("Styles affect GLB, Unity and previews without changing geometry or legacy builds",t=>{
  const root=setup(t),p={id:"gem",view:"34",mode:"sharp"};
  assert.deepEqual(inventory(root).profiles,[{id:"ink",title:"Ink"}]);
  const base=buildVariant(p,root),styled=buildVariant({...p,style:"ink"},root);
  assert.equal(base.triangles,styled.triangles);
  for(const ext of ["glb","vhkscene","png"])assert.notEqual(base.files["gem."+ext],styled.files["gem."+ext]);
  assert.deepEqual(buildVariant({...p,style:""},root).files,base.files);
  assert.equal(colorways("gem",root,false,false,true),colorways("gem",root,true,false,true));
  assert.throws(()=>buildVariant({...p,style:"constructor"},root),/unknown style/);
});

test("Style keeps neon, local paint and material overrides independent of copies",()=>{
  const plate={color:"#808080",pick:{part:0},finish:{mask:"g",metal:.8,detail:1,bevel:.1}};
  const neon={color:"#AAFFEE",material:"neon"};
  const scene={restBoxes:[plate,{...plate,pick:{part:0,copy:true}},neon]};
  const [a,b,c]=styleScene(scene,ink,[{key:"rim"}],{detail:.4,edits:[
    {key:"rim",color:"#010203",finish:{detail:0,rough:.1}}
  ]}).restBoxes;
  assert.equal(a.color,"#010203");
  assert.equal(a.finish.detail,0);
  assert.equal(a.finish.rough,.1);
  assert.equal(b.finish.detail,.4);
  assert.equal(b.finish.mask,"g");
  assert.equal(b.finish.bevel,.1);
  assert.equal(b.finish.rough,.8);
  assert.equal(b.color,"#AA5555");
  assert.deepEqual(c,neon);
  assert.equal(plate.finish.detail,1);
});

test("Broken profiles name the config and field",t=>{
  for(const patch of [{ramp:["#222222"]},{levels:1},{mix:2},{finish:{rough:-1}}]){
    const root=setup(t,{...ink,...patch});
    assert.throws(()=>styles(root),new RegExp("voxel.config.json: generation.artStyles.ink: invalid "+Object.keys(patch)[0]));
  }
});
