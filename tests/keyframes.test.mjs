import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {near,nearList,tempProject,removeProject} from "./support.mjs";
import {loadCatalog} from "../tools/catalog.mjs";
import {angleAt} from "../tools/keyframes.mjs";
import {movingBoxes} from "../tools/orbit.mjs";
import {unityScene} from "../tools/bb2unity.mjs";
import {fromGLB,toGLB} from "../tools/bb2glb.mjs";

function fixture(t){
  const pose={seconds:2,joints:{ArmR:{axis:"x",angles:[0,40,-30,10]}}};
  const catalog={
    models:{panel:{file:"panel.bbt",kind:"prop"}},
    layouts:{test:[{name:"host",asset:"panel",yaw:90,pose}]},
    animationSets:{set:{layout:"test",clips:[
      {name:"Cycle"},{name:"Once",loop:false,ground:{root:"host.Body",feet:["host.ArmR"]}}
    ]}}
  };
  const root=tempProject("keyframes",{
    "art/catalog.json":JSON.stringify(catalog),
    "art/panel.bbt":"model panel\npalette primary #778899\ngroup Body 0 0 0\ngroup ArmR 0 2 0 Body\nbox ArmR part 0 0 0 1 2 1 primary\n"
  });
  t.after(()=>removeProject(root));
  return (edits,clips)=>loadCatalog(root,undefined,undefined,edits,clips);
}
const track={group:"host.ArmR",axis:"z",keys:[[0,-10],[21,20],[100,90]],interpolation:"linear"};
const change={clip:"Once",seconds:3,tracks:[track]};

test("Browser and exporter interpolate key percentages and preserve loop seams",()=>{
  const browser=runInNewContext("("+angleAt.toString()+")");
  for(const sample of [angleAt,browser]){
    near(sample(track.keys,7,"linear",false),0);
    near(sample(track.keys,21,"smooth",false),20);
    near(sample(track.keys,100,"linear",true),-10);
    near(sample(track.keys,100,"linear",false),90);
    near(sample([[0,15]],40,"smooth",true),15);
    near(sample([[0,0],[40,100]],10,"smooth",false),15.625);
    near(sample([[0,0],[40,100]],95,"smooth",false),100);
  }
});

test("Catalog exposes source keys in assembly axes and never accumulates edits",t=>{
  const load=fixture(t);
  const source=load([]),input=source.build("set");
  assert.deepEqual(input,load().build("set"));
  const editor=load([change]),result=editor.build("set");
  assert.deepEqual(editor.animationData(),source.animationData());
  const [loop,shot]=editor.animationData();
  assert.deepEqual(loop.tracks,[{group:"host.ArmR",axis:"z",interpolation:"smooth",
    keys:[[0,0],[25,-40],[50,30],[75,-10]]}]);
  assert.equal(shot.loop,false);
  assert.deepEqual(shot.tracks[0].keys.at(-1),[100,0]);
  assert.deepEqual(result,editor.build("set"));
  assert.deepEqual(load().build("panel").id,"panel");
  assert.throws(()=>editor.build("panel"),/unknown animation clip Once/);
  const standalone=load([{...change,clip:"test"}]).build("test");
  assert.equal(standalone.motion[0].degrees.at(-1),-10);
  assert.equal(standalone.motion[0].times.at(-1),3);
});

test("One-shot rotation reaches the final pose, refits ground and matches both exports",t=>{
  const load=fixture(t),scene=load([change]).build("set");
  const shot=scene.clips[1];
  for(const entry of shot.motion)assert.equal(entry.times.at(-1),3);
  assert.equal(scene.clips[0].motion[0].times.at(-1),2);
  const at=t=>movingBoxes({...scene,motion:shot.motion},t)[0];
  const last=at(3);
  nearList(last.cf,at(4).cf);
  assert.notDeepEqual(at(0).cf,last.cf);
  const low=({cf,size})=>cf[1]-size.reduce((n,v,k)=>n+Math.abs(cf[6+k])*v/2,0);
  near(low(last),low(scene.restBoxes[0]));
  const unity=unityScene(scene).clips[1].tracks.find(r=>r.name===track.group);
  nearList(unity.rotations.slice(-4),[0,0,Math.SQRT1_2,Math.SQRT1_2]);
  const glb=toGLB(scene),{json}=fromGLB(glb);
  const clip=json.animations[1],channel=clip.channels.find(c=>c.target.path==="rotation");
  const sampler=clip.samplers[channel.sampler];
  assert.equal(json.accessors[sampler.input].max[0],3);
  const view=json.bufferViews[json.accessors[sampler.output].bufferView];
  const lastKey=28+glb.readUInt32LE(12)+view.byteOffset+view.byteLength-16;
  nearList([0,4,8,12].map(offset=>glb.readFloatLE(lastKey+offset)),[0,0,-Math.SQRT1_2,Math.SQRT1_2]);
  assert.deepEqual(glb,toGLB(load([change]).build("set")));
});

