import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {at, nearList, PROBE_BBT, removeProject, tempProject} from "./support.mjs";
import {desktop} from "../tools/desktop.mjs";
import {auditAnimations} from "../tools/animation_audit.mjs";
import {jitter} from "../tools/colors.mjs";

function project(t){
  const pose={seconds:2,joints:{Head:{axis:"z",angles:[0,20]}}};
  const catalog={
    models:{probe:{kind:"prop",file:"probe.bbt"}},
    layouts:{rig:[{asset:"probe",name:"host",pose}]},
    animationSets:{set:{layout:"rig",clips:[{name:"Cycle"},{name:"Once",loop:false}]}}
  };
  const root=tempProject("desktop-motion",{
    "art/catalog.json":JSON.stringify(catalog),"art/probe.bbt":readFileSync(PROBE_BBT)
  });
  t.after(()=>removeProject(root));
  return root;
}

test("Desktop uses the edited pose for picking, playback, save and all engine exports",t=>{
  const root=project(t),key="probe/Head/head";
  const run=(cmd,...args)=>desktop([cmd,"set",...args],root);
  const parts=run("parts");
  assert.ok(parts.includes("@clip\tCycle\t1\n"));
  assert.ok(parts.includes("@clip\tOnce\t0\n"));
  const rows=parts.trim().split("\n").map(line=>line.split("\t"));
  const channel=rows.find(r=>r[0]==="@track"&&r[1]==="Once");
  assert.deepEqual(channel.slice(2,5),["0","host.Head","degrees"]);
  const source=rows.find(r=>r[0]===key);
  const edit="@edit\tOnce\t0\t0,1.5,3\t0,45,90";
  const finish=["@finish",key,"0.8","0.3","0.6","-","-","-"].join("\t");
  const draft=[[...source.slice(0,7),"#EF5630"].join("\t"),finish,edit,""].join("\n");
  const change=(cmd,...args)=>desktop([cmd,"set",...args,"--draft"],root,draft);
  const preview=(time,...args)=>change("preview","front","--time","Once",String(time),...args);
  const first=preview(0),last=preview(3);
  assert.ok(!first.equals(last));
  const frames=change("frames","front","Once","3");
  assert.equal(frames.length,first.length*3);
  assert.ok(frames.subarray(0,first.length).equals(first));
  assert.ok(frames.subarray(first.length,2*first.length).equals(preview(1.5)));
  assert.ok(frames.subarray(2*first.length).equals(last));
  const cycle=change("frames","front","Cycle","2");
  assert.ok(cycle.subarray(first.length).equals(change("preview","front","--time","Cycle","1")));
  for(const size of ["1","2.5","33"])
    assert.throws(()=>change("frames","front","Cycle",size),/frames/);
  assert.throws(()=>change("frames","front","Unknown","2"),/Unknown/);
  for(const time of ["-1","NaN","3.1"])assert.throws(()=>preview(time),/Once/);

  // Find a visible point on the moving, translucent outline that was empty before.
  const outline=preview(3,"--selected",key);
  let pixel=-1;
  for(let i=0;i<outline.length;i+=4){
    if(outline.readUInt32LE(i)===0xff3fffd7&&first.readUInt32LE(i)===0xff161c26){pixel=i/4;break}
  }
  assert.notEqual(pixel,-1);
  const pick=time=>change("pick","front",String(pixel%512),String(Math.floor(pixel/512)),"--time","Once",time).trim();
  assert.equal(pick("3"),key);
  assert.equal(pick("0"),"");
  assert.equal(run("parts"),parts);

  const save=spawnSync(process.execPath,[at("tools/desktop.mjs"),"save","set","--draft"],
    {cwd:root,input:draft.replaceAll("\n","\r\n"),encoding:"utf8"});
  assert.equal(save.status,0,save.stderr);
  const file=save.stdout.trim(),saved=readFileSync(file,"utf8");
  const reopened=run("parts").split("\n");
  assert.ok(reopened.includes(finish)&&reopened.includes(edit));
  assert.ok(reopened.includes(channel.join("\t")),"editing must preserve the initial keys for reset");
  assert.ok(run("preview","front","--time","Once","3").equals(last));
  for(const bad of [draft.replace("0.6","1.1"),draft.replace("0,1.5,3","0,0,3")]){
    assert.throws(()=>desktop(["save","set","--draft"],root,bad));
    assert.equal(readFileSync(file,"utf8"),saved);
  }

  const glb=readFileSync(run("glb").trim());
  const unity=JSON.parse(readFileSync(run("unity").trim(),"utf8"));
  const json=auditAnimations(glb,unity,"set.glb",root);
  assert.ok(json.materials.some(m=>m.alphaMode==="BLEND"&&m.pbrMetallicRoughness.baseColorFactor[3]===0.6));
  assert.ok(unity.nodes.find(n=>n.name==="host.Head").parts.some(p=>p.opacity===0.6));
  const [loop,shot]=unity.clips;
  assert.equal(loop.tracks[0].rotationTimes.at(-1),2);
  assert.deepEqual(shot.tracks[0].rotationTimes,[0,1.5,3]);
  nearList(shot.tracks[0].rotations.slice(-4),[0,0,Math.SQRT1_2,Math.SQRT1_2]);
  const code=readFileSync(run("roblox").trim().replace(/\.rbxmx$/,".luau"),"utf8");
  const data=JSON.parse(code.match(/local payload = \[(=+)\[(.*)\]\1\]/)[2]);
  const head=data.blocks.find(b=>b.source===key);
  assert.deepEqual(head.rgb,[239,86,48].map(n=>Math.round(n*jitter("Head",1))));
  assert.equal(head.opacity,0.6);
  assert.equal(head.material,"Metal");
  assert.deepEqual(data.clips[1].tracks[0].rotation.values,[0,45,90]);
  assert.deepEqual(data.clips[1].tracks[0].rotation.times,[0,1.5,3]);
  run("reset");
  assert.equal(run("parts"),parts);
  assert.deepEqual(readFileSync(root+"/art/probe.bbt"),readFileSync(PROBE_BBT));
});
