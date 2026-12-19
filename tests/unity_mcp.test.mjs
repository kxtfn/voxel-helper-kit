import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync,readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {tempProject,removeProject,runIn} from "./support.mjs";
import {checkProject,respond,verifyUnity,verifyRelease} from "../tools/unity_mcp.mjs";

test("Unity release requires coverage even when individual assets import successfully",async()=>{
  const run=changes=>verifyRelease(null,async name=>({
    connected:true,project:"check",bridge:"8",poolChecks:1,lodPixels:[281,233],autoLodPixels:[250,70,250],
    playing:name==="unity_playtest",models:2,meshes:4,
    importChecks:2,wardrobeChecks:1,fitChecks:1,alphaChecks:2,overlapChecks:2,rejectedInputs:4,
    clips:2,effects:2,lodLevels:2,animatedEffects:2,eventsReceived:6,bursts:6,...changes
  }));
  assert.equal((await run({})).returnedToEditMode,true);
  await assert.rejects(run({clips:0,lodLevels:0,animatedEffects:0,eventsReceived:0,bursts:0}),
    /check: .*animation clips.*LOD pair.*animated effect.*three speeds.*burst/);
  await assert.rejects(run({eventsReceived:4,bursts:4}),/three speeds/);
  await assert.rejects(run({bursts:3}),/one burst/);
  await assert.rejects(run({poolChecks:0}),/effect pool and light budget/);
  await assert.rejects(run({rejectedInputs:3}),/invalid hierarchy/);
  await assert.rejects(run({fitChecks:0}),/BoxCollider/);
  await assert.rejects(run({importChecks:1,wardrobeChecks:0,alphaChecks:0}),/import settings.*wardrobe.*transparency/);
  for(const overlapChecks of [undefined,0,1,3])
    await assert.rejects(run({overlapChecks}),/particle overlap/);
  for(const lodPixels of [undefined,[],[123],[123,0]])
    await assert.rejects(run({lodPixels}),/rendered LOD/);
  for(const autoLodPixels of [undefined,[],[230,56],[230,0,230],[230,56,-1]])
    await assert.rejects(run({autoLodPixels}),/automatic LOD/);
  const pairs={lodLevels:4,lodPixels:[213,140,51,80]};
  await assert.rejects(run(pairs),/automatic LOD/);
  await run({...pairs,autoLodPixels:[200,40,200,60,10,60]});
});

test("Unity check compares imports and catches delayed errors without touching a running scene",async()=>{
  const calls=[];
  const fake=async name=>{
    calls.push(name);
    return {connected:true,bridge:"3",playing:name==="unity_playtest",models:2,meshes:5,clips:3,errors:[]};
  };
  assert.equal((await verifyUnity(null,fake)).returnedToEditMode,true);
  assert.deepEqual(calls,["unity_status","unity_validate","unity_playtest","unity_status","unity_errors"]);
  await assert.rejects(verifyUnity(null,async()=>({connected:true,playing:true})),/already playing/);
  calls.length=0;
  await assert.rejects(verifyUnity(null,async name=>({...await fake(name),clips:name==="unity_playtest"?2:3})),/counts/);
  assert.deepEqual(calls.slice(-2),["unity_status","unity_errors"]);
  await assert.rejects(verifyUnity(null,async name=>({...await fake(name),errors:name==="unity_errors"?["late failure"]:[]})),/late failure/);
});

const rpc=(method,params)=>({jsonrpc:"2.0",id:1,method,params});
test("Unity command line tools use the active project instead of the kit's Editor",t=>{
  const root=tempProject("unity-cli");
  t.after(()=>removeProject(root));
  const status=runIn(root,"unity_mcp.mjs","unity_status");
  assert.equal(status.status,1);
  assert.equal(JSON.parse(status.stdout).project,checkProject(root));
  const result=runIn(root,"unity_performance.mjs");
  assert.equal(result.status,1);
  assert.ok(result.stderr.includes(checkProject(root)),result.stderr);
});
test("Unity retries interrupted entry once after checking exit and logs",async()=>{
  const calls=[];
  let interrupted=true;
  await verifyUnity(null,async name=>{
    calls.push(name);
    if(name==="unity_playtest"&&interrupted){
      interrupted=false;
      return {connected:true,error:"Play Mode entry timed out after script reload. Retry after compilation."};
    }
    return {connected:true,bridge:"4",models:2,meshes:6,playing:name==="unity_playtest"};
  });
  assert.deepEqual(calls,["unity_status","unity_validate","unity_playtest","unity_status","unity_errors",
    "unity_playtest","unity_status","unity_errors"]);
});
test("Unity MCP accepts only the five fixed operations",async()=>{
  const hello=await respond(rpc("initialize",{protocolVersion:"2025-03-26"}));
  assert.equal(hello.result.protocolVersion,"2025-03-26");
  assert.equal((await respond(rpc("tools/list"))).result.tools.length,5);
  for(const params of [{name:"execute"},{name:"unity_status",arguments:{path:"other"}}])
    assert.equal((await respond(rpc("tools/call",params))).error.code,-32602);
  assert.equal(await respond({jsonrpc:"2.0",method:"notifications/initialized"}),undefined);
});

test("Unity MCP handles offline projects and separates concurrent Editor replies",async t=>{
  const root=tempProject("unity-mcp");
  t.after(()=>removeProject(root));
  const call=name=>respond(rpc("tools/call",{name,arguments:{}}),root);
  const read=r=>JSON.parse(r.result.content[0].text);
  assert.equal(read(await call("unity_status")).connected,false);
  assert.equal((await call("unity_validate")).result.isError,true);
  const dir=join(checkProject(root),"VhkBridge");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"heartbeat"),String(Date.now()));
  const names=["unity_status","unity_errors","unity_validate","unity_playtest","unity_refresh"];
  const pending=names.map(call);
  for(const file of readdirSync(dir).filter(f=>f.endsWith(".request")).reverse()){
    const request=JSON.parse(readFileSync(join(dir,file)));
    assert.ok(names.includes(request.name));
    const errors=request.name==="unity_errors"?["late failure"]:[];
    writeFileSync(join(dir,file.replace(".request",".reply")),JSON.stringify({name:request.name,errors}));
  }
  const responses=await Promise.all(pending);
  assert.deepEqual(responses.map(r=>read(r).name),names);
  assert.deepEqual(responses.map(r=>r.result.isError),[false,true,false,false,false]);
  assert.deepEqual(readdirSync(dir),["heartbeat"]);
});