test("A new joint gets a reset channel in the other clips",t=>{
  const edit={...change,tracks:[{...track,group:"host.Body",axis:"y"}]};
  const scene=fixture(t)([edit]).build("set");
  assert.deepEqual(scene.clips[0].motion.find(m=>m.group==="host.Body"&&m.degrees).degrees,[0,0]);
  assert.equal(scene.clips[1].motion.filter(m=>m.group==="host.Body").length,2);
});

test("Reject invalid animation edits with catalog, clip or joint context",t=>{
  const load=fixture(t);
  for(const patch of [{group:"host.Missing"},{keys:[]},{axis:"a"},{keys:[[1,10]]},{keys:[[0,999]]},
    {keys:[[0,0],[2,1],[2,4]]},{keys:[[0,0],[1.5,2]]},{interpolation:"bad"}])
    assert.throws(()=>load([{...change,tracks:[{...track,...patch}]}]).build("set"),/catalog.json.*Once.*host/);
  for(const edits of [[change,change],[{...change,clip:"Gone"}],[{...change,seconds:0}],[{...change,tracks:[track,track]}]])
    assert.throws(()=>load(edits).build("set"),/catalog.json.*(Once|Gone)/);
});

test("A neutral custom clip is valid even without authored keys or catalog motion",t=>{
  const load=fixture(t),custom=[{clip:"Still",seconds:3,loop:true}];
  const catalog=load([],custom),rest=catalog.build("panel");
  assert.deepEqual(catalog.animationData(),[{...custom[0],tracks:[]}]);
  assert.deepEqual(rest.motion[0].times,[0,3]);
  assert.equal(fromGLB(toGLB(rest)).json.animations[0].channels.length,1);
  nearList(unityScene(rest).clips[0].tracks[0].rotations,[0,0,0,1,0,0,0,1]);
});

test("Copy inherits original motion and ground specification before source overrides",t=>{
  const load=fixture(t),custom={clip:"Copy",seconds:4,loop:true,source:"Once"};
  const baseline=load().build("set").clips[1];
  const catalog=load([change],[custom]),scene=catalog.build("set");
  const copy=scene.clips.at(-1);
  assert.deepEqual(copy.motion[0].degrees,baseline.motion[0].degrees);
  assert.notDeepEqual(copy.motion[0].degrees,scene.clips[1].motion[0].degrees);
  assert.ok(copy.motion.some(t=>t.deltas&&t.deltas.some(d=>d[1]!==0)));
  assert.ok(copy.motion.every(t=>t.times.at(-1)===4));
  assert.equal(catalog.animationData().at(-1).seconds,4);
  const layout=load([],[{...custom,source:"test"}]).build("test");
  assert.deepEqual(layout.clips.map(c=>c.name),["test","Copy"]);
  assert.equal(layout.clips[0].motion[0].times.at(-1),2);
  assert.equal(layout.clips[1].motion[0].times.at(-1),4);
});

test("Invalid custom names, durations and sources are rejected",t=>{
  const load=fixture(t),clip={clip:"Copy",seconds:2,loop:true};
  for(const patch of [{clip:"Cycle"},{clip:""},{clip:"../"},{loop:0},{seconds:0},{seconds:1e90},{source:"Missing"}])
    assert.throws(()=>load([],[{...clip,...patch}]).build("set"),/catalog.json.*set/);
  assert.throws(()=>load([],[clip,clip]).build("set"),/duplicate custom clip Copy/);
  assert.throws(()=>load([],[clip,{...clip,clip:"Next",source:"Copy"}]).build("set"),/unknown source clip Copy/);
});
