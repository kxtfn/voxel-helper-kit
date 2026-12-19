import test from "node:test";
import assert from "node:assert/strict";
import {validatePerformance} from "../tools/unity_performance.mjs";

test("Unity performance requires visible instances and valid timing distributions for both LOD pairs",()=>{
  const report={samples:60,warmup:12,resolution:512,results:[1,16].flatMap(instances=>["",".lod1"].map(level=>({
    instances,visibleCells:instances,asset:"test"+level+".vhkscene",triangles:12,renderers:1,
    renderMedianMs:.2,totalMedianMs:.5,totalP95Ms:1,totalMaxMs:2,totalMeanMs:.7
  })))};
  assert.equal(validatePerformance(report),report);
  for (const [invalid,error] of [
    [{visibleCells:15},/incomplete render/],
    [{asset:"different.lod1.vhkscene"},/matched LOD/],
    [{totalMaxMs:NaN},/invalid totalMaxMs/],
    [{totalP95Ms:.3},/inconsistent timings/]
  ]) {
    const copy=structuredClone(report);
    Object.assign(copy.results[3],invalid);
    assert.throws(()=>validatePerformance(copy),error);
  }
  assert.throws(()=>validatePerformance({...report,error:"camera failed"}),/camera failed/);
  for (const bad of [{samples:0},{warmup:0},{resolution:256}])
    assert.throws(()=>validatePerformance({...report,...bad}),/incomplete performance/);
  const mismatch=structuredClone(report);
  mismatch.results[2].asset="other.vhkscene";
  mismatch.results[3].asset="other.lod1.vhkscene";
  assert.throws(()=>validatePerformance(mismatch),/matched LOD/);
});
