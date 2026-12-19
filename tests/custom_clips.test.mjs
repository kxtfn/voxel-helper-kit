import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROBE_BBT, tempProject, removeProject, nearList } from "./support.mjs";
import { buildVariant } from "../tools/workbench.mjs";
import { auditAnimations } from "../tools/animation_audit.mjs";

function project(t){
  const pose={seconds:2,joints:{Head:{axis:"y",angles:[0,60]}}};
  const catalog={
    models:{probe:{kind:"prop",file:"probe.bbt"}},
    layouts:{posed:[{name:"host",asset:"probe",pose}]},
    animationSets:{actor:{layout:"posed",clips:[{name:"Original"}]}}
  };
  const still={kind:"assembly",seed:1,parts:[{name:"host",choices:["probe"]}],
    lod:{fill:.9,minVolume:1,screen:.2}};
  const root=tempProject("custom-clips",{
    "art/catalog.json":JSON.stringify(catalog),"art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  },{generation:{jobs:{still}},targets:{unity:{unitsPerStud:2}}});
  t.after(()=>removeProject(root));
  return params=>buildVariant({mode:"sharp",view:"front",...params},root);
}

function exported(result,suffix=""){
  const key=result.id+suffix;
  const unity=JSON.parse(Buffer.from(result.files[key+".vhkscene"],"base64"));
  const glb=Buffer.from(result.files[key+".glb"],"base64");
  const json=auditAnimations(glb,unity,key,{unityUnitsPerStud:2});
  assert.deepEqual(json.animations.map(a=>a.name),result.clips);
  return unity.clips;
}

const body={group:"host.Body",axis:"z",keys:[[0,0],[50,45],[100,90]],interpolation:"linear"};
const track=(clip,name)=>clip.tracks.find(t=>t.name===name);

test("Studio animates a static assembly, exports markers on both LODs and leaves the original static",t=>{
  const build=project(t);
  const options={id:"still",customClips:[{clip:"Lean",seconds:3,loop:false}],
    animations:[{clip:"Lean",tracks:[body]}],
    events:[{clip:"Lean",name:"End",percent:100}]};
  const before=build({id:"still"}),result=build(options);
  assert.deepEqual(before.clips,[]);
  assert.deepEqual(result.clips,["Lean"]);
  for(const suffix of ["",".lod1"]){
    const [clip]=exported(result,suffix);
    assert.equal(clip.loop,false);
    assert.deepEqual(clip.events,[{name:"End",percent:100,time:3}]);
    const rotation=track(clip,body.group);
    assert.equal(rotation.rotationTimes.at(-1),3);
    nearList(rotation.rotations.slice(-4),[0,0,Math.SQRT1_2,Math.SQRT1_2]);
  }
  assert.deepEqual(build(options).files,result.files);
  assert.deepEqual(build({id:"still"}).files,before.files);
});

test("Studio retimes a catalog clip copy, isolates its events and resets added channels on the original",t=>{
  const build=project(t);
  const options={id:"actor",customClips:[{clip:"Copy",source:"Original",seconds:4,loop:false}],
    animations:[{clip:"Copy",tracks:[body]}],events:[{clip:"Copy",name:"Half",percent:50}]};
  const result=build(options);
  assert.deepEqual(result.clips,["Original","Copy"]);
  const [original,copy]=exported(result);
  assert.equal(original.loop,true);
  assert.equal(copy.loop,false);
  assert.equal(original.events,undefined);
  assert.equal(copy.events[0].time,2);
  const first=track(original,"host.Head"),second=track(copy,"host.Head");
  assert.equal(first.rotationTimes.at(-1),2);
  assert.equal(second.rotationTimes.at(-1),4);
  assert.deepEqual(first.rotations,second.rotations);
  assert.ok(first.rotations.some((n,i)=>i%4===1&&Math.abs(n)>.1));
  const reset=track(original,body.group);
  assert.deepEqual(reset.rotationTimes,[0,2]);
  nearList(reset.rotations,[0,0,0,1,0,0,0,1]);
  assert.equal(track(copy,body.group).rotationTimes.at(-1),4);
  assert.deepEqual(build(options).files,result.files);
});
