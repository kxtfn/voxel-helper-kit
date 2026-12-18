import { generateEffect } from "./effect_geometry.mjs";
import { configOf } from "./config.mjs";
import { readText, writeOrCheck } from "./files.mjs";

export function effect(id,spec,cfgOrPath){
  return generateEffect(id,spec,configOf(cfgOrPath));
}

export function loadEffects(cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  let entries;
  try { entries = JSON.parse(readText(cfg.paths.effects)); }
  catch(e) { throw new Error(cfg.paths.effects+": "+e.message); }
  if (!entries || typeof entries!=="object" || Array.isArray(entries))
    throw new Error(cfg.paths.effects+": expected effect dictionary");
  const ids = Object.keys(entries);
  if (!ids.length || new Set(ids.map(id=>id.toLowerCase())).size!==ids.length)
    throw new Error(cfg.paths.effects+": empty or duplicate effect names");
  return { ids, build:id => effect(id,Object.hasOwn(entries,id)?entries[id]:null,cfg) };
}

export function main(args,cfgOrPath) {
  const cfg = configOf(cfgOrPath), catalog = loadEffects(cfg);
  const ids = args.includes("--all") ? catalog.ids : args.filter(s => s!=="--check");
  if (!ids.length) throw new Error("Usage: node tools/effects.mjs <id ... | --all> [--check]");
  const files = {};
  for (const id of ids) {
    const fx = catalog.build(id);
    files[cfg.paths.export+"/effects/"+id+".vhkfx"] = JSON.stringify(fx)+"\n";
  }
  const check = args.includes("--check");
  const changed = writeOrCheck(files,check);
  if (check && changed.length) throw new Error("Out of date: "+changed.join(", "));
  console.log(Object.keys(files).join("\n"));
}
if (process.argv[1]?.endsWith("effects.mjs")) {
  try { main(process.argv.slice(2)); }
  catch(e) { console.error(e.message); process.exitCode = 1; }
}
