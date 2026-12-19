import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync,readdirSync,existsSync} from "node:fs";
import {resolve} from "node:path";
import {at,tempProject,removeProject,PROBE_BBT,runIn} from "./support.mjs";
import {desktop} from "../tools/desktop.mjs";
import {configOf} from "../tools/config.mjs";
import {fromGLB} from "../tools/bb2glb.mjs";

function project(t) {
  const root=tempProject("desktop", {
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT),
  },{paths:{export:"custom output"}});
  t.after(()=>removeProject(root));
  return root;
}

test("Desktop protocol returns only catalog IDs or a headerless opaque BGRA image",t=>{
  const root=project(t);
  const list=runIn(root,"desktop.mjs","list");
  assert.equal(list.status,0,list.stderr);
  assert.equal(list.stdout,"probe\n");
  const result=spawnSync(process.execPath,[at("tools/desktop.mjs"),"preview","probe","iso"],
    {cwd:root,maxBuffer:2**21});
  assert.equal(result.status,0,result.stderr.toString());
  const frame=result.stdout;
  assert.equal(frame.length,512*512*4);
  assert.equal(frame.readUInt32LE(0),0xff161c26);
  let visible=0;
  for(let i=0;i<frame.length;i+=4){
    if(frame.readUInt32LE(i)!==0xff161c26)visible++;
    assert.equal(frame[i+3],255);
  }
  assert.ok(visible>0);
  assert.deepEqual(frame,desktop(["preview","probe","iso"],root));
  for(const view of ["front","side","back"])
    assert.ok(!frame.equals(desktop(["preview","probe",view],configOf(root))));
  assert.ok(!existsSync(resolve(root,"custom output")));
});

test("Desktop exports only the chosen formats and returns the primary absolute path",t=>{
  const root=project(t),folder=resolve(root,"custom output","desktop");
  const output=(cmd,ext)=>{
    const path=resolve(folder,"probe."+ext);
    assert.equal(desktop([cmd,"probe"],root),path+"\n");
    const bytes=readFileSync(path);
    desktop([cmd,"probe"],root);
    assert.deepEqual(bytes,readFileSync(path));
    return bytes;
  };
  assert.ok(fromGLB(output("glb","glb")).triangles.length>0);
  assert.deepEqual(readdirSync(folder),["probe.glb"]);
  assert.equal(JSON.parse(output("unity","vhkscene")).id,"probe");
  assert.match(output("roblox","rbxmx").toString(),/<roblox/);
  assert.deepEqual(readdirSync(folder).sort(),["probe.glb","probe.luau","probe.rbxmx","probe.vhkscene"]);
});

test("Desktop rejects unknown IDs, paths and malformed operations without stdout",t=>{
  const root=project(t);
  const result=runIn(root,"desktop.mjs","glb","../probe");
  assert.equal(result.status,1);
  assert.match(result.stderr,/catalog.json: unknown asset/);
  assert.equal(result.stdout,"");
  for(const args of [["preview","probe","constructor"],["list","extra"],["delete","probe"]])
    assert.throws(()=>desktop(args,root),/desktop.mjs/);
  assert.ok(!existsSync(resolve(root,"custom output")));
});

test("Pixel picking, draft preview, save and reset share the same source keys",t=>{
  const root=project(t);
  const run=(...args)=>desktop(args,root);
  const rows=run("parts","probe");
  const key=run("pick","probe","front","256","256").trim();
  assert.ok(key);
  const row=rows.split("\n").find(s=>s.startsWith(key+"\t")).split("\t");
  assert.equal(row.length,8);
  assert.equal(run("pick","probe","front","0","0"),"\n");
  assert.throws(()=>run("pick","probe","side","512","10"),/0\.\.511/);
  const draft=[...row.slice(0,7),"#FF00DD"].join("\t")+"\n";
  const frame=run("preview","probe","front");
  const outlined=run("preview","probe","front","--selected",key);
  assert.ok(!frame.equals(outlined));
  assert.ok(outlined.includes(Buffer.from([215,255,63,255])));
  const edited=desktop(["preview","probe","front","--draft"],root,draft);
  assert.ok(!frame.equals(edited));
  assert.equal(run("parts","probe"),rows);
  const save=spawnSync(process.execPath,[at("tools/desktop.mjs"),"save","probe","--draft"],
    {cwd:root,input:draft.replace("\n","\r\n"),encoding:"utf8"});
  assert.equal(save.status,0,save.stderr);
  const path=save.stdout.trim();
  assert.equal(readFileSync(path,"utf8"),draft);
  assert.ok(run("parts","probe").includes(row.join("\t")+draft.slice(key.length)));
  assert.deepEqual(run("preview","probe","front"),edited);
  for(const s of [draft+draft,draft.replace("#FF00DD","red"),"missing\t0\t0\t0\t1\t1\t1\t-"]){
    assert.throws(()=>desktop(["save","probe","--draft"],root,s));
    assert.equal(readFileSync(path,"utf8"),draft);
  }
  for(const cmd of ["glb","roblox","unity"]){
    const saved=readFileSync(run(cmd,"probe").trim());
    const fresh=readFileSync(desktop([cmd,"probe","--draft"],root,"").trim());
    assert.ok(!saved.equals(fresh),cmd);
    assert.equal(readFileSync(path,"utf8"),draft);
  }
  run("reset","probe");
  assert.ok(!existsSync(path));
  assert.equal(run("parts","probe"),rows);
  assert.deepEqual(readFileSync(resolve(root,"art/probe.bbt")),readFileSync(PROBE_BBT));
});
