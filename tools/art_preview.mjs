// Pictures of models in their poses, in one command and without opening any 3D program.
//   node tools/art_preview.mjs <id…> [--clip Work] [--phases 0,0.3,0.6] [--views front,side,34] [--size 320] [--out <dir>]
//   node tools/art_preview.mjs --file <path.bbt|.bbmodel> --archetype biped [--grid 0.125] [same view options]
//
// An id is a helper (<helpers>/<id>.bbt or .bbmodel, with its body type and grid in art.json) or a mannequin
// (mannequin_<archetype>, from <anims>/<archetype>.bbmodel). --file shows any model, say a draft or a sample, under
// the name of its file, without an art.json entry.
//
// For every id, phase and view you get <preview>/<id>/<clip>_<phase>_<view>.png, plus one contact sheet
// <preview>/sheet.png (a row per model, columns = phase x view). The last line printed is the path of the sheet.
//
// Everything happens in memory: .bbt -> .bbmodel -> recipe -> the clip of the mannequin of its body type, scaled to
// the model's height -> posed boxes -> a small software renderer. Nothing tracked is written. Rule problems are
// printed as warnings, but the pictures are still drawn: you usually want to see what is wrong.
import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, basename } from "node:path";
import { readText } from "./files.mjs";
import { parseBB } from "./bbmodel.mjs";
import { generateAll as generateModels, parseBBT, toBBModel } from "./bbgen.mjs";
import { toRecipe, validateRecipe, rarityOf, readRoster, readArtJson } from "./bb2recipe.mjs";
import { toClips } from "./bb2anim.mjs";
import { posedBoxes, clipScale } from "./pose.mjs";
import { render, sheet, boxCorners, visibleBoxes, DEFAULT_BACKGROUND } from "./voxel_render.mjs";
import { briefLines } from "./art_brief.mjs";
import { configOf, shown, command } from "./config.mjs";

export const VIEWS = ["front", "side", "34"];
const FOV = 50;
const FILL = 0.86; // how much of the half frame the figure may take
const ELEVATION = { rear: 12, portrait: 16, front: 8, side: 8, 34: 28 }; // degrees above the horizon
const AZIMUTH = { rear: 160, portrait: 24, front: 0, side: 90, 34: 45 }; // degrees from -Z towards +X

