import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {Worker} from "node:worker_threads";
import {readFileSync,readdirSync,writeFileSync,unlinkSync} from "node:fs";
import {verifyRelease,compareReleases} from "../tools/releases.mjs";
import {setTimeout as delay} from "node:timers/promises";
import {tempProject,removeProject,PROBE_BBT} from "./support.mjs";
import {buildVariant,serve} from "../tools/workbench.mjs";
import {buildProject} from "../tools/project_build.mjs";
import {main as quality} from "../tools/quality.mjs";
import {main as exportCatalog} from "../tools/catalog.mjs";

function fixture(t,configPatch={}){
  const root=tempProject("studio-project",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },configPatch);
  t.after(()=>removeProject(root));
  return root;
}
const preset={version:1,id:"probe",mode:"sharp",view:"front",edits:[
  {added:true,key:"probe/Body/block_1",shape:"box",xyz:[1,2,3,2,2,2],color:"#446699",finish:{opacity:.4}}
]};

test("Added blocks retain identity, colour, opacity and picking through the real Studio build",t=>{
  const root=fixture(t);
  const a=buildVariant({...preset,roblox:true},root);
  const b=buildVariant({...preset,edits:[]},root);
  assert.equal(a.blocks,b.blocks+1);
  assert.equal(a.parts.find(p=>p.added).key,preset.edits[0].key);
  assert.match(Buffer.from(a.files["probe.bbt"],"base64").toString(),/box Body block_1 1 2 3 2 2 2 primary#446699/);
  assert.ok(a.files["probe.rbxmx"]&&a.files["probe.luau"]);
  const glb=Buffer.from(a.files["probe.glb"],"base64");
  assert.ok(JSON.parse(glb.toString("utf8",20,20+glb.readUInt32LE(12))).materials.some(m=>m.alphaMode==="BLEND"));
  for(const key of ["probe/Body/torso","probe/Body/new\nbox","probe/Gone/item"])
    assert.throws(()=>buildVariant({...preset,edits:[{...preset.edits[0],key}]},root),/block/);
});

test("A complete project is published only on success and checks detect modified output",t=>{
  const root=fixture(t);
  const first=buildProject(root,{preset});
  const files=JSON.parse(readFileSync(first.folder+"/manifest.json")).files.map(f=>f.file);
  for(const name of ["catalog/probe.glb","catalog/probe.vhkscene","roblox/probe.rbxmx","variant/probe.bbt","quality/probe.json","Studio.html"])
    assert.ok(files.includes(name),name);
  assert.equal(buildProject(root,{preset,check:true}).tag,first.tag);
  assert.throws(()=>buildProject(root,{progress(){throw Error("cancel")}}),/cancel/);
  assert.deepEqual(readdirSync(root+"/out/export/releases"),[first.tag]);
  writeFileSync(first.folder+"/catalog/probe.glb","changed");
  assert.throws(()=>buildProject(root,{preset,check:true}),/изменилось/);
  assert.equal(readFileSync(first.folder+"/catalog/probe.glb","utf8"),"changed");
});

test("Offline release inspection reports changes, missing files and extra files without rebuilding",t=>{
  const root=fixture(t);
  const a=buildProject(root),b=buildProject(root,{preset});
  assert.equal(verifyRelease(a.tag,root).bytes,a.bytes);
  const diff=compareReleases(a.tag,b.tag,root);
  assert.equal(diff.byteDelta,b.bytes-a.bytes);
  assert.ok(diff.added.includes("variant/probe.bbt"));
  assert.deepEqual(diff.removed,[]);
  assert.throws(()=>verifyRelease("../"+a.tag,root),/Invalid release ID/);
  const glb=a.folder+"/catalog/probe.glb",bytes=readFileSync(glb);
  bytes[bytes.length-1]^=1;
  writeFileSync(glb,bytes);
  unlinkSync(a.folder+"/roblox/probe.luau");
  writeFileSync(a.folder+"/unexpected.txt","extra");
  assert.throws(()=>verifyRelease(a.tag,root),/added: unexpected.txt\nremoved: roblox\/probe.luau\nchanged: catalog\/probe.glb/);
  assert.deepEqual(readFileSync(glb),bytes);
  writeFileSync(b.folder+"/manifest.json","{}");
  assert.throws(()=>verifyRelease(b.tag,root),/manifest.json/);
});

test("Quality --all covers standalone catalog assets even without generation jobs",t=>{
  const root=fixture(t);
  exportCatalog(["--all"],root);
  quality(["--all"],root);
  const file=root+"/out/export/quality/probe.json";
  assert.equal(JSON.parse(readFileSync(file,"utf8")).id,"probe");
  writeFileSync(file,"{}");
  quality(["--jobs","--check"],root);
  assert.throws(()=>quality(["--all","--check"],root),/probe.json/);
});

test("A missing configured preset fails before any asset export",t=>{
  const root=fixture(t,{generation:{studioPresets:[{title:"Missing",file:"missing.preset.json"}]}});
  const steps=[];
  assert.throws(()=>buildProject(root,{progress:s=>steps.push(s.step)}),/missing\.preset\.json/);
  assert.deepEqual(steps,[]);
});

test("Concurrent build workers share one verified release and clean up cancelled staging",async t=>{
  const root=fixture(t);
  const build=async cancelled=>{
    const cancel=new Int32Array(new SharedArrayBuffer(4));
    if(cancelled)Atomics.store(cancel,0,1);
    const worker=new Worker(new URL("../tools/project_build.mjs",import.meta.url),{
      workerData:{task:"studio-project",cfg:root,preset,cancel},execArgv:[]});
    let reply;
    worker.on("message",message=>{reply=message});
    const [exit]=await once(worker,"exit");
    assert.equal(exit,0);
    return reply;
  };
  const [first,other,stopped]=await Promise.all([build(false),build(false),build(true)]);
  assert.ok(first.result,first.error);
  assert.ok(other.result,other.error);
  assert.ok(stopped.error);
  assert.equal(first.result.tag,other.result.tag);
  assert.equal(verifyRelease(first.result.tag,root).bytes,other.result.bytes);
  assert.deepEqual(readdirSync(root+"/out/export/releases"),[first.result.tag]);
});

test("Studio builds through a worker and rejects cross-origin requests",async t=>{
  const root=fixture(t),server=serve(root);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const url="http://127.0.0.1:"+server.address().port;
  const start=origin=>fetch(url+"/project",{method:"POST",headers:{origin,"Content-Type":"application/json"},body:JSON.stringify({preset})});
  try{
    assert.equal((await start("https://example.org")).status,403);
    assert.equal((await start(url)).status,202);
    let status;
    for(let i=0;i<300;i++){
      status=await (await fetch(url+"/project")).json();
      if(!status.running)break;
      await delay(50);
    }
    assert.equal(status.result?.assets,1,status.error??"worker timeout");
    const manifest=await (await fetch(url+"/manifest.json")).json();
    assert.equal(manifest.files.length+1,status.result.files);
  }finally{server.close()}
});
