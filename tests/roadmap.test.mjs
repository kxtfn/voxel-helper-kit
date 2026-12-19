import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { tempProject,removeProject } from "./support.mjs";
import { roadmap } from "../tools/roadmap.mjs";

test("Self-contained roadmap switches builds, filters tasks and preserves project settings",async t=>{
  const files={"out/export/catalog/step.png":"png","out/export/catalog/step.map.json":JSON.stringify({
    plan:{landings:[{},{}],stairs:[{}]},route:[[0,1,2]]})};
  for(const key of ["sharp","soft","micro","custom"]){
    const path="out/export/edges/"+key+"/catalog/hero";
    files[path+".png"]=key;
    files[path+".vhkscene"]='{"triangles":12}';
  }
  const root=tempProject("roadmap",files,{generation:{roadmap:{hero:"hero",level:"step"}},
    edges:{mode:"sharp",micro:.1,custom:.3,assets:{sample:.2}}});
  t.after(()=>removeProject(root));
  const html=readFileSync(roadmap(root),"utf8");
  roadmap(root,true);
  const el=()=>({children:[],value:"",append(item){this.children.push(item)},setAttribute(){},
    get valueAsNumber(){return Number(this.value)}});
  const ids={},document={createElement:el,getElementById:id=>ids[id]??=el()};
  const api=runInNewContext(html.split("<script>")[1].split("</script>")[0]+"\n;({rows,refresh,data})",{document});
  assert.equal(new Set(api.data.stages.flatMap(g=>g[1].map(r=>r[0]))).size,20);
  assert.match(ids.knight.src,/^data:image\/png;base64,/);
  ids.modes.children[3].onclick();
  assert.match(ids.cmd.textContent,/hero --edges custom$/);
  ids.query.value="no-such-item";ids.query.oninput();
  assert.equal(ids.expand.disabled,true);
  // Exercise mixed states even when the real release plan has one status.
  const [first,second]=api.rows;
  first.state="Запланировано";
  second.state="Проверить";
  ids.query.value="";ids.state.value="Проверить";
  ids.state.onchange();
  assert.equal(first.row.hidden,true);
  assert.equal(second.row.hidden,false);
  assert.ok(api.rows.every(r=>r.row.hidden===(r.state!==ids.state.value)));
  ids.expand.onclick();
  assert.ok(api.rows.some(r=>r.row.open));
  ids.open.files=[{text:async()=>'{"paths":{},"edges":{"assets":{"item":0}}}'}];
  await ids.open.onchange();
  assert.equal(JSON.stringify(api.refresh().assets),'{"item":0}');
  assert.equal(ids.save.disabled,false);
  ids.custom.value=1;ids.custom.oninput();
  assert.equal(ids.save.disabled,true);
});
