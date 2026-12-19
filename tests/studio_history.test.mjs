import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createContext,runInContext} from "node:vm";
import {PROBE_BBT,tempProject,removeProject} from "./support.mjs";
import {workbench} from "../tools/workbench.mjs";

function studio(t){
  const root=tempProject("studio-history",{
    "art/catalog.json":JSON.stringify({models:{probe:{kind:"prop",file:"probe.bbt"}}}),
    "art/probe.bbt":readFileSync(PROBE_BBT,"utf8")
  });
  t.after(()=>removeProject(root));
  const html=readFileSync(workbench(root),"utf8");
  const ids={},listeners={};
  class Element{
    constructor(name,value){this.value=value??"";this.children=[];this.dataset={};this.style={};this.tagName=name?.toUpperCase()}
    get valueAsNumber(){return Number(this.value)}
    get options(){return this.children}
    append(...args){this.children.push(...args)}
    replaceChildren(...args){this.children=args;this.value=args[0]?.value??""}
    add(item){if(!this.children.length)this.value=item.value;this.children.push(item)}
    setAttribute(){}
    querySelectorAll(tag){
      return this.children.flatMap(e=>e.tagName===tag.toUpperCase()?[e]:e.querySelectorAll?.(tag)??[]);
    }
  }
  const document={getElementById:id=>ids[id]??=new Element(),createElement:tag=>new Element(tag),
    addEventListener:(name,fn)=>listeners[name]=fn};
  const context=createContext({document,Image:Element,Option:Element,structuredClone,URL,Blob,atob,location:{protocol:"http:"}});
  const run=source=>runInContext(source,context);
  run(html.split("<script>")[1].split("</script>")[0]);
  run(`
    current.body={profiles:["base"],min:.5,max:2,zones:[{title:"Zone",key:"zone"}]};
    data.fittings.test={heroes:["probe"],slots:[{key:"one",options:[{title:"A",id:"a"},{title:"B",id:"b"}]}]};
    select(current);
    showParts([{key:"probe/Body/torso",name:"torso",id:"probe",group:"Body",kind:"box",xyz:[-4,4,-2,8,5,4],canBevel:true}]);
    gripEditor.load([{part:"tool",attach:"pin",yaw:0,at:[0,0,0],options:[{attach:"pin",group:"Body"}]}]);
    timelineEditor.load([],["Body"],"blob:test");
  `);
  const values=()=>JSON.parse(run("JSON.stringify(params())"));
  const edit=(field,value)=>{field.value=value;field.onchange()};
  return {ids,listeners,values,edit,run};
}

test("One Studio history crosses settings, materials, animation, grip and added geometry",t=>{
  const {ids,values,edit}=studio(t);
  const frames=[values()];
  edit(ids.angle,"front");frames.push(values());
  ids.finishFields.children[0].children[1].value="0.15";ids.apply.onclick();frames.push(values());
  ids.motionTitle.value="Test";ids.motionNew.onclick();frames.push(values());
  edit(ids.gripX,"1.25");frames.push(values());
  ids.newBlock.onclick();frames.push(values());
  ids.motionAngle.value=30;ids.motionSet.onclick();frames.push(values());
  assert.equal(values().edits[1].added,true);
  assert.equal(values().grips[0].at[0],1.25);
  assert.equal(values().animations[0].tracks[0].keys[0][1],30);
  for(let i=frames.length-2;i>=0;i--){
    assert.equal(ids.motionUndo.disabled,false);
    (i%2?ids.undo:ids.motionUndo).onclick();
    assert.deepEqual(values(),frames[i]);
  }
  assert.equal(ids.undo.disabled,true);
  for(const entry of frames.slice(1)){
    ids.redo.onclick();assert.deepEqual(values(),entry);
  }
  assert.equal(ids.motionRedo.disabled,true);
  ids.reset.onclick();assert.deepEqual(values(),frames[0]);
  ids.motionUndo.onclick();assert.deepEqual(values(),frames.at(-1));
  ids.motionRedo.onclick();assert.deepEqual(values(),frames[0]);
});

test("Dynamic controls, slot locks and body profiles survive undo and redo",t=>{
  const {ids,edit,values}=studio(t);
  edit(ids.baseBody,"base");
  edit(ids.bodyFields.children[1].children[0],"110");
  assert.deepEqual(values().body,{profile:"base",scales:{zone:[1.1,null,null]}});
  edit(ids.set,"test");
  const slot=()=>ids.gear.querySelectorAll("select")[0];
  edit(slot(),"b");slot().lock.checked=true;slot().lock.onchange();
  ids.clearBody.onclick();assert.deepEqual(values().body.scales,{});
  ids.undo.onclick();assert.equal(slot().lock.checked,true);
  assert.equal(values().body.scales.zone[0],1.1);
  ids.undo.onclick();assert.equal(slot().lock.checked,false);
  ids.undo.onclick();assert.equal(slot().value,"a");
  ids.redo.onclick();assert.equal(slot().value,"b");
  ids.redo.onclick();assert.equal(slot().lock.checked,true);
});

test("Keyboard shortcuts respect text editing, reject stale redo and isolate new documents",t=>{
  const {ids,listeners,edit,run}=studio(t);
  edit(ids.angle,"front");
  const key=(tagName,extra={})=>{
    let consumed=false;
    listeners.keydown({target:{tagName},ctrlKey:true,code:"KeyZ",preventDefault:()=>consumed=true,...extra});
    return consumed;
  };
  assert.equal(key("INPUT"),false);assert.equal(ids.angle.value,"front");
  assert.equal(key("BUTTON"),true);assert.equal(ids.angle.value,"34");
  key("BUTTON",{shiftKey:true});assert.equal(ids.angle.value,"front");
  ids.undo.onclick();edit(ids.angle,"side");
  assert.equal(ids.redo.disabled,true);
  run("select(current,{view:'rear'})");
  assert.equal(ids.undo.disabled,true);assert.equal(ids.motionRedo.disabled,true);
  assert.equal(ids.angle.value,"rear");
});
