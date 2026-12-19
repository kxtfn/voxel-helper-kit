import { inlay } from "./inlay.mjs";
import { animationEditor,assembleClips } from "./keyframes.mjs";
import { combatProfile } from "./combat.mjs";
import { equipmentFit, physique } from "./physique.mjs";
import { distantScene } from "./lod.mjs";
// Static asset assemblies. All placement coordinates are in project grid units.
import { generateLayouts } from "./generation.mjs";
import { dirname, resolve } from "node:path";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { configOf } from "./config.mjs";
import { readText } from "./files.mjs";
import { parseBBT, toBBModel } from "./bbgen.mjs";
import { parseBB } from "./bbmodel.mjs";
import { toRecipe } from "./bb2recipe.mjs";
import { translation, eulerZYX, mulCF, posedBoxes, groupParent, groupPivot } from "./pose.mjs";
import { toGLB } from "./bb2glb.mjs";
import { unityScene } from "./bb2unity.mjs";
import { viewFor } from "./art_preview.mjs";
import { render } from "./voxel_render.mjs";
import { orbitKeys, jointKeys, movingBoxes } from "./orbit.mjs";
import { buildMesh } from "./scene.mjs";
import { studioFrame } from "./studio.mjs";
import { encodePNG } from "./png.mjs";

const valid = name => typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name);
const vec = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const shift = v => translation(...v);
const origin = [0, 0, 0];

