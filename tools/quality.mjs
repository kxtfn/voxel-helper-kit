import { outfits } from "./wardrobe.mjs";
import { movingBoxes } from "./orbit.mjs";
import { boxCorners } from "./voxel_render.mjs";
import { readFileSync } from "node:fs";
import { configOf } from "./config.mjs";
import { loadCatalog } from "./catalog.mjs";
import { buildMesh, coplanarPairs } from "./scene.mjs";
import { writeOrCheck } from "./files.mjs";

// Conservative ground clearance of the selected part's oriented boxes in scene units.
export function clearance(scene,spec){
  const {part,samples,floor}=spec??{};
  const restBoxes=scene.restBoxes.filter(b=>b.group.startsWith(part+"."));
  if(!restBoxes.length||!scene.clips?.length||!Number.isInteger(samples)||samples<2||!Number.isFinite(floor))
    throw Error(scene.id+": invalid clearance for "+part+" (expected animated part, samples >= 2 and floor)");
  return scene.clips.map(({name,motion})=>{
    const frame={...scene,motion,restBoxes};
    const duration=motion[0].times.at(-1);
    let minimum=Infinity,seconds,group;
    for(let i=0;i<samples;i++){
      const time=duration*i/(samples-1);
      for(const box of movingBoxes(frame,time))for(const p of boxCorners(box)){
        if(p[1]-floor<minimum){minimum=p[1]-floor;seconds=time;group=box.group;}
      }
    }
    return {name,group,samples,seconds,minimum,belowFloor:minimum < -1e-8};
  });
}

export function review(id, catalog, cfgOrPath) {
  const cfg=configOf(cfgOrPath), scene=catalog.build(id);
  const mesh=buildMesh(scene), boxes=scene.restBoxes;
  const conflicts=coplanarPairs(mesh);
  const levels=cfg.generation.jobs[id]?.lod?["",".lod1"]:[""];
  const exports=levels.map(level=>{
    const file=cfg.paths.export+"/catalog/"+id+level;
    const unity=JSON.parse(readFileSync(file+".vhkscene","utf8"));
    const glb=readFileSync(file+".glb");
    const data=JSON.parse(glb.toString("utf8",20,20+glb.readUInt32LE(12)));
    const triangles=data.meshes.reduce((sum,m)=>sum+m.primitives.reduce((n,p)=>n+data.accessors[p.indices].count/3,0),0);
    const clips=(data.animations??[]).map(a=>a.name);
    const names=unity.clips?.map(c=>c.name)??(unity.nodes.some(n=>n.times||n.rotationTimes)?[unity.clipName??"Orbit"]:[]);
    if(JSON.stringify(clips)!==JSON.stringify(names))throw Error(file+": GLB and Unity clip names differ");
    let count=0;
    for(const node of unity.nodes)for(const p of node.parts){
      const size=p.positions.length/3;
      if(!Number.isInteger(size)||p.uv.length!==2*size||p.indices.length%3||
          !p.positions.every(Number.isFinite)||!p.uv.every(Number.isFinite)||
          !p.indices.every(i=>Number.isInteger(i)&&i>=0&&i<size))
        throw Error(file+": invalid geometry in "+node.name);
      count+=p.indices.length/3;
    }
    if(count!==triangles||count!==unity.triangles||(!level&&count!==mesh.triangles))
      throw Error(file+": inconsistent triangle counts");
    return {level:level||"full",triangles,clips};
  });
  const spec=cfg.generation.jobs[id]?.clearance;
  return {...(spec?{clearance:clearance(scene,spec)}:{}),id,blocks:boxes.length,colors:new Set(boxes.map(b=>b.color)).size,conflicts,exports};
}

export function main(argv,cfgOrPath){
  const fitting=argv.indexOf("--fitting");
  if(fitting>=0&&!argv[fitting+1])throw Error("--fitting expects a wardrobe id");
  const cfg=fitting<0?configOf(cfgOrPath):outfits(cfgOrPath,argv[fitting+1]),catalog=loadCatalog(cfg);
  if(fitting>=0)argv=argv.filter((_,i)=>i!==fitting&&i!==fitting+1);
  const ids=argv.filter(x=>x!=="--check");
  if(!ids.length)throw Error("Usage: node tools/quality.mjs <id ... | --all> [--check]");
  const files={};
  for(const id of ids.includes("--all")?Object.keys(catalog.records):ids){
    const row=review(id,catalog,cfg);
    files[cfg.paths.export+"/quality/"+id+".json"]=JSON.stringify(row,null,2)+"\n";
    for(const c of row.clearance??[])if(c.belowFloor)
      console.warn(id+"/"+c.name+" "+c.group+": below floor at "+c.seconds+"s ("+c.minimum+")");
    console.log(id+" | "+row.blocks+" blocks | "+row.colors+" colors | "+row.conflicts.length+" coplanar pairs");
  }
  const check=argv.includes("--check");
  const stale=writeOrCheck(files,check);
  if(check&&stale.length)throw Error("Out of date: "+stale.join(", "));
}
if(process.argv[1]?.endsWith("quality.mjs")){
  try{main(process.argv.slice(2))}
  catch(e){console.error(e.message);process.exitCode=1}
}