// ---- arguments -------------------------------------------------------------------------------
export function parseArgs(argv, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const o = { ids: [], clip: "Work", phases: [0, 0.3, 0.6], views: [...VIEWS], size: 320, out: cfg.paths.preview, file: null, archetype: null, grid: null, edges: true, textured: true };
  const value = (i, flag) => {
    if (i >= argv.length || argv[i].startsWith("--")) throw new Error(`${flag} needs a value`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--clip") o.clip = value(++i, a);
    else if (a === "--phases") {
      o.phases = value(++i, a).split(",").map((s) => {
        const n = Number(s);
        if (s.trim() === "" || !Number.isFinite(n)) throw new Error(`bad phase "${s}" (fractions of the clip length, e.g. 0,0.3,0.6)`);
        return n;
      });
    } else if (a === "--views") {
      o.views = value(++i, a).split(",");
      for (const v of o.views) if (!VIEWS.includes(v)) throw new Error(`unknown view "${v}" (views: ${VIEWS.join(", ")})`);
    } else if (a === "--size") {
      o.size = Number(value(++i, a));
      if (!Number.isInteger(o.size) || o.size < 32 || o.size > 2048) throw new Error(`bad --size ${argv[i]}`);
    } else if (a === "--out") o.out = value(++i, a);
    else if (a === "--file") o.file = value(++i, a);
    else if (a === "--archetype") o.archetype = value(++i, a);
    else if (a === "--grid") {
      o.grid = Number(value(++i, a));
      if (!cfg.grids.includes(o.grid)) throw new Error(`bad --grid ${argv[i]} (grids: ${cfg.grids.join(", ")})`);
    } else if (a === "--no-edges") o.edges = false;
    else if (a === "--flat") o.textured = false;
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else o.ids.push(a);
  }
  if (o.file) {
    if (!/\.(bbt|bbmodel)$/.test(o.file)) throw new Error(`--file ${o.file}: expected a .bbt or .bbmodel`);
    if (o.ids.length) throw new Error("--file shows one model: give no ids with it");
    if (!cfg.archetypes[o.archetype]) throw new Error(`--file needs --archetype (${Object.keys(cfg.archetypes).join(", ")})`);
    o.ids.push(basename(o.file).replace(/\.(bbt|bbmodel)$/, ""));
  } else if (o.archetype || o.grid !== null) throw new Error("--archetype and --grid go with --file (art.json has them for everything else)");
  if (!o.ids.length) throw new Error(`usage: ${command("art_preview", "<id…> [--clip Work] [--phases 0,0.3,0.6] [--views front,side,34] [--size 320]")}  (no id given)`);
  return o;
}

export const phaseText = (p) => p.toFixed(2);

export function planShots({ ids, clip = "Work", phases = [0, 0.3, 0.6], views = VIEWS, out = "out/preview" }) {
  const shots = [];
  for (const id of ids) for (const phase of phases) for (const view of views) {
    shots.push({ id, clip, phase, view, file: `${out}/${id}/${clip}_${phaseText(phase)}_${view}.png` });
  }
  return shots;
}

// ---- camera ----------------------------------------------------------------------------------
const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// The camera of a view looks at the middle of the figure from its side (front from -Z, side from +X, 34 in between
// and a bit higher) and backs off until every corner fits a square frame at FOV 50.
export function viewFor(boxes, name, aspect = 1) {
  if (!Object.hasOwn(AZIMUTH,name)) throw new Error(`unknown view "${name}" (views: ${Object.keys(AZIMUTH).join(", ")})`);
  const corners = visibleBoxes(boxes).flatMap(boxCorners);
  if (!corners.length) corners.push([0, 0, 0], [0, 1, 0]);
  // Animated scenes can exceed the JS argument limit when spread into Math.min/max.
  const lo = [...corners[0]], hi = [...corners[0]];
  for (const point of corners) {
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], point[i]);
      hi[i] = Math.max(hi[i], point[i]);
    }
  }
  const target = lo.map((v, i) => (v + hi[i]) / 2);
  const el = (ELEVATION[name] * Math.PI) / 180, az = (AZIMUTH[name] * Math.PI) / 180;
  const dir = [Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)]; // from the target to the eye
  const f = dir.map((x) => -x);
  const r = norm(crossV(f, [0, 1, 0]));
  const u = crossV(r, f);
  const tanY = Math.tan((FOV * Math.PI) / 360) * FILL, tanX = tanY * aspect;
  let dist = 0.5;
  for (const c of corners) {
    const d = c.map((v, i) => v - target[i]);
    const x = d[0] * r[0] + d[1] * r[1] + d[2] * r[2];
    const y = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
    const z = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
    dist = Math.max(dist, Math.abs(x) / tanX - z, Math.abs(y) / tanY - z);
  }
  return { eye: target.map((v, i) => v + dir[i] * dist), target, fov: FOV };
}

// ---- models, recipes and clips -----------------------------------------------------------------
// id -> { recipe, archetype, rarity, clips, warnings }, all read in memory (a .bbt wins over its .bbmodel, as in
// bb2recipe). file = { id, path, archetype, grid? } for one model outside the project (--file).
export function loadHelpers(ids, cfgOrPath, file = null) {
  const cfg = configOf(cfgOrPath);
  const generated = generateModels(cfg);
  const modelText = (path) => generated.files[path] ?? (existsSync(path) ? readText(path) : null);
  const artJson = readArtJson(cfg);
  const roster = readRoster(cfg);
  const known = new Set();
  for (const [dir, prefix] of [[cfg.paths.helpers, ""], [cfg.paths.anims, "mannequin_"]]) {
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      if (/\.(bbt|bbmodel)$/.test(f)) known.add(prefix + f.replace(/\.(bbt|bbmodel)$/, ""));
    }
  }
  const clipCache = new Map();
  const clipsOf = (arch) => {
    if (!clipCache.has(arch)) {
      const text = modelText(`${cfg.paths.anims}/${arch}.bbmodel`);
      clipCache.set(arch, text ? toClips(parseBB(JSON.parse(text)), cfg.mannequinGrid) : null);
    }
    return clipCache.get(arch);
  };
  const out = new Map();
  for (const id of ids) {
    if (file && id === file.id) {
      const text = file.path.endsWith(".bbt")
        ? JSON.stringify(toBBModel(parseBBT(readText(file.path), file.path)))
        : readText(file.path);
      const recipe = toRecipe(parseBB(JSON.parse(text)), { id, archetype: file.archetype, grid: file.grid ?? 0.25 });
      const v = validateRecipe(recipe, cfg.mannequinRarity, { cfg });
      out.set(id, { recipe, archetype: file.archetype, rarity: cfg.mannequinRarity, clips: clipsOf(file.archetype), warnings: [...v.errors, ...v.warnings] });
      continue;
    }
    const mannequin = /^mannequin_(.+)$/.exec(id);
    const path = mannequin ? `${cfg.paths.anims}/${mannequin[1]}.bbmodel` : `${cfg.paths.helpers}/${id}.bbmodel`;
    const entry = artJson[id] ?? {};
    const archetype = mannequin ? mannequin[1] : entry.archetype;
    const text = modelText(path);
    if (!text) {
      const bbtError = generated.errors.find((e) => e.includes(`/${id}.bbt`) || e.includes(`/${mannequin?.[1]}.bbt`));
      if (bbtError) throw new Error(bbtError);
      throw new Error(`unknown id "${id}": no ${shown(path)} (known: ${[...known].sort().join(", ") || "none"})`);
    }
    if (!archetype) throw new Error(`${id}: no archetype in ${shown(cfg.paths.artJson)}`);
    const grid = mannequin ? cfg.mannequinGrid : entry.grid ?? cfg.defaultGrid;
    const recipe = toRecipe(parseBB(JSON.parse(text)), { id, archetype, anim: entry.anim, grid });
    // the same rarity rule bb2recipe uses, so the preview never disagrees with the converter
    const rarity = rarityOf(id, artJson, roster, cfg) ?? cfg.mannequinRarity;
    const v = validateRecipe(recipe, rarity, { asym: entry.asym, cfg });
    out.set(id, { recipe, archetype, rarity, clips: clipsOf(archetype), warnings: [...v.errors, ...v.warnings] });
  }
  return out;
}

