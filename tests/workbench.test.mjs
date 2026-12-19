import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { Script,runInNewContext } from "node:vm";
import { tempProject,removeProject } from "./support.mjs";
import { serve,workbench,buildVariant } from "../tools/workbench.mjs";

function setup(t){
  const root=tempProject("studio",{
    "art/catalog.json":JSON.stringify({models:{rock:{kind:"prop",file:"rock.bbt"}}}),
    "art/rock.bbt":"model rock\npalette primary #778899\ngroup Body 0 0 0\nbox Body rock 0 0 0 4 3 2 primary\n"
  },{generation:{jobs:{cairn:{kind:"assembly",seed:1,parts:[{name:"one",choices:["rock"]}]}}}});
  t.after(()=>removeProject(root));
  return root;
}
const params={id:"cairn",view:"front",seed:2,mode:"sharp"};
test("Local studio restricts paths and origins and exports without overwriting the catalog",async t=>{
  const root=setup(t),server=serve(root);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const url="http://127.0.0.1:"+server.address().port;
  const html=await (await fetch(url)).text();
  const source=html.split("<script>")[1].split("</script>")[0];
  const ids={};
  class Element {
    constructor(){this.children=[];this.value=""}
    get valueAsNumber(){return Number(this.value)}
    append(...children){this.children.push(...children)}
    replaceChildren(...children){this.children=children}
    add(child){this.append(child)}
    get options(){return this.children}
    setAttribute(){}
    querySelectorAll(){return []}
  }
  const document={getElementById:id=>ids[id]??=new Element(),createElement:()=>new Element()};
  runInNewContext(source,{document,structuredClone,Image:Element,Option:Element,location:{protocol:"http:"},
    atob,URL,Blob,fetch:(path,o)=>fetch(url+path,{...o,headers:{...o.headers,Origin:url}})});
  await ids.build.onclick();
  assert.ok(!ids.viewer.hidden,ids.status.textContent);
  ids.angle.value="side";
  ids.pinBuild.onclick();
  const pinned=ids.reference.src;
  assert.match(pinned,/^data:image\/png;base64,/);
  const preset=JSON.parse(decodeURIComponent(ids.leftPreset.href.split(",")[1]));
  assert.equal(preset.version,1);
  assert.equal(preset.view,"34");
  assert.equal(ids.left.hidden,false);
  ids.compare.onclick();
  assert.equal(ids.pinBuild.hidden,true);
  assert.match(ids.rightLabel.textContent,/Исходная/);
  ids.compare.onclick();
  const viewer=await (await fetch(ids.viewer.href)).text();
  assert.ok(viewer.includes("glb"));
  new Script(viewer.split("<script>")[1].split("</script>")[0]);
  ids.module.value="rock";ids.module.onchange();
  ids.piece.value="rock/Body/rock";ids.piece.onchange();
  ids.finishFields.children[0].children[1].value="0.15";
  ids.n3.value="7";ids.apply.onclick();
  assert.equal(ids.changes.textContent,"· 1");
  ids.undo.onclick();assert.equal(ids.changes.textContent,"");
  ids.redo.onclick();assert.equal(ids.changes.textContent,"· 1");
  await ids.build.onclick();
  assert.equal(ids.reference.src,pinned);
  assert.match(ids.meta.textContent,/44 треугольников/);
  assert.equal(ids.pinBuild.hidden,false);
  ids.unpin.onclick();
  assert.equal(ids.left.hidden,true);
  assert.equal(ids.rightLabel.textContent,"");
  assert.ok(ids.extra.children.some(a=>a.download==="rock.bbt"));
  ids.pinBuild.onclick();
  const pinnedAgain=ids.reference.src;
  ids.file.files=[{size:100,text:async()=>JSON.stringify({...params,version:2})}];
  await ids.file.onchange();
  assert.match(ids.status.textContent,/version/);
  assert.equal(ids.reference.src,pinnedAgain);
  ids.file.files=[{size:100,text:async()=>JSON.stringify({...params,id:"rock"})}];
  await ids.file.onchange();
  assert.equal(ids.key.textContent,"rock");
  assert.equal(ids.left.hidden,false);
  assert.equal(ids.reference.src,pinnedAgain);
  ids.reset.onclick();
  workbench(root,true);
  assert.equal((await fetch(url+"/voxel.config.json")).status,404);
  const post=(body,origin=url)=>fetch(url+"/build",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
  assert.equal((await post(params,"https://other.invalid")).status,403);
  assert.equal((await post({...params,id:"../test"})).status,400);
  assert.equal((await post({...params,version:2})).status,400);
  const animated=await (await post({...params,version:1,checkMotion:true,
    customClips:[{clip:"Still",seconds:1,loop:true}]})).json();
  assert.deepEqual(animated.overlaps,[]);
  assert.deepEqual(JSON.parse(Buffer.from(animated.files["cairn.intersections.json"],"base64")),{id:"cairn",overlaps:[]});
  const result=await (await post(params)).json();
  assert.equal(result.blocks,1);
  assert.equal(Buffer.from(result.files["cairn.glb"],"base64").toString("ascii",0,4),"glTF");
  assert.equal(JSON.parse(Buffer.from(result.files["cairn.vhkscene"],"base64")).triangles,result.triangles);
  assert.ok(!existsSync(root+"/out/export/catalog/cairn.glb"));
});
test("Invalid presets are rejected before building models",t=>{
  const root=setup(t);
  for(const p of [{view:"invalid"},{mode:"custom",bevel:1},{detail:-1},{seed:2.5},{set:"../invalid"}])
    assert.throws(()=>buildVariant({...params,...p},root),/Studio/);
});
