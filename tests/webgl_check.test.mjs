import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {webglCheckPage} from "../tools/webgl_check.mjs";

test("WebGL report rejects missing, empty and frozen LOD frames",async()=>{
  const script=webglCheckPage('$("nav").firstChild.click();requestAnimationFrame(tick);');
  async function check(failure){
    let result,low;
    const document={body:{dataset:{}},createElement:()=>({}),
      documentElement:{replaceChildren:el=>{result=JSON.parse(el.textContent)}}};
    const gl={drawingBufferWidth:1,drawingBufferHeight:1,isContextLost:()=>false,getError:()=>0,
      readPixels(x,y,w,h,format,type,pixels){
        pixels[3]=low&&failure==="empty"?0:255;
        if(!low||failure!=="frozen")pixels[0]=context.position*100;
      }};
    const context={document,gl,setInterval,clearInterval,items:[{id:"fixture",lod:{}}],
      grid:{},canvas:{style:{}},clips:{length:1},draw(){},play(){},position:0,
      $:()=>({textContent:"no renderer"}),
      show(item,row,isLow){
        low=isLow;
        context.position=0;
        if(!low||failure!=="missing")document.body.dataset.ready=item.id+(low?".lod1":"");
      }};
    await runInNewContext(script,context);
    return result;
  }
  const report=await check();
  assert.equal(report.ok,true);
  assert.deepEqual(report.results.map(r=>r.id),["fixture","fixture.lod1"]);
  for(const failure of ["missing","empty","frozen"]){
    const failed=await check(failure);
    assert.equal(failed.ok,false);
    assert.equal(failed.current,"fixture.lod1");
  }
});
