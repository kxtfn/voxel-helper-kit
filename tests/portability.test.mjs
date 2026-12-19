import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync, writeFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
import {tempProject, removeProject, at, mannequinFile, PROBE_BBT} from "./support.mjs";

function project(t, name, files, patch) {
  const root=tempProject(name,files,patch);
  t.after(()=>removeProject(root));
  return root;
}

function run(cwd,config,script,...args) {
  const result=spawnSync(process.execPath,[at("tools/"+script+".mjs"),...args],{
    cwd,encoding:"utf8",env:{...process.env,VOXEL_CONFIG:config}
  });
  assert.equal(result.status,0,result.stderr);
  return result.stdout;
}

for (const clipFormat of ["luau","json"]) {
  test("Clip sources stay project-relative across working directories and copies ("+clipFormat+")",t=>{
    const src="Ресурсы #1/Мои клипы";
    const files={[src+"/biped.bbmodel"]:readFileSync(mannequinFile("biped"))};
    const patch={clipFormat,paths:{anims:src,clips:"Output folder/clips"}};
    const first=project(t,"Проект A",files,patch);
    const second=project(t,"Проект Б",files,patch);
    run(first,"","bb2anim");
    run(second,first+"/voxel.config.json","bb2anim","--check");
    run(first,second,"bb2anim");
    const folder="/Output folder/clips/Biped";
    const names=readdirSync(first+folder);
    assert.ok(names.length);
    for (const name of names) {
      const bytes=readFileSync(first+folder+"/"+name,"utf8");
      assert.ok(bytes.includes(src+"/biped.bbmodel"));
      assert.equal(readFileSync(second+folder+"/"+name,"utf8"),bytes);
    }
  });
}

test("A Windows UTF-8 BOM project builds the same release after relocation",t=>{
  const paths={catalog:"Исходники #1/catalog.json",export:"Выход с пробелами"};
  const files={
    [paths.catalog]:"\ufeff"+JSON.stringify({models:{probe:{kind:"prop",file:"data/probe.bbt"}}}),
    "Исходники #1/data/probe.bbt":readFileSync(PROBE_BBT)
  };
  const builds=[];
  const outside=project(t,"caller");
  for (const id of ["one","two"]) {
    const root=project(t,id,files,{paths,targets:{unity:{unitsPerStud:0.25}}});
    const cfg=root+"/voxel.config.json";
    writeFileSync(cfg,"\ufeff"+readFileSync(cfg,"utf8"));
    run(outside,cfg,"project_build");
    run(root,"","project_build","--check");
    const releases=resolve(root,paths.export,"releases");
    const tags=readdirSync(releases);
    assert.equal(tags.length,1);
    builds.push(readFileSync(resolve(releases,tags[0],"manifest.json"),"utf8"));
  }
  assert.equal(builds[0],builds[1]);
});
