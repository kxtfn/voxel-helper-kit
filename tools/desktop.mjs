// The native client reads a single UTF-8 response or a top-down Win32 DIB on stdout.
import {mkdirSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {configOf} from "./config.mjs";
import {assetFiles, loadCatalog} from "./catalog.mjs";
import {partEditor} from "./parts.mjs";
import {robloxFiles} from "./roblox.mjs";
import {viewFor} from "./art_preview.mjs";
import {buildMesh} from "./scene.mjs";
import {movingBoxes} from "./orbit.mjs";
import {studioFrame} from "./studio.mjs";

const views = {front:"front", side:"side", iso:"34", back:"rear"};
const extensions = {glb:".glb", unity:".vhkscene", roblox:".rbxmx"};

function preview(scene, view) {
  const boxes = scene.clipName ? movingBoxes(scene, 0) : scene.restBoxes;
  const camera = viewFor(boxes, views[view]);
  const {rgba} = studioFrame(buildMesh(scene), scene.restBoxes, boxes, camera, {
    width:512, height:512, background:"#161c26", edges:false, shadow:false,
  });
  const pixels = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let i=0; i<pixels.length; i+=4) {
    const r = pixels[i];
    pixels[i] = pixels[i+2];
    pixels[i+2] = r;
    pixels[i+3] = 255;
  }
  return pixels;
}

export function desktop(argv, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const [command,id,view] = argv;
  if (command==="list" && argv.length===1)
    return loadCatalog(cfg).ids.map(key=>key+"\n").join("");
  const isPreview = command==="preview";
  if (isPreview ? argv.length!==3 || !Object.hasOwn(views,view)
                : argv.length!==2 || !Object.hasOwn(extensions,command))
    throw Error("desktop.mjs: list | preview ID front|side|iso|back | glb|unity|roblox ID");
  const editor = command==="roblox" ? partEditor([],reason=>{throw Error(id+": "+reason)}) : null;
  const catalog = loadCatalog(cfg, editor?.transform, editor?.trace);
  if (!catalog.ids.includes(id)) throw Error(cfg.paths.catalog+": unknown asset "+id);
  const scene = catalog.build(id);
  if (isPreview) return preview(scene,view);

  const folder = resolve(cfg.paths.export,"desktop");
  const target = resolve(folder,id);
  const outputs = {};
  if (editor) {
    Object.assign(outputs,robloxFiles(scene,cfg,editor.finish().parts));
  } else {
    // Keep catalog LOD companions and map metadata in sync with the primary file.
    const {files,base} = assetFiles(id,catalog,cfg,undefined,scene);
    for (const [file,bytes] of Object.entries(files)) {
      if (file.endsWith(extensions[command]) || (command==="unity" && file.endsWith(".map.json")))
        outputs[file.slice(base.length)] = bytes;
    }
  }
  mkdirSync(folder,{recursive:true});
  for (const [suffix,bytes] of Object.entries(outputs)) writeFileSync(target+suffix,bytes);
  return target+extensions[command]+"\n";
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { process.stdout.write(desktop(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
