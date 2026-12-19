import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { hdRecipe,near } from "./support.mjs";
import { toGLB } from "../tools/bb2glb.mjs";

// Run the actual gallery against exported GLB bytes, recording joint rotations
// at the WebGL boundary rather than requiring a browser or graphics driver.
async function preview(t,recipe){
  const elements={},rotations=[],errors=[];
  let tick;
  const gl=new Proxy({getProgramParameter:()=>true,getShaderParameter:()=>true},
    {get:(target,key)=>target[key]??(()=>{})});
  class Matrix {
    scaleSelf(){return this}
    rotateSelf(){return this}
    translateSelf(){return this}
    translate(){return new Matrix()}
    rotateAxisAngleSelf(...rotation){rotations.push(rotation);return this}
    toFloat32Array(){return new Float32Array(16)}
  }
  const element=()=>({
    children:[],classList:{toggle(){},add(){}},clientWidth:320,clientHeight:240,
    getContext:()=>gl,append(child){this.children.push(child)},
    replaceChildren(){this.children=[]},add(child){this.append(child)},
    set value(v){this.selectedIndex=this.children.findIndex(c=>c.text===v)},
    get firstChild(){return this.children[0]},click(){return this.onclick()}
  });
  const document={body:{dataset:{},classList:{add(){}}},
    createElement:element,querySelector:s=>elements[s]??=element()};
  const item={id:recipe.id,type:"test",triangles:1,bytes:toGLB(recipe).toString("base64")};
  const script=readFileSync(new URL("../tools/gallery.html",import.meta.url),"utf8")
    .split("<script>")[1].split("</script>")[0]
    .replace("/*DATA*/",()=>JSON.stringify([item])).replace("/*SLOTS*/","null");
  const context={document,location:{hash:"#timeline"},DOMMatrix:Matrix,devicePixelRatio:1,
    Image:class{},Option:class{constructor(text){this.text=text}},URL,Blob,atob,TextDecoder,
    createImageBitmap:async()=>({close(){}}),requestAnimationFrame:fn=>{tick=fn},
    console:{error:e=>errors.push(e)}};
  new Script(script).runInNewContext(context);
  t.after(()=>URL.revokeObjectURL(elements["#save"].href));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,[]);
  assert.equal(document.body.dataset.ready,recipe.id);
  return pose=>{
    rotations.length=0;
    context.editorPose={clip:"Draft",percent:50,angles:new Map(),...pose};
    tick(16);
    return rotations.slice();
  };
}

test("Draft preview selects recorded tracks, neutral pose, or the current clip when omitted",async t=>{
  const clip=(name,angle)=>({name,loop:true,motion:[{
    group:"Body",direction:[0,1,0],degrees:[0,angle,0],times:[0,1,2]
  }]});
  const draw=await preview(t,{...hdRecipe(),clips:[clip("A",30),clip("B",75)]});
  near(draw({clip:"A"})[0][3],30,1e-4);
  near(draw({previewSource:"B"})[0][3],75,1e-4);
  assert.deepEqual(draw({clip:"A",previewSource:null}),[]);
  const angles=new Map([["Body",[1,0,0,46]]]);
  assert.deepEqual(draw({previewSource:"B",angles}),[[1,0,0,46]]);
  assert.deepEqual(draw({previewSource:null,angles}),[[1,0,0,46]]);
  near(draw({clip:"B"})[0][3],75,1e-4);
});

test("Static GLB accepts live joint angles before its first animated build",async t=>{
  const draw=await preview(t,hdRecipe());
  const angles=new Map([["Body",[0,-1,0,25]]]);
  assert.deepEqual(draw({previewSource:null,angles}),[[0,-1,0,25]]);
  assert.deepEqual(draw({previewSource:null}),[]);
});
