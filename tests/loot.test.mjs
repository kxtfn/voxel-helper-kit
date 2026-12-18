import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync,writeFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { tempProject,removeProject,readJson } from "./support.mjs";
import { configOf } from "../tools/config.mjs";
import { decodePNG } from "../tools/voxel_render.mjs";
import { loot } from "../tools/loot.mjs";

function setup(t){
  const files={},models={};
  const items=["blade","book","ore"].map((id,i)=>{
    models[id]={kind:"item",file:id+".bbt"};
    files["art/"+id+".bbt"]="model "+id+"\npalette primary "+["#000000","#FFFFFF","#2288FF"][i]+
      "\ngroup Body 0 0 0\nbox Body base -1 0 -1 2 4 2 primary\n";
    return {id,title:i===0?"</script>":id,category:i?"Materials":"Weapons",rarity:i?"common":"rare",rotation:[0,0,i*20]};
  });
  files["art/catalog.json"]=JSON.stringify({models});
  const grades={common:{title:"Common",color:"#808080"},rare:{title:"Rare",color:"#0000ff"}};
  const root=tempProject("loot",files,{generation:{loot:{items,grades,size:32,columns:2}}});
  t.after(()=>removeProject(root));
  return root;
}

test("Loot atlas preserves black and white silhouettes and all top-left and Unity rectangles",t=>{
  const root=setup(t),dir=root+"/out/export/loot/";
  loot(root);
  loot(root,true);
  const manifest=readJson(dir+"Loot.json"),sheet=decodePNG(readFileSync(dir+manifest.texture));
  const {size}=manifest;
  assert.equal(sheet.width,64);
  assert.equal(sheet.height,64);
  assert.equal(manifest.sprites[2].unityY,0);
  assert.equal(manifest.sprites[0].unityY,32);
  for(const {file,x,y} of manifest.sprites){
    const {rgba}=decodePNG(readFileSync(dir+file));
    const alpha=rgba.filter((_,k)=>k%4===3);
    assert.ok(alpha.includes(0)&&alpha.includes(255)&&alpha.some(a=>a>0&&a<255));
    for(let i=0;i<size;i++){
      const n=((y+i)*sheet.width+x)*4;
      assert.deepEqual(sheet.rgba.slice(n,n+size*4),rgba.slice(i*size*4,(i+1)*size*4));
    }
  }
  assert.equal(sheet.rgba.at(-1),0);
  writeFileSync(dir+"icons/book.png","changed");
  assert.throws(()=>loot(root,true),/Out of date.*book\.png/);
  assert.equal(readFileSync(dir+"icons/book.png","utf8"),"changed");
});

test("Offline loot selector filters, handles no results and downloads original bytes",t=>{
  const root=setup(t),html=readFileSync(loot(root),"utf8");
  const el=()=>({children:[],value:"",style:{setProperty(){}},dataset:{},setAttribute(){},add(){},
    append(...items){this.children.push(...items)},click(){this.onclick()}});
  const ids={},document={getElementById:id=>ids[id]??=el(),createElement:el};
  runInNewContext(html.split("<script>")[1].split("</script>")[0],
    {document,Image:class{},Option:class{},matchMedia:()=>({matches:false})});
  assert.equal(ids.title.textContent,"</script>");
  ids.gradePick.value="common";ids.gradePick.onchange();
  assert.equal(ids.download.download,"book.png");
  ids.query.value="ORE";ids.query.oninput();
  assert.equal(ids.download.download,"ore.png");
  assert.equal(ids.download.href.split(",")[1],readFileSync(root+"/out/export/loot/icons/ore.png","base64"));
  ids.cats.children[1].click();assert.ok(ids.detail.hidden);
  ids.reset.click();assert.equal(ids.detail.hidden,false);
  ids.grid.children[2].click();assert.equal(ids.download.download,"ore.png");
  assert.equal(decodeURIComponent(ids.manifest.href.split(",")[1]),readFileSync(root+"/out/export/loot/Loot.json","utf8"));
});

test("Loot rejects unknown assets, repeated IDs, invalid grades, unsafe image sizes and rotation",t=>{
  const cfg=configOf(setup(t)),spec=cfg.generation.loot;
  for(const [patch,re] of [[{id:"../../file"},/unknown/],[{id:"book"},/duplicate/],
    [{rarity:"unknown"},/grade/],[{rotation:[1,2]},/rotation/]]){
    const items=[{...spec.items[0],...patch},...spec.items.slice(1)];
    assert.throws(()=>loot({...cfg,generation:{loot:{...spec,items}}}),re);
  }
  spec.size=4096;
  assert.throws(()=>loot(cfg),/atlas exceeds/);
});
