import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync, readFileSync, readdirSync, writeFileSync} from "node:fs";
import {resolve, sep} from "node:path";
import {at, tempProject, removeProject, PROBE_BBT, RULES_RAW} from "./support.mjs";
import {fromGLB} from "../tools/bb2glb.mjs";

const request=(id, method, params)=>({jsonrpc:"2.0", id, method, params});
const call=(id, name, args)=>request(id, "tools/call", {name, arguments:args});
const initialize=request("init", "initialize", {
  protocolVersion:"2025-11-25", capabilities:{}, clientInfo:{name:"kit-test", version:"1"}
});

function project(t) {
  const root=tempProject("mcp project", {
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop", file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT)
  }, {paths:{export:"custom output"}});
  t.after(()=>removeProject(root));
  return root;
}

// Exercise the real line protocol, including EOF and separation of stdout from diagnostics.
function exchange(root, messages) {
  const input=[initialize, request(undefined, "notifications/initialized"), ...messages]
    .map(m=>typeof m==="string" ? m : JSON.stringify(m)).join("\r\n")+"\r\n";
  const child=spawnSync(process.execPath, [at("tools/voxel_mcp.mjs"), "--project", root],
    {cwd:resolve(root,"art"), input, encoding:"utf8", timeout:30000, maxBuffer:4*1024*1024});
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.ok(child.stdout.endsWith("\n"));
  const replies=child.stdout.trimEnd().split(/\r?\n/).map(line=>JSON.parse(line));
  const byId=new Map();
  for (const reply of replies) {
    assert.equal(reply.jsonrpc, "2.0");
    assert.ok(!byId.has(reply.id), "Duplicate reply for "+reply.id);
    byId.set(reply.id,reply);
  }
  assert.equal(replies.length,1+messages.filter(m=>typeof m==="string" || m.id!==undefined).length);
  return id=>byId.get(id);
}

function read(reply) {
  assert.ok(!reply.error,reply.error?.message);
  const item=reply.result.content.find(c=>c.type==="text");
  assert.ok(!reply.result.isError,item?.text);
  return JSON.parse(item.text);
}

test("Voxel MCP negotiates stdio, exposes tool schemas and ignores notifications",t=>{
  const root=project(t);
  const get=exchange(root,[
    request(0,"ping"), request("list","tools/list"),
    call(undefined,"voxel_export",{id:"probe",format:"glb"})
  ]);
  const hello=get("init").result;
  assert.equal(hello.protocolVersion,initialize.params.protocolVersion);
  assert.ok(hello.capabilities.tools);
  assert.ok(hello.serverInfo.name && hello.serverInfo.version);
  assert.deepEqual(get(0).result,{});
  const {tools}=get("list").result;
  assert.equal(new Set(tools.map(t=>t.name)).size,tools.length);
  for (const name of ["voxel_list","voxel_inspect","voxel_preview","voxel_export"]) {
    const tool=tools.find(t=>t.name===name);
    assert.equal(tool.inputSchema.type,"object");
    assert.equal(tool.inputSchema.additionalProperties,false);
  }
  assert.ok(!existsSync(resolve(root,"custom output")));
});

test("Voxel MCP help provides a valid BBT template and project defaults without writes",t=>{
  const root=project(t);
  const before=readdirSync(root,{recursive:true}).sort();
  const guide=read(exchange(root,[call(1,"voxel_help")])(1));
  assert.equal(guide.project.defaultGrid,RULES_RAW.defaultGrid);
  assert.match(guide.template,/^model /);
  const result=read(exchange(root,[call(2,"voxel_validate_draft",{source:guide.template})])(2));
  assert.ok(result.blocks>0);
  assert.deepEqual(readdirSync(root,{recursive:true}).sort(),before);
});

test("Voxel MCP isolates malformed requests, invalid tool arguments and model errors",t=>{
  const root=project(t);
  const get=exchange(root,[
    "{", request(1,"unknown/method"), call(2,"unknown_tool",{}),
    call(3,"voxel_list",[]), call(4,"voxel_inspect",{}),
    call(5,"voxel_list",{limit:"1"}), call(6,"voxel_list",{limit:0}),
    call(7,"voxel_export",{id:"probe",format:"obj"}),
    call(8,"voxel_export",{id:"probe",format:"glb",path:"custom.glb"}),
    call(9,"voxel_inspect",{id:"missing"}), {id:10,method:"ping",jsonrpc:"1.0"},
    call(11,"voxel_export",{id:"../probe",format:"glb"}), call(12,"voxel_list")
  ]);
  assert.equal(get(null).error.code,-32700);
  assert.equal(get(1).error.code,-32601);
  for (const id of [2,3]) assert.equal(get(id).error.code,-32602);
  assert.equal(get(10).error.code,-32600);
  for (const id of [4,5,6,7,8,9,11]) {
    assert.equal(get(id).result.isError,true);
    assert.ok(get(id).result.content[0].text);
  }
  assert.deepEqual(read(get(12)).ids,["probe"]);
  assert.ok(!existsSync(resolve(root,"custom output")));
});

test("Voxel MCP uses the selected project for catalog, embedded PNG and engine exports",t=>{
  const root=project(t), id="probe";
  const formats=["glb","unity","roblox"];
  const get=exchange(root,[
    call(1,"voxel_list",{query:"prob",limit:1}), call(2,"voxel_inspect",{id}),
    call(3,"voxel_preview",{id,view:"front"}),
    ...formats.map(format=>call(format,"voxel_export",{id,format}))
  ]);
  assert.deepEqual(read(get(1)).ids,[id]);
  const info=read(get(2));
  assert.equal(info.id,id);
  assert.equal(info.kind,"prop");
  assert.ok(info.boxes>0);
  const image=get(3).result.content.find(c=>c.type==="image");
  assert.equal(image.mimeType,"image/png");
  const png=Buffer.from(image.data,"base64");
  assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16),512);
  assert.equal(png.readUInt32BE(20),512);
  function bytes(format) {
    const output=read(get(format));
    assert.ok(resolve(output.path).startsWith(resolve(root,"custom output")+sep));
    return readFileSync(output.path);
  }
  assert.ok(fromGLB(bytes("glb")).triangles.length>0);
  assert.equal(JSON.parse(bytes("unity")).id,id);
  assert.match(bytes("roblox").toString(),/<roblox/);
  assert.deepEqual(readFileSync(resolve(root,"art/probe.bbt")),readFileSync(PROBE_BBT));
});

test("Voxel MCP reuses identical exports and never replaces an edited output",t=>{
  const root=project(t);
  const exportProbe=id=>call(id,"voxel_export",{id:"probe",format:"glb"});
  const first=exchange(root,[exportProbe(1),exportProbe(2)]);
  const {path}=read(first(1));
  assert.equal(read(first(2)).path,path);
  assert.ok(resolve(path).startsWith(resolve(root,"custom output")+sep));
  writeFileSync(path,"user edit");
  const retry=exchange(root,[exportProbe(3),request(4,"ping")]);
  assert.equal(retry(3).result.isError,true);
  assert.equal(readFileSync(path,"utf8"),"user edit");
  assert.deepEqual(retry(4).result,{});
});