// ---- CLI -----------------------------------------------------------------------------------
export async function main(argv, { cfg = configOf(), log = console.log } = {}) {
  const started = Date.now();
  const opts = parseArgs(argv, cfg);
  const helpers = loadHelpers(opts.ids, cfg, opts.file && { id: opts.ids[0], path: opts.file, archetype: opts.archetype, grid: opts.grid ?? undefined });
  const notes = [];
  for (const [id, h] of helpers) {
    for (const w of h.warnings) log(`warning: ${id}: ${w}`);
    if (!opts.file) briefLines(id, h.recipe, cfg).forEach((l) => log(l));
    if (!h.clips) notes.push(`${id}: body type ${h.archetype} has no mannequin clips, so only the rest pose`);
    else if (!h.clips[opts.clip]) throw new Error(`${id}: body type ${h.archetype} has no clip "${opts.clip}" (clips: ${Object.keys(h.clips).join(", ")})`);
  }
  notes.forEach((n) => log(n));

  const boxes = new Map(); // id -> [boxes per phase]
  const scales = new Map();
  for (const [id, h] of helpers) {
    const clip = h.clips?.[opts.clip] ?? null;
    const scale = id === `mannequin_${h.archetype}` ? 1 : clipScale(h.recipe, cfg) ?? 1;
    scales.set(id, clip ? scale : null);
    boxes.set(id, opts.phases.map((p) => posedBoxes(h.recipe, clip, clip ? p * clip.Length : 0, scale)));
  }

  const shots = planShots(opts);
  const cell = { width: opts.size, height: opts.size };
  const pictures = new Map();
  for (const id of opts.ids) {
    const all = boxes.get(id).flat();
    const views = Object.fromEntries(opts.views.map((v) => [v, viewFor(all, v)])); // one camera per view for all phases, so motion shows
    for (const shot of shots.filter((s) => s.id === id)) {
      const png = render(boxes.get(id)[opts.phases.indexOf(shot.phase)], views[shot.view], { width: cell.width, height: cell.height, background: DEFAULT_BACKGROUND, edges: opts.edges, textured: opts.textured });
      mkdirSync(resolve(shot.file, ".."), { recursive: true });
      writeFileSync(shot.file, png);
      pictures.set(shot.file, png);
    }
  }
  const columns = opts.phases.flatMap((p) => opts.views.map((v) => `${phaseText(p)} ${v}`));
  const rows = opts.ids.map((id) => {
    const h = helpers.get(id), s = scales.get(id);
    return `${id}  ${h.archetype}  ${s === null ? "rest pose (no clips)" : `${opts.clip} x${s.toFixed(2)}`}`;
  });
  const grid = opts.ids.map((id) => shots.filter((s) => s.id === id).map((s) => ({ png: pictures.get(s.file), label: "" })));
  const sheetPath = resolve(opts.out, "sheet.png");
  mkdirSync(resolve(opts.out), { recursive: true });
  writeFileSync(sheetPath, sheet(grid, cell, { columns, rows }));
  const ms = Date.now() - started;
  log(`${shots.length} pictures in ${shown(opts.out)}/ (${ms} ms)`);
  log(sheetPath);
  return { sheetPath, shots, ms };
}

if (process.argv[1]?.endsWith("art_preview.mjs")) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
