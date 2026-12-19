import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {mountTimeline} from "../tools/timeline.mjs";
import {angleAt} from "../tools/keyframes.mjs";
import {transferPose} from "../tools/pose_transfer.mjs";

function setup(loop=false,empty=false){
  class Element {
    value="";
    children=[];
    get valueAsNumber(){return Number(this.value)}
    replaceChildren(...children){this.children=children}
    append(...children){this.children.push(...children)}
    setAttribute(){}
  }
  const ids={},document={getElementById:id=>ids[id]??=new Element(),createElement:()=>new Element()};
  const el=id=>document.getElementById("motion"+id);
  let next,active;
  const mount=runInNewContext("("+mountTimeline.toString()+")",{
    document,structuredClone,Option:Element,performance:{now:()=>0},
    requestAnimationFrame:fn=>{next=fn;return 1},cancelAnimationFrame:()=>{next=null}
  });
  const editor=mount(angleAt,value=>active=value,transferPose);
  const data=empty?[]:[{clip:"Move",seconds:1,loop,tracks:[{group:"Joint",axis:"x",keys:[[0,0],[50,60]],interpolation:"linear"}]}];
  editor.reset({});
  el("View").contentWindow={};
  el("Speed").value=1;
  const load=()=>editor.load([...data,...editor.value().customClips],["Joint"],"blob:test",editor.value().animations,editor.value().customClips);
  load();
  ids.timelinePanel.open=true;ids.timelinePanel.ontoggle();el("View").onload();
  assert.equal(active,true);
  assert.equal(el("View").src,"blob:test#timeline");
  return {editor,el,load,tick:t=>next(t),panel:ids.timelinePanel};
}

test("A static assembly gains its first clip, supports deletion, undo and preset reload",()=>{
  const {editor,el,load}=setup(false,true);
  assert.equal(el("Controls").hidden,true);
  el("Title").value="Test";el("New").onclick();
  assert.equal(el("View").contentWindow.editorPose.previewSource,null);
  el("Seconds").value=2;el("Seconds").onchange();
  el("Name").value="Step";el("Add").onclick();
  el("Angle").value=30;el("Set").onclick();
  load();
  assert.equal(el("View").contentWindow.editorPose.previewSource,"Test");
  el("Title").value="Renamed";el("Rename").onclick();
  const preset=structuredClone(editor.value());
  for(const entries of Object.values(preset))assert.equal(entries[0].clip,"Renamed");
  el("Delete").onclick();
  for(const entries of Object.values(editor.value()))assert.equal(entries.length,0);
  assert.equal(el("Controls").hidden,true);
  el("Undo").onclick();
  assert.equal(el("Seconds").value,2);
  assert.equal(el("Angle").value,30);
  assert.equal(editor.value().events[0].name,"Step");
  editor.reset(preset);load();
  assert.equal(el("Clip").value,"Renamed");
  assert.equal(el("Angle").value,30);
});

test("Copies inherit edits and events independently and poses transfer as one undo step",()=>{
  const {editor,el}=setup();
  el("Keys").children[1].onclick();
  el("Angle").value=45;el("Set").onclick();
  el("Name").value="Step";el("Add").onclick();
  el("Title").value="Move";el("Duplicate").onclick();
  assert.equal(editor.value().customClips.length,0);
  el("Title").value="Other";el("Duplicate").onclick();
  assert.equal(el("View").contentWindow.editorPose.previewSource,"Move");
  assert.equal(editor.value().events.length,2);
  el("Keys").children[1].onclick();
  assert.equal(el("Angle").value,45);
  el("Angle").value=55;el("Set").onclick();
  assert.equal(editor.value().animations[0].tracks[0].keys[1][1],45);
  el("Capture").onclick();
  el("Title").value="Empty";el("New").onclick();
  el("Paste").onclick();
  assert.equal(el("Angle").value,55);
  el("Undo").onclick();assert.equal(el("Angle").value,0);
  el("Redo").onclick();assert.equal(el("Angle").value,55);
});

test("Timeline previews draft poses, rebuilds, reverts, deletes and restores keys",()=>{
  const {editor,el,load}=setup();
  el("Position").value=25;el("Position").oninput();
  assert.equal(el("Angle").value,30);
  el("Dial").value=75;el("Dial").oninput();
  const pose=()=>el("View").contentWindow.editorPose.angles.get("Joint");
  assert.deepEqual([...pose()],[-1,0,0,75]);
  assert.equal(editor.value().animations.length,0);
  el("Set").onclick();load();
  assert.equal(editor.value().animations[0].tracks[0].keys[1][1],75);
  el("Drop").onclick();assert.equal(pose()[3],30);
  el("Undo").onclick();assert.equal(pose()[3],75);
  el("Redo").onclick();assert.equal(pose()[3],30);
  el("Revert").onclick();assert.equal(pose()[3],30);
  el("Reset").onclick();assert.equal(editor.value().animations.length,0);
});

test("Playback follows duration, fires markers at zero and in motion, and stops on close",()=>{
  const {editor,el,tick,panel}=setup(true);
  el("Seconds").value=2;el("Seconds").onchange();
  for(const [percent,name] of [[5,"Hit"],[5,"Hit"],[100,"End"],[0,"Start"]]){
    el("Position").value=percent;el("Position").oninput();
    el("Name").value=name;el("Add").onclick();
  }
  assert.equal(editor.value().events.length,2);
  el("Play").onclick();assert.equal(el("Notice").textContent,"Start");
  tick(100);assert.equal(el("Notice").textContent,"Hit");
  assert.equal(el("Angle").value,6);
  assert.equal(el("Set").disabled,true);
  panel.open=false;panel.ontoggle();
  assert.equal(el("Set").disabled,false);
  assert.equal(el("View").src,"about:blank");
  el("Events").children[2].onclick();
  assert.equal(editor.value().events.length,1);
  editor.reset({});assert.equal(editor.value().events.length,0);
});

test("Key transfers preserve occupied frames and event transfers can be undone",()=>{
  const {editor,el}=setup();
  const transfer=(action,p)=>{el("Target").value=p;el(action).onclick()};
  transfer("Copy",50);
  assert.equal(editor.value().animations.length,0);
  transfer("Copy",20);
  const keys=()=>editor.value().animations[0].tracks[0].keys;
  assert.equal(keys().length,3);
  transfer("Move",50);assert.equal(keys()[1][0],20);
  transfer("Move",75);assert.equal(keys()[2][0],75);
  assert.equal(keys()[2][1],0);
  el("Name").value="Marker";el("Add").onclick();
  el("Keys").children[1].onclick();
  el("Events").children[1].onclick();
  assert.equal(editor.value().events[0].percent,50);
  el("Undo").onclick();assert.equal(editor.value().events[0].percent,75);
  el("Redo").onclick();assert.equal(editor.value().events[0].percent,50);
});
