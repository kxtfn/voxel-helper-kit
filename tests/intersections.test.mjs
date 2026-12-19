import test from "node:test";
import assert from "node:assert/strict";
import { near,RULES } from "./support.mjs";
import { translation,eulerZYX,mulCF } from "../tools/pose.mjs";
import { intersections } from "../tools/intersections.mjs";

const box=(group,x,y=0,z=0)=>({group,cf:translation(x,y,z),size:[1,1,1]});
const move=(...xs)=>({group:"Arm",times:xs.map((_,i)=>2*i/(xs.length-1)),deltas:xs.map(x=>[x,0,0])});
function scene(a,b,track){
  const joint=()=>({parent:"Root",pivot:[0,0,0]});
  return {id:"test",groups:{Arm:joint(),Body:joint()},restBoxes:[a,b],
    clips:[{name:"Motion",motion:[track],loop:false}]};
}

test("New contacts exclude resting intersections, grazing and same-joint pairs",()=>{
  const a=box("Body",0);
  for(const [b,path] of [
    [box("Arm",.75),move(0,-.75)],
    [box("Arm",3),move(0,-2,-2+1e-12)],
    [box("Arm",3,1),move(0,-3)],
    [box("Body",0),move(0,-2)]
  ])assert.deepEqual(intersections(scene(a,b,path)),[]);
  const contact=scene(a,box("Arm",1),move(0,-.25));
  const [hit]=intersections(contact);
  near(hit.depth,.25);assert.equal(hit.percent,100);
});

test("Only deepest pair per clip survives, ordered by depth with names and lookup indices",()=>{
  const a={...box("Body",0),pick:{part:1}},b={...box("Arm",2),pick:{part:0}};
  const input=scene(a,b,move(0,-1.25,-1.5,-1.25,0));
  input.clips.push({name:"Second",motion:[move(0,-2,0)],loop:true});
  const parts=[{name:"arm"},{name:"torso"}],copy=structuredClone(input);
  const result=intersections(input,[],RULES,parts);
  assert.deepEqual(result.map(h=>[h.clip,h.depth]),[["Second",1],["Motion",.5]]);
  assert.deepEqual(result[0],{clip:"Second",percent:50,seconds:1,depth:1,
    groupA:"Body",blockA:"torso",partA:1,groupB:"Arm",blockB:"arm",partB:0});
  assert.deepEqual(input,copy);
  assert.deepEqual(intersections(input,[],RULES,parts),result);
});

test("Check explicit key phases, a rotating child and a standalone translation loop",()=>{
  const input=scene(box("Body",0),box("Arm",2),move(0,-4));
  assert.deepEqual(intersections(input),[]);
  const hits=intersections(input,[{clip:"Motion",tracks:[{keys:[[50,0]]}]}]);
  assert.equal(hits[0].percent,50);
  const child=scene(box("Body",0,2),box("Hand",2),{
    group:"Arm",times:[0,1,2],direction:[0,0,1],degrees:[0,90,180]});
  child.groups.Hand={parent:"Arm",pivot:[0,0,0]};
  near(intersections(child)[0].depth,1);
  delete input.clips;
  assert.deepEqual(intersections(input),[]);
  input.motion=[move(0,-2,0)];
  assert.equal(intersections(input)[0].clip,"Orbit");
});

test("Convex narrow phase rejects intersecting bounds where the actual shapes miss",()=>{
  const diagonal=x=>({...box("Arm",0),cf:mulCF(translation(3,x,0),eulerZYX(0,0,45)),size:[4,.1,.1]});
  const body=box("Body",0);
  assert.deepEqual(intersections(scene(body,diagonal(1.2),move(0,-3))),[]);
  assert.ok(intersections(scene(body,diagonal(.9),move(0,-3))).length);
  const wedge={...body,shape:"wedge",size:[2,2,2]};
  const target={...box("Arm",2,.5,-.5),size:[.2,.2,.2]};
  assert.deepEqual(intersections(scene(wedge,target,move(0,-2))),[]);
  target.cf=translation(2,-.5,.5);
  assert.ok(intersections(scene(wedge,target,move(0,-2))).length);
  const drum={...body,shape:"cylinder",size:[2,2,2]};
  target.cf=translation(2,.9,.9);
  assert.deepEqual(intersections(scene(drum,target,move(0,-2))),[]);
});
