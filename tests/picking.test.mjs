import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { buildVariant,workbench } from "../tools/workbench.mjs";
import { pickCanvas } from "../tools/picking.mjs";
import { tempProject,removeProject } from "./support.mjs";

function setup(t,detail=""){
  const root=tempProject("picking",{
    "art/catalog.json":JSON.stringify({models:{orb:{kind:"prop",file:"orb.bbt"}},layouts:{
      pair:[{name:"left",asset:"orb",yaw:90,fit:[2,1,1]},{name:"right",asset:"orb",at:[20,0,0]}]}}),
    "art/orb.bbt":"model orb\npalette primary #778899\ngroup Body 0 0 0\nbox Body crate -3 -3 -3 6 6 6 primary\n"+detail
  });
  t.after(()=>removeProject(root));
  return root;
}
const params={id:"orb",mode:"sharp",view:"34"};

function fakeCanvas(){
  const arcs=[];
  const ctx={
    createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),putImageData(){arcs.length=0},
    beginPath(){},moveTo(){},lineTo(){},stroke(){},arc(x,y){arcs.push([x,y])},fill(){},fillText(){}
  };
  return {arcs,getContext:()=>ctx,width:320,height:320,getBoundingClientRect:()=>({width:320,height:320,left:0,top:0}),setPointerCapture(){}};
}
function at(x,y){return {clientX:x,clientY:y,button:0,pointerId:1}}
function pickAndDrag(canvas,n){
  canvas.onpointerdown(at(160,160));canvas.onpointerup(at(160,160));
  assert.equal(canvas.arcs.length,3);
  const [x,y]=canvas.arcs[n];
  const end=at(160+(x-160)*1.375,160+(y-160)*1.375);
  canvas.onpointerdown(at(x,y));canvas.onpointermove(end);canvas.onpointerup(end);
}

test("3D picking uses frontmost fragments and translates by local integer steps",t=>{
  for(let axis=0;axis<3;axis++){
    const root=setup(t),result=buildVariant(params,root),canvas=fakeCanvas(),moves=[];
    pickCanvas(canvas,result.geometry,h=>assert.equal(result.parts[h.part].name,"crate"),
      (h,k,n)=>{moves.push([k,n]);return true});
    pickAndDrag(canvas,axis);
    assert.deepEqual(moves,[[axis,1]]);
  }
});

test("Overlapping front faces win the depth test in either input order",t=>{
  const root=setup(t,"box Body core -1 -1 -1 2 2 2 primary\n");
  const {geometry,parts}=buildVariant(params,root);
  for(const reversed of [false,true]){
    const faces=[];
    for(let i=0;i<geometry.vertices.length;){
      const size=3+3*geometry.vertices[i+2];
      faces.push(geometry.vertices.slice(i,i+size));i+=size;
    }
    const canvas=fakeCanvas();let picked;
    pickCanvas(canvas,{...geometry,vertices:(reversed?faces.reverse():faces).flat()},h=>picked=parts[h.part]);
    canvas.onpointerdown(at(160,160));canvas.onpointerup(at(160,160));
    assert.equal(picked.name,"crate");
  }
});

test("Copies, mirrored pairs and generated spans retain their BBT identity and local axes",t=>{
  const root=setup(t,"boxm Body eyes 1 4 0 1 1 1 primary\ndome Body hat -3 6 -3 6 3 6 primary\n");
  const {geometry,parts,blocks}=buildVariant({...params,id:"pair",edits:[
    {key:"orb/Body/crate",copy:{xyz:[0,12,0,2,2,2]}}]},root);
  const {handles}=geometry;
  assert.ok(blocks>handles.length);
  assert.equal(handles.length,10);
  assert.equal(handles.filter(h=>h.copy).length,2);
  assert.equal(handles.filter(h=>parts[h.part].name==="hat").length,2);
  const [left,right]=handles.filter(h=>parts[h.part].name==="eyes"&&h.instance==="left");
  assert.notEqual(left.mirror,right.mirror);
  assert.equal(left.axes[0][0],0);
  assert.ok(Math.abs(left.axes[0][2])>0);
  assert.equal(left.axes[0][2],-right.axes[0][2]);
  assert.equal(Math.abs(left.axes[0][2]),2*Math.abs(left.axes[1][1]));
});

test("Studio connects drag to preset edits, undo/redo and the exported BBT",async t=>{
  const root=setup(t),html=readFileSync(workbench(root),"utf8");
  const elements={},canvas=fakeCanvas(),builds=[];
  class Element{
    constructor(title,value){this.value=value??"";this.children=[]}
    get valueAsNumber(){return Number(this.value)}
    append(...args){this.children.push(...args)}
    replaceChildren(...args){this.children=args;this.value=args[0]?.value??""}
    add(item){this.children.push(item)}
    get options(){return this.children}
    setAttribute(){}
    querySelectorAll(){return []}
  }
  elements.shapeView=canvas;
  const document={getElementById:id=>elements[id]??=new Element(),createElement:()=>new Element()};
  const fetch=async(_,options)=>{
    const built=buildVariant(JSON.parse(options.body),root);
    builds.push(built);return {ok:true,json:async()=>built};
  };
  runInNewContext(html.split("<script>")[1].split("</script>")[0],
    {document,Image:Element,Option:Element,structuredClone,fetch,URL,Blob,atob,location:{protocol:"http:"}});
  await elements.togglePick.onclick();
  assert.equal(elements.editSpace.hidden,false);
  pickAndDrag(canvas,1);
  assert.equal(elements.piece.value,"orb/Body/crate");
  assert.equal(elements.n1.value,-2);
  elements.undo.onclick();assert.equal(elements.n1.value,-3);
  elements.redo.onclick();assert.equal(elements.n1.value,-2);
  await elements.build.onclick();
  assert.match(Buffer.from(builds.at(-1).files["orb.bbt"],"base64").toString(),/crate -3 -2 -3/);
  elements.reset.onclick();
});
