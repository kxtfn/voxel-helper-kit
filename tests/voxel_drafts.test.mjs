import test from "node:test";
import assert from "node:assert/strict";
import {existsSync, readFileSync, symlinkSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {bbt, tempProject, removeProject} from "./support.mjs";
import {sha256} from "../tools/files.mjs";
import {fromGLB} from "../tools/bb2glb.mjs";
import {callTool} from "../tools/voxel_tools.mjs";

const id = "sample";
const source = bbt("model sample", "palette primary #12AB34", "group Body 0 0 0",
  "box Body base 0 0 0 2 3 4 primary");
const edited = source.replace("#12AB34", "#AA5522");

function project(t, files = {}, output = "my exports") {
  const root = tempProject("mcp-drafts", files, {paths:{export:output}});
  t.after(() => removeProject(root));
  const run = async (name, args = {}) => {
    const result = await callTool(name, args, root);
    return JSON.parse(result.content.find(item => item.type === "text").text);
  };
  return {root, run};
}

test("MCP validates without writing and protects a draft from stale or missing revisions", async t => {
  const {root, run} = project(t);
  const config = readFileSync(resolve(root, "voxel.config.json"));
  const checked = await run("voxel_validate_draft", {source});
  assert.equal(checked.blocks, 1);
  assert.deepEqual((await run("voxel_list_drafts")).ids, []);
  assert.equal(existsSync(resolve(root, "my exports")), false);
  const first = await run("voxel_save_draft", {id, source});
  assert.equal(first.revision, sha256(source));
  assert.equal(resolve(first.path), resolve(root, "my exports/mcp/drafts/sample.bbt"));
  assert.deepEqual((await run("voxel_list_drafts")).ids, [id]);
  assert.equal((await run("voxel_read_draft", {id})).source, source);
  await assert.rejects(run("voxel_save_draft", {id, source:edited}), /revision/i);
  const update = await run("voxel_save_draft", {id, source:edited, revision:first.revision});
  assert.equal(update.revision, sha256(edited));
  await assert.rejects(run("voxel_save_draft", {id, source, revision:first.revision}), /revision/i);
  await assert.rejects(run("voxel_save_draft", {
    id, source:source.replace("box Body", "box Unknown"), revision:update.revision
  }), /:4:.*Unknown/);
  assert.equal(readFileSync(first.path, "utf8"), edited);
  assert.deepEqual(readFileSync(resolve(root, "voxel.config.json")), config);
});

test("MCP renders and exports the selected draft independently of a same-ID catalog entry", async t => {
  const {root, run} = project(t, {
    "art/catalog.json":JSON.stringify({models:{sample:{kind:"prop", file:"sample.bbt"}}}),
    "art/sample.bbt":edited
  });
  const target = {id, draft:true};
  const preview = async args => {
    const {content} = await callTool("voxel_preview", args, root);
    const image = content.find(item => item.type === "image");
    assert.equal(image.mimeType, "image/png");
    const png = Buffer.from(image.data, "base64");
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    return png;
  };
  await assert.rejects(run("voxel_inspect", target));
  await run("voxel_save_draft", {id, source});
  assert.equal((await run("voxel_inspect", target)).boxes, 1);
  const frame = await preview(target);
  assert.deepEqual(await preview(target), frame);
  assert.ok(!(await preview({id})).equals(frame));
  const output = format => run("voxel_export", {...target, format});
  const bytes = async format => readFileSync((await output(format)).path);
  const glb = await bytes("glb");
  assert.ok(fromGLB(glb).triangles.length > 0);
  assert.deepEqual(await bytes("glb"), glb);
  assert.equal(JSON.parse(await bytes("unity")).id, id);
  assert.match((await bytes("roblox")).toString(), /<roblox/);
  const {path} = await output("glb");
  writeFileSync(path, "user edits");
  await assert.rejects(output("glb"), /existing file/i);
  assert.equal(readFileSync(path, "utf8"), "user edits");
  assert.equal(readFileSync(resolve(root, "art/sample.bbt"), "utf8"), edited);
});

test("MCP rejects unsafe draft IDs and oversized input before writing", async t => {
  const {root, run} = project(t);
  for (const bad of ["../sample", "..\\sample", "a/b", "C:sample", "NUL", "a".repeat(65)]) {
    await assert.rejects(run("voxel_save_draft", {id:bad, source}), /invalid draft id/i);
    await assert.rejects(run("voxel_read_draft", {id:bad}), /invalid draft id/i);
  }
  await assert.rejects(run("voxel_save_draft", {id:"wrong", source}), /mismatch/i);
  await assert.rejects(run("voxel_save_draft", {id, source:source + " ".repeat(256 * 1024)}), /KiB/);
  const large = source.replace("box Body", "ellipsoid Body").replace("2 3 4", "512 512 512");
  await assert.rejects(run("voxel_validate_draft", {source:large}), /expansion/i);
  assert.equal(existsSync(resolve(root, "my exports")), false);
});

test("MCP cannot write drafts outside the project through configuration or directory links", async t => {
  const outside = project(t);
  const direct = project(t, {}, outside.root);
  await assert.rejects(direct.run("voxel_save_draft", {id, source}));
  const linked = project(t);
  symlinkSync(resolve(outside.root), resolve(linked.root, "my exports"), "junction");
  await assert.rejects(linked.run("voxel_save_draft", {id, source}));
  assert.equal(existsSync(resolve(outside.root, "mcp")), false);
});
