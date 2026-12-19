import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {Script} from "node:vm";
import {hdRecipe,near} from "./support.mjs";
import {toGLB} from "../tools/bb2glb.mjs";
import {posedBoxes} from "../tools/pose.mjs";

const bytes=toGLB(hdRecipe()).toString("base64");
const items=["a","b"].map(id=>({id,type:"test",bytes,triangles:1}));
const gallery=models=>new Script(readFileSync(new URL("../tools/gallery.html",import.meta.url),"utf8")
  .split("<script>")[1].split("</script>")[0]
  .replace("/*DATA*/",()=>JSON.stringify(models)).replace("/*SLOTS*/","null"));

async function viewer(t,storage,hash="",models=items,{webgl=true,decode=async()=>({close(){}})}={}){
  const nodes={},lines=[],uploads=[],errors=[],passes=[];
  let tick,camera,blend=false,depth=true,opacity;
  const gl=new Proxy({
    getProgramParameter:()=>true,getShaderParameter:()=>true,LINES:1,
    BLEND:2,enable(key){if(key===2)blend=true},disable(key){if(key===2)blend=false},
    depthMask(value){depth=value},
    getUniformLocation:(program,key)=>key,
    uniform1f(key,value){if(key==="opacity")opacity=value},
    drawElements(){passes.push({blend,depth,opacity})},
    bufferData(target,data){if(data.BYTES_PER_ELEMENT===4)uploads.push(data)},
    drawArrays(...args){lines.push(args)}
  },{get:(obj,key)=>obj[key]??(()=>{})});
  class Matrix {
    scaleSelf(x,y){camera=[x,y];return this}
    rotateSelf(...args){camera.push(...args);return this}
    translateSelf(){return this}
    translate(){return new Matrix()}
    rotateAxisAngleSelf(){return this}
    transformPoint(p){return p}
    toFloat32Array(){return new Float32Array(16)}
  }
  const element=()=>({
    children:[],classList:{toggle(){},add(){}},clientWidth:320,clientHeight:240,
    getContext:()=>webgl?gl:null,append(child){this.children.push(child)},
    replaceChildren(){this.children=[]},add(child){this.append(child)},
    get firstChild(){return this.children[0]},click(){return this.onclick()}
  });
  const document={body:{dataset:{},classList:{add(){}}},
    createElement:element,querySelector:s=>nodes[s]??=element()};
  gallery(models).runInNewContext({document,location:{hash},localStorage:storage,
    DOMMatrix:Matrix,devicePixelRatio:1,Image:class{},Option:class{},URL,Blob,atob,TextDecoder,
    createImageBitmap:decode,requestAnimationFrame:fn=>{tick=fn},
    console:{error:e=>errors.push(e)}});
  t.after(()=>URL.revokeObjectURL(nodes["#save"].href));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,[]);
  return {nodes,lines,uploads,passes,errors,dataset:document.body.dataset,render(){tick(16);return camera}};
}

test("A late bitmap error cannot hide a newer selection or leave the previous ready marker",async t=>{
  let rejectOld,attempt=0;
  const decode=()=>++attempt===2?new Promise((_,reject)=>{rejectOld=reject}):Promise.resolve({close(){}});
  const {nodes,dataset,errors}=await viewer(t,null,"",items,{decode});
  assert.equal(dataset.ready,"a");
  const stale=nodes.section.children[1].click();
  assert.equal(dataset.ready,undefined);
  await nodes.section.children[0].click();
  rejectOld(Error("stale bitmap"));
  await stale;
  assert.equal(dataset.ready,"a");
  assert.equal(nodes.canvas.hidden,false);
  assert.equal(nodes["#still"].hidden,true);
  assert.deepEqual(errors,[]);
});

test("Missing WebGL shows each PNG and keeps the selected GLB downloadable",async t=>{
  const models=items.map((item,i)=>({...item,preview:"preview"+i}));
  const {nodes,dataset}=await viewer(t,null,"",models,{webgl:false});
  for(const [i,model] of models.entries()){
    await nodes.section.children[i].click();
    assert.equal(nodes["#still"].src,"data:image/png;base64,"+model.preview);
    assert.equal(nodes["#still"].hidden,false);
    assert.equal(nodes.canvas.hidden,true);
    assert.equal(nodes["#pinView"].hidden,true);
    assert.equal(nodes["#clips"].hidden,true);
    assert.equal(nodes["#save"].download,model.id+".glb");
    assert.equal(dataset.ready,undefined);
  }
});

test("WebGL blends glass after opaque draws and restores depth writes on the next frame",async t=>{
  const scene=hdRecipe();
  scene.restBoxes=posedBoxes(scene);
  scene.restBoxes[0].finish={metal:0,rough:.25,wear:0,opacity:.35};
  const {passes,render}=await viewer(t,null,"",[{...items[0],bytes:toGLB(scene).toString("base64")}]);
  assert.ok(passes.length>1);
  assert.deepEqual(passes.at(-1),{blend:true,depth:false,opacity:.35});
  const firstFrame=passes.slice();
  for(const pass of firstFrame.slice(0,-1))assert.deepEqual(pass,{blend:false,depth:true,opacity:1});
  render();
  assert.deepEqual(passes.slice(firstFrame.length),firstFrame);
});

test("Pinned camera survives model switches and reloads but never affects the timeline",async t=>{
  const data=new Map(),storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const {nodes,render}=await viewer(t,storage);
  const initial=render();
  nodes["#arpg"].click();
  nodes.canvas.onwheel({preventDefault(){},deltaY:-300});
  const saved=render();
  assert.notDeepEqual(initial,saved);
  nodes["#pinView"].click();
  nodes["#home"].click();
  assert.deepEqual(render(),initial);
  nodes["#recallView"].click();
  assert.deepEqual(render(),saved);
  nodes["#home"].click();
  await nodes.section.children[1].click();
  assert.deepEqual(render(),saved);
  assert.deepEqual((await viewer(t,storage)).render(),saved);
  const timeline=await viewer(t,storage,"#timeline");
  assert.deepEqual(timeline.render(),initial);
  assert.equal(timeline.nodes["#pinView"].hidden,true);
  nodes["#pinView"].click();
  assert.equal(data.size,0);
  await nodes.section.children[0].click();
  assert.deepEqual(render(),initial);
});

test("Blocked local storage leaves camera pinning available offline",async t=>{
  const fail=()=>{throw Error("storage denied")};
  const {nodes,render}=await viewer(t,{getItem:fail,setItem:fail,removeItem:fail});
  nodes["#arpg"].click();nodes["#pinView"].click();
  const saved=render();
  nodes["#home"].click();
  await nodes.section.children[1].click();
  assert.deepEqual(render(),saved);
});

test("Scale grid uses world units, changes spacing with zoom and reuses its vertex buffer",async t=>{
  const {nodes,render,lines,uploads}=await viewer(t);
  assert.equal(lines.length,0);
  nodes["#grid"].checked=true;
  render();render();
  assert.equal(uploads.length,1);
  assert.deepEqual(lines[0],[1,0,uploads[0].length/6]);
  const label=nodes["#gridStep"].textContent;
  const step=Number(label.match(/[0-9,]+/)[0].replace(",","."));
  near(uploads[0][24]-uploads[0][0],step,1e-5);
  nodes.canvas.onwheel({preventDefault(){},deltaY:-2000});
  render();
  assert.equal(uploads.length,2);
  assert.notEqual(nodes["#gridStep"].textContent,label);
  nodes["#grid"].checked=false;
  render();
  assert.equal(lines.length,3);
  assert.equal(nodes["#gridStep"].textContent,"");
});
