import { readFileSync } from "node:fs";
import { configOf } from "./config.mjs";
import { loadCatalog } from "./catalog.mjs";
import { writeOrCheck } from "./files.mjs";

function variant(base) {
  const bytes = readFileSync(base+".glb");
  const json = JSON.parse(bytes.toString("utf8",20,20+bytes.readUInt32LE(12)));
  if (json.accessors.some(a=>!Number.isInteger(a.count) || a.count<=0))
    throw new Error(base+".glb: invalid accessor length");
  let triangles=0;
  for (const mesh of json.meshes) for (const p of mesh.primitives) triangles+=json.accessors[p.indices].count/3;
  return {triangles,animated:!!json.animations?.length,preview:readFileSync(base+".png").toString("base64"),bytes:bytes.toString("base64")};
}

export function gallery(cfgOrPath,check=false,wardrobe=false) {
  const cfg = configOf(cfgOrPath), {records} = loadCatalog(cfg);
  const items = Object.entries(records).map(([id,record])=>{
    const base = cfg.paths.export+"/catalog/"+id;
    const full=variant(base);
    const lod=cfg.generation.jobs[id].lod ? variant(base+".lod1") : undefined;
    const type = cfg.generation.jobs[id].category ?? (full.animated?"Герои":record.kind==="ruins"?"Локации":"Предметы");
    const {hero,selection}=cfg.generation.jobs[id];
    return {id,type,hero,selection,name:cfg.generation.jobs[id].title ?? id,seed:record.seed,rarity:record.rarity,
      ...full,lod};
  });
  if (!items.length) throw new Error(cfg.file+": generation.jobs is empty");
  const template = readFileSync(new URL("./gallery.html",import.meta.url),"utf8").replace(/\r\n/g,"\n");
  const out = cfg.paths.export+(wardrobe?"/Wardrobe.html":"/Gallery.html");
  const slots=wardrobe?cfg.generation.wardrobe.slots:null;
  const html = template.replace("/*SLOTS*/",()=>JSON.stringify(slots).replaceAll("<","\\u003c")).replace("/*DATA*/",()=>JSON.stringify(items).replaceAll("<","\\u003c"));
  if (writeOrCheck({[out]:html},check).length && check) throw new Error("Out of date: "+out);
  return out;
}
if (process.argv[1]?.endsWith("gallery.mjs")) {
  try { console.log(gallery(undefined,process.argv.includes("--check"))); }
  catch(e) { console.error(e.message); process.exitCode=1; }
}
