import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {tempProject,removeProject,PROBE_BBT} from "./support.mjs";
import {main} from "../tools/catalog.mjs";
import {gallery} from "../tools/gallery.mjs";

test("A broken fallback image or truncated GLB cannot replace the last usable gallery",t=>{
  const root=tempProject("gallery-integrity",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{generation:{jobs:{sample:{kind:"assembly",seed:1,parts:[{name:"one",choices:["probe"]}]}}}});
  t.after(()=>removeProject(root));
  main(["sample"],root);
  const path=gallery(root),before=readFileSync(path);
  for(const ext of ["png","glb"]){
    const file=root+"/out/export/catalog/sample."+ext,data=readFileSync(file);
    writeFileSync(file,data.subarray(0,-1));
    assert.throws(()=>gallery(root),e=>e.message.includes("sample."+ext));
    assert.deepEqual(readFileSync(path),before);
    writeFileSync(file,data);
  }
});