export function loadCatalog(cfgOrPath,transformSource,trace,animationEdits=[],customClips=[]) {
  const cfg = configOf(cfgOrPath), file = cfg.paths.catalog;
  const fail = msg => { throw new Error(file + ": " + msg); };
  let data;
  try { data = JSON.parse(readText(file)); } catch (e) { fail(e.message); }
  const { models, layouts = {} } = data ?? {};
  if (!models || typeof models !== "object" || Array.isArray(models) || !layouts || typeof layouts !== "object" || Array.isArray(layouts))
    fail("expected models and layouts dictionaries");
  const {mode="sharp",assets={},micro,custom}=cfg.edges??{};
  for(const id of Object.keys(assets))
    if(!Object.hasOwn(models,id))throw Error(cfg.file+": edges.assets."+id+": unknown asset");
  const sets = data.animationSets ?? {};
  const records = generateLayouts({models,layouts,animationSets:sets},cfg);
  const ids = [...Object.keys(models), ...Object.keys(layouts), ...Object.keys(sets)];
  const seen = new Set(), cache = new Map();
  for (const id of ids) {
    if (!valid(id) || seen.has(id.toLowerCase())) fail("invalid or duplicate id " + id);
    seen.add(id.toLowerCase());
  }
  const grid = cfg.defaultGrid;
  function model(id) {
    if (cache.has(id)) return cache.get(id);
    const def = models[id];
    if (!Object.hasOwn(models, id) || !def || !valid(def.kind) || typeof def.file !== "string")
      fail(id + ": expected model with kind and file");
    const path = resolve(dirname(file), def.file);
    const text=readText(path);
    const source = parseBBT(transformSource?transformSource(id,text):text,path,trace);
    if (source.id !== id) fail(id + ": model id mismatch in " + path);
    const subdivision = def.subdivision ?? 1;
    if (!Number.isSafeInteger(subdivision) || subdivision < 1)
      fail(id + ": subdivision must be a positive integer");
    const recipe = toRecipe(parseBB(toBBModel(source)), { id, kind: def.kind, grid: grid / subdivision });
    const boxes = posedBoxes(recipe);
    if (def.finish !== undefined) {
      if (!Object.hasOwn(cfg.finishes, def.finish)) fail(id + ": unknown finish " + def.finish);
      for (const box of boxes) {
        const settings = cfg.finishes[def.finish][box.slot];
        if (settings && box.material !== "neon") {
          const bevel=mode==="soft" ? settings.bevel : mode==="micro" ? micro :
            mode==="custom" ? (assets[id]??custom) : 0;
          box.finish={...settings,bevel};
        }
      }
    }
    if(trace){
      // posedBoxes uses sorted groups and retains the parser's local block order.
      const byName=new Map(source.groups.map(g=>[g.name,g.blocks]));
      const seen=new Map();
      for(const box of boxes){
        const index=seen.get(box.group)??0;
        const pick=byName.get(box.group)[index].pick;
        if(!pick)fail(id+": missing source for "+box.group+" block "+index);
        const unit=recipe.grid;
        const {finish,...selection}=pick;
        if(finish){
          const base=box.finish??{metal:box.material==="metal"?1:0,rough:.65,wear:0,gradient:0};
          box.finish={...base,...finish};
        }
        box.pick={...selection,axes:[[pick.mirror?-unit:unit,0,0],[0,unit,0],[0,0,unit]]};
        seen.set(box.group,index+1);
      }
    }
    if (!boxes.length) fail(id + ": empty model");
    if (def.slot !== undefined && !valid(def.slot)) fail(id + ": invalid slot");
    if (def.anchor !== undefined && !vec(def.anchor)) fail(id + ": invalid anchor");
    for (const [key, socket] of Object.entries(def.sockets ?? {})) {
      if (!valid(key) || !valid(socket?.slot) || !Object.hasOwn(recipe.groups, socket.group) || !vec(socket.at))
        fail(id + ": invalid socket " + key + " (slot, group, at)");
    }
    cache.set(id, { def, recipe, boxes:def.inlay?inlay(boxes):boxes });
    return cache.get(id);
  }

  function build(id, overrides, editor) {
    if (Object.hasOwn(sets, id)) {
      const { layout, clips } = sets[id] ?? {};
      if (!Object.hasOwn(layouts, layout) || !Array.isArray(clips) || !clips.length)
        fail(id + ": expected layout and clips");
      const names = new Set();
      const scene = build(layout);
      scene.id = id;
      const originals = clips.map(spec => {
        const { name, poses, loop = true, ground } = spec ?? {};
        if (!valid(name) || names.has(name) || typeof loop !== "boolean")
          fail(id + ": invalid or duplicate clip " + name);
        names.add(name);
        if (poses !== undefined && (!poses || typeof poses !== "object" || Array.isArray(poses) ||
            Object.keys(poses).some(k => !layouts[layout].some(e => e.name === k))))
          fail(id + "/" + name + ": invalid pose targets");
        const frame = build(layout, poses);
        if (!frame.motion.length) fail(id + "/" + name + ": no motion");
        return { name, loop, motion: frame.motion, ground };
      });
      assembleClips(scene,originals,customClips,editor,msg=>fail(id+"/"+msg));
      const combat=cfg.generation.jobs?.[id]?.combat;
      if(combat!==undefined)scene.combat=combatProfile(scene,combat,msg=>fail(id+" combat: "+msg));
      return scene;
    }
    if (Object.hasOwn(models, id)) return { ...model(id).recipe, restBoxes: model(id).boxes };
    if (!Object.hasOwn(layouts, id) || !Array.isArray(layouts[id]) || !layouts[id].length)
      fail(id + ": expected a nonempty layout or known model");
    const groups = {}, restBoxes = [], motion = [], placed = new Map(), occupied = new Set();
    const units = v => v.map(n => n * grid);
    for (const [i, entry] of layouts[id].entries()) {
      const { name, asset, at = origin, yaw = 0, attach } = entry ?? {};
      const label = id + "[" + i + "] " + name + ": ";
      if (!valid(name) || placed.has(name) || !valid(asset) || !vec(at) || !Number.isInteger(yaw / 90))
        fail(label + "expected unique name, asset, xyz position and yaw in quarter turns");
      const { def, recipe, boxes } = model(asset);
      let fit = entry.fit ?? [1,1,1];
      if (!vec(fit) || fit.some(n=>n<=0)) fail(label+"fit expects three positive factors");
      let parts = boxes;
      if (entry.colors !== undefined) {
        if (!entry.colors || typeof entry.colors!=="object" || Array.isArray(entry.colors)) fail(label+"invalid colors");
        for (const [slot,value] of Object.entries(entry.colors))
          if (!Object.hasOwn(recipe.palette,slot) || !/^#[0-9A-Fa-f]{6}$/.test(value)) fail(label+"invalid palette slot "+slot);
        const tinted = posedBoxes({...recipe,palette:{...recipe.palette,...entry.colors}});
        parts = boxes.map((b,i)=>({...b,color:tinted[b.sourceIndex??i].color}));
      }
      let rig;
      if(entry.physique!==undefined){
        const profiles=cfg.generation.physiques??{};
        if(!Object.hasOwn(profiles,entry.physique))fail(label+"unknown physique "+entry.physique);
        const profile=profiles[entry.physique];
        const rigSpec=cfg.generation.rigs?.[asset];
        if(!rigSpec)fail(label+"missing generation.rigs."+asset);
        rig=physique(recipe,def,{...rigSpec,scales:profile},msg=>fail(label+entry.physique+": "+msg));
        parts=parts.map(rig.resize);
      }
      const factor = entry.scale ?? 1;
      if (!Number.isFinite(factor) || factor <= 0) fail(label + "scale must be positive");
      const step = recipe.grid * factor;
      let base = shift(origin), parent = "Root";
      if (attach !== undefined) {
        const [target, socket, ...extra] = String(attach).split(".");
        const host = placed.get(target);
        const pin = host?.sockets?.[socket];
        if (!pin || extra.length || !def.slot || def.slot !== pin.slot || occupied.has(attach))
          fail(label + "missing, incompatible or occupied socket " + attach);
        fit=equipmentFit(host,pin,fit,yaw,cfg);
        occupied.add(attach);
        base = mulCF(host.matrix, shift(pin.at.map((n,k) => n * host.step * host.fit[k])));
        parent = target + "." + pin.group;
      }
      const rot = eulerZYX(0, yaw, 0).map(Math.round);
      let matrix = mulCF(mulCF(base, shift(units(at))), rot);
      let track;
      if (entry.orbit !== undefined) {
        const { times, path } = orbitKeys(entry.orbit, grid, msg => fail(label + msg));
        if (motion.length && times.at(-1) !== motion[0].times.at(-1))
          fail(label + "use the same loop duration for all orbits");
        const points = path.map(p => mulCF(matrix, shift(p)).slice(0, 3));
        track = { times, deltas: points.map(p => p.map((v, k) => v - points[0][k])) };
        matrix = mulCF(matrix, shift(path[0]));
      }
      if (attach !== undefined) matrix = mulCF(matrix, shift((def.anchor ?? origin).map((n,k) => -n * step * fit[k])));
      placed.set(name, { asset, matrix, sockets:rig?.sockets??def.sockets, step, fit, factor });
      const pose = overrides ? overrides[name] : entry.pose;
      if (pose !== undefined) {
        const tracks = jointKeys(pose, recipe.groups, matrix, msg => fail(label + msg));
        for (const t of tracks) {
          if ((motion.length && motion[0].times.at(-1) !== t.times.at(-1)) ||
              (track && track.times.at(-1) !== t.times.at(-1))) fail(label + "loop durations must match");
          motion.push({ ...t, group: name + "." + t.group });
        }
      }
      for (const [key, group] of Object.entries(rig?.groups??recipe.groups)) {
        const local = groupParent(recipe, key);
        if (track && !local) motion.push({ group: name + "." + key, ...track });
        const pivot = mulCF(matrix, shift(groupPivot(group, step).map((v,k)=>v*fit[k]))).slice(0, 3).map(n => n / grid);
        groups[name + "." + key] = { pivot, parent: local ? name + "." + local : parent, blocks: [] };
      }
      for (const box of parts) {
        const cf = box.cf.map((v,k) => k < 3 ? v * factor * fit[k] : v);
        const pick=box.pick&&{...box.pick,instance:name,axes:box.pick.axes.map((axis,k)=>
          [0,1,2].map(j=>matrix[3+3*j+k]*axis[k]*factor*fit[k]*(rig?.factor(box.group)[k]??1)))};
        restBoxes.push({ ...box, ...(pick?{pick}:{}), grid: step, size: box.size.map((v,k) => v*factor*fit[box.shape==="cylinder" && k<2 ? 1-k : k]),
          cf: mulCF(matrix, cf), group: name + "." + box.group });
      }
    }
    // Generated static maps share one mesh per material instead of one per tile.
    if (Object.hasOwn(records,id) && records[id].batch) {
      if (motion.length) fail(id + ": cannot batch animated geometry");
      for (const box of restBoxes) box.group = "Body";
      return {id,kind:"layout",grid,restBoxes,motion,groups:{Body:{pivot:origin,parent:"Root",blocks:[]}}};
    }
    const clipName = motion.some(t => t.degrees) || (records[id]?.kind==="assembly" && motion.length) ? id : undefined;
    return { id, kind: "layout", grid, groups, restBoxes, motion, clipName };
  }
  let original=[];
  function assemble(id,overrides){
    original=[];
    const editor=animationEditor(animationEdits,msg=>fail(id+"/"+msg));
    const scene=build(id,overrides,editor);
    if(!scene.clips){
      const name=scene.clipName??"Orbit";
      if(!Array.isArray(customClips)||customClips.length){
        const originals=scene.motion?.length?[{name,loop:true,motion:scene.motion}]:[];
        assembleClips(scene,originals,customClips,editor,msg=>fail(id+"/"+msg));
      }else if(scene.motion?.length)editor.apply(scene,name,true);
    }
    original=editor.finish();
    if(cfg.edges?.repairOverlaps)scene.repairOverlaps=true;
    return scene;
  }
  return {ids,build:assemble,records,animationData:()=>structuredClone(original)};
}

export function assetFiles(id,catalog,cfgOrPath,view,scene=catalog.build(id)) {
  const cfg=configOf(cfgOrPath);
  const boxes = scene.restBoxes;
  const base = cfg.paths.export + "/catalog/" + id;
  const frame = scene.clipName ? movingBoxes(scene, 0) : boxes;
  const previewSettings=cfg.generation.jobs?.[id]?.preview??{};
  const mesh = buildMesh(scene), camera = viewFor(frame, view??previewSettings.view??"34");
  const opts = { width: 720, height: 720, edges: false };
  if(previewSettings.background){
    if(!/^#[a-f0-9]{6}$/i.test(previewSettings.background))throw Error(cfg.file+": "+id+" invalid preview background");
    opts.background=previewSettings.background;opts.shadow=false;
  }
  const preview = mesh.maps||mesh.repaired ? studioFrame(mesh, boxes, frame, camera, opts) : null;
  const repairs={full:mesh.repaired};
  const files = {
    [base + ".glb"]: toGLB(scene, { mesh }),
    [base + ".vhkscene"]: Buffer.from(JSON.stringify(unityScene(scene, cfg, mesh)) + "\n"),
    [base + ".png"]: preview ? encodePNG(preview.width, preview.height, preview.rgba) : render(frame, camera, opts),
  };
  const low = distantScene(scene,cfg);
  if(low) {
    const far = buildMesh(low,{texelsPerUnit:2});
    repairs.lod1=far.repaired;
    const detail = unityScene(low,cfg,far);
    detail.lodScreen = low.screen;
    files[base+".lod1.glb"]=toGLB(low,{mesh:far});
    files[base+".lod1.vhkscene"]=Buffer.from(JSON.stringify(detail)+"\n");
    files[base+".lod1.png"]=far.maps||far.repaired ?
      encodePNG(opts.width,opts.height,studioFrame(far,low.restBoxes,movingBoxes(low,0),camera,opts).rgba) :
      render(movingBoxes(low,0),camera,opts);
  }
  const record = catalog.records[id];
  if (record?.plan) {
    const job = cfg.generation.jobs[id];
    const unit = cfg.defaultGrid * cfg.unityUnitsPerStud;
    const unity = ([x,y,z])=>[x,y,-z].map(v=>Number((v*unit).toFixed(7)));
    const directions = record.kind==="terraces"||record.kind==="building" ? record.route.map(unity) :
      record.route.map(([x,z,offset=0])=>unity([x*job.step,job.height+offset,z*job.step]));
    const spawns = record.spawns.map(s=>({asset:s.asset,position:unity(s.at)}));
    const sceneFile = JSON.parse(files[base+".vhkscene"].toString());
    sceneFile.spawns=spawns;
    sceneFile.route=directions.flat();
    files[base+".vhkscene"]=Buffer.from(JSON.stringify(sceneFile)+"\n");
    const extra=record.kind==="building"?{
      interactions:record.interactions.map(({asset,at,access,yaw})=>({asset,position:unity(at),access:unity(access),yaw:-yaw})),
      stairs:record.flights.map(({from,to,points})=>({from,to,points:points.map(unity)}))
    }:{};
    files[base+".map.json"]=Buffer.from(JSON.stringify({id,plan:record.plan,unit,route:directions,spawns,...extra})+"\n");
  }
  if (mesh.maps) {
    for (const layer of ["albedo", "orm", "normal", "emission", "mask"]) {
      files[base + "." + layer + ".png"] = encodePNG(mesh.atlas.width, mesh.atlas.height,
        layer === "albedo" ? mesh.atlas.rgba : mesh.maps[layer]);
    }
  }
  return {files,base,blocks:boxes.length,scene,mesh,repairs};
}

export function main(argv, cfgOrPath) {
  let cfg = configOf(cfgOrPath);
  const index=argv.indexOf("--edges");
  if(index>=0){
    const mode=argv[index+1];
    if(!["sharp","micro","soft","custom"].includes(mode) ||
        (["micro","custom"].includes(mode)&&cfg.edges?.[mode]===undefined))
      throw Error(cfg.file+": --edges expects sharp, soft or a configured micro/custom mode");
    cfg={...cfg,edges:{...cfg.edges,mode},paths:{...cfg.paths,export:cfg.paths.export+"/edges/"+mode}};
    argv=argv.filter((_,i)=>i!==index&&i!==index+1);
  }
  const catalog=loadCatalog(cfg);
  const check = argv.includes("--check"), args = argv.filter(a => a !== "--check");
  const ids = args.length === 1 && args[0] === "--all" ? catalog.ids : args;
  if (!ids.length) throw new Error("Usage: node tools/catalog.mjs <id ... | --all> [--check]");
  const stale = [];
  for (const id of ids) {
    const {files,base,blocks,repairs}=assetFiles(id,catalog,cfg);
    for (const [file, bytes] of Object.entries(files)) {
      if (existsSync(file) && readFileSync(file).equals(bytes)) continue;
      if (check) stale.push(file);
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, bytes);
      }
    }
    console.log(base + ": " + blocks + " blocks"+(cfg.edges?.repairOverlaps?" | trimmed faces: "+JSON.stringify(repairs):""));
  }
  if (stale.length) throw new Error("Out of date: " + stale.join(", "));
}
if (process.argv[1]?.endsWith("catalog.mjs")) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
