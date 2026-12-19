// Copy VhkPerformance.cs beside VhkBridge.cs in the isolated Editor project.
// The benchmark runs on demand, separate from deterministic asset builds.
import {existsSync, readFileSync, unlinkSync, writeFileSync} from "node:fs";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {callEditor, checkProject, verifyUnity} from "./unity_mcp.mjs";

export function validatePerformance(report) {
  if (report?.error) throw Error(report.error);
  if (!Array.isArray(report?.results) || report.results.length!==4 || report.samples!==60 ||
      report.resolution!==512 || report.warmup!==12)
    throw Error("Unity: incomplete performance report");
  let baseline;
  for (const count of [1,16]) {
    const pair=report.results.filter(r=>r?.instances===count);
    if (pair.length!==2 || typeof pair[1].asset!=="string" || !pair[1].asset.endsWith(".lod1.vhkscene") ||
        pair[1].asset.slice(0,-".lod1.vhkscene".length)+".vhkscene"!==pair[0].asset ||
        (baseline && baseline!==pair[0].asset))
      throw Error("Unity: expected a matched LOD pair for "+count+" instances");
    baseline=pair[0].asset;
    for (const row of pair) {
      if (row.visibleCells!==count || ![row.triangles,row.renderers].every(v=>Number.isSafeInteger(v)&&v>0))
        throw Error(row.asset+": incomplete render");
      for (const field of ["renderMedianMs","totalMedianMs","totalP95Ms","totalMaxMs","totalMeanMs"])
        if (!(Number.isFinite(row[field]) && row[field]>0)) throw Error(row.asset+": invalid "+field);
      if (row.renderMedianMs>row.totalMedianMs || row.totalMedianMs>row.totalP95Ms || row.totalMeanMs>row.totalMaxMs ||
          row.totalP95Ms>row.totalMaxMs) throw Error(row.asset+": inconsistent timings");
    }
  }
  return report;
}

export async function benchmarkUnity(cfgOrPath) {
  const project=checkProject(cfgOrPath);
  const script=join(project,"Assets","Editor","VhkPerformance.cs");
  const marker=join(project,"VhkBridge","performance.run");
  const file=join(project,"VhkBridge","performance.json");
  if (!existsSync(script)) throw Error("Copy tools/VhkPerformance.cs to "+script+" and refresh Unity");
  const state=await callEditor("unity_status",cfgOrPath);
  if (!state.connected || state.error || state.playing) throw Error(state.message||state.error||"Unity is busy");
  writeFileSync(marker,"",{flag:"wx"});
  try {
    await verifyUnity(cfgOrPath);
    // A previous report may remain on disk when the script is not yet compiled.
    if (existsSync(marker) || !existsSync(file)) throw Error(script+": refresh Unity and retry");
    return validatePerformance(JSON.parse(readFileSync(file,"utf8")));
  } finally {
    if (existsSync(marker)) unlinkSync(marker);
  }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await benchmarkUnity(fileURLToPath(new URL("../",import.meta.url))),null,2)); }
  catch(error) { console.error(error.message); process.exitCode=1; }
}
