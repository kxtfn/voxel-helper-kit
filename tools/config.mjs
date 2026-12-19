// Project settings: everything that belongs to your game rather than to the tools.
//
// The tools look for voxel.config.json in the current folder (or wherever VOXEL_CONFIG points: a folder or the
// file itself). Every path inside the config is relative to the folder the config lives in, so you can run the
// kit from anywhere: `node ../voxel-helper-kit/tools/bb2recipe.mjs` from your game's root works the same as
// running it inside the kit.
//
// The guide in docs/guide.ru.md has a field-by-field description; voxel.config.json at the root of the kit is a working example.
import { existsSync, statSync } from "node:fs";
import { readText } from "./files.mjs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CONFIG_NAME = "voxel.config.json";

const DEFAULT_PATHS = {
  catalog: "art/catalog.json",
  effects: "art/effects.json",
  roster: "roster.json",
  artJson: "art/helpers/art.json",
  helpers: "art/helpers",
  anims: "art/anims",
  briefs: "art/briefs",
  recipes: "out/recipes",
  clips: "out/anims",
  atlas: "out/atlas",
  export: "out/export",
  assets: "art/export/assets.json",
  preview: "out/preview",
};

const slash = (p) => p.replace(/\\/g, "/");

function fail(file, message) {
  throw new Error(`${file}: ${message}`);
}

// Checks the raw JSON and turns it into the object the tools use. Throws with the file name and the field.
export function normalizeConfig(raw, root = ".", file = CONFIG_NAME) {
  if (!raw || typeof raw !== "object") fail(file, "the config must be a JSON object");
  const rootPath = slash(root).replace(/\/$/, "") || ".";
  const paths = {};
  for (const [key, fallback] of Object.entries(DEFAULT_PATHS)) {
    const value = raw.paths?.[key] ?? fallback;
    if (typeof value !== "string" || !value) fail(file, `paths.${key} must be a non-empty string`);
    const rel = slash(value).replace(/^\.\//, "");
    paths[key] = rootPath === "." || /^([A-Za-z]:)?\//.test(rel) ? rel : `${rootPath}/${rel}`;
  }

  const archetypes = raw.archetypes ?? {};
  if (!Object.keys(archetypes).length) fail(file, "archetypes is empty (describe at least one body type)");
  for (const [name, a] of Object.entries(archetypes)) {
    if (!Array.isArray(a.required)) fail(file, `archetypes.${name}.required must be a list of groups`);
    if (a.mannequinHeight !== undefined && !(a.mannequinHeight > 0)) fail(file, `archetypes.${name}.mannequinHeight must be a positive number`);
  }

  const budgets = {};
  for (const [grid, tiers] of Object.entries(raw.budgets ?? {})) {
    const g = Number(grid);
    if (!(g > 0)) fail(file, `budgets: "${grid}" is not a grid size in studs`);
    if (!Array.isArray(tiers) || !tiers.length) fail(file, `budgets.${grid} must be a list of tiers`);
    tiers.forEach((t, i) => {
      const pair = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isInteger) && v[0] <= v[1];
      if (!pair(t.blocks) || !pair(t.colors) || !Number.isInteger(t.own) || !Number.isInteger(t.neon)) {
        fail(file, `budgets.${grid}[${i}] needs blocks [min, max], colors [min, max], own and neon (whole numbers)`);
      }
    });
    budgets[g] = tiers;
  }
  if (!Object.keys(budgets).length) fail(file, "budgets is empty (one table per grid size)");
  const grids = Object.keys(budgets).map(Number).sort((a, b) => a - b);
  const tierCount = Math.min(...Object.values(budgets).map((t) => t.length));

  const sizes = raw.sizes ?? {};
  for (const [name, s] of Object.entries(sizes)) {
    if (!(s.maxHeight > 0) || !(s.maxBase > 0)) fail(file, `sizes.${name} needs maxHeight and maxBase in studs`);
    if (s.minHeight !== undefined && s.minHeight !== null && !(s.minHeight > 0)) fail(file, `sizes.${name}.minHeight must be a positive number or null`);
  }

  const rarities = raw.rarities ?? {};
  if (!Object.keys(rarities).length) fail(file, "rarities is empty");
  for (const [name, r] of Object.entries(rarities)) {
    if (!Number.isInteger(r.tier) || r.tier < 0 || r.tier >= tierCount) fail(file, `rarities.${name}.tier must be 0..${tierCount - 1} (a row of every budget table)`);
    if (r.size !== undefined && !sizes[r.size]) fail(file, `rarities.${name}.size "${r.size}" is not in sizes`);
  }

  const mannequinRarity = raw.mannequinRarity ?? Object.keys(rarities)[0];
  if (!rarities[mannequinRarity]) fail(file, `mannequinRarity "${mannequinRarity}" is not in rarities`);
  const mannequinGrid = raw.mannequinGrid ?? 0.25;
  if (!budgets[mannequinGrid]) fail(file, `mannequinGrid ${mannequinGrid} has no budget table`);
  const defaultGrid = raw.defaultGrid ?? grids[0];
  if (!budgets[defaultGrid]) fail(file, `defaultGrid ${defaultGrid} has no budget table`);
  const clipFormat = raw.clipFormat ?? "luau";
  const unityUnitsPerStud = raw.targets?.unity?.unitsPerStud ?? 1;
  if (!Number.isFinite(unityUnitsPerStud) || unityUnitsPerStud <= 0)
    fail(file, "targets.unity.unitsPerStud must be a positive number");
  if (!["luau", "json"].includes(clipFormat)) fail(file, `clipFormat must be "luau" or "json"`);

  const edges = raw.edges ?? {mode:"sharp"};
  if(edges.repairOverlaps!==undefined&&typeof edges.repairOverlaps!=="boolean")
    fail(file,"edges.repairOverlaps must be boolean");
  const modes = ["sharp","micro","soft","custom"];
  if (!modes.includes(edges.mode)) fail(file,"edges.mode must be sharp, micro, soft or custom");
  for (const [key,n] of Object.entries({micro:edges.micro,custom:edges.custom})) {
    if (n===undefined && edges.mode!==key) continue;
    if (!Number.isFinite(n)||n<0||n>=1) fail(file,"edges."+key+" must be in [0,1)");
  }
  if (edges.assets!==undefined && (!edges.assets || Array.isArray(edges.assets) || typeof edges.assets!=="object"))
    fail(file,"edges.assets must be a dictionary");
  for (const [id,n] of Object.entries(edges.assets??{}))
    if (!Number.isFinite(n)||n<0||n>=1) fail(file,"edges.assets."+id+" must be in [0,1)");
  const materials=raw.materials??{};
  if(typeof materials!=="object"||Array.isArray(materials))fail(file,"materials must be a dictionary");
  for(const [id,m] of Object.entries(materials)){
    const bad=key=>fail(file,"materials."+id+": invalid "+key);
    if(!/^[a-z][a-z0-9_-]*$/.test(id)||typeof m?.title!=="string"||!m.title.trim())bad("name");
    for(const k of Object.keys(m))if(!["title","pattern","tint","mix","metal","rough","wear","detail","opacity"].includes(k))bad(k);
    if(m.opacity!==undefined&&(!Number.isFinite(m.opacity)||m.opacity<0||m.opacity>1))bad("opacity");
    if(!["brushed","leather","weave","wood","stone","polished"].includes(m.pattern))bad("pattern");
    if(typeof m.tint!=="string"||!/^#[0-9a-f]{6}$/i.test(m.tint))bad("tint");
    for(const k of ["mix","metal","rough","wear","detail"])
      if(!Number.isFinite(m[k])||m[k]<0||m[k]>1)bad(k);
  }
  const finishes = structuredClone(raw.finishes ?? {});
  for (const [id, slots] of Object.entries(finishes)) {
    if (!slots || typeof slots !== "object" || Array.isArray(slots)) fail(file, "bad finish " + id);
    for (const [slot, entry] of Object.entries(slots)) {
      if(entry?.material!==undefined){
        if(typeof entry.material!=="string"||!Object.hasOwn(materials,entry.material))
          fail(file,"finishes."+id+"."+slot+": unknown material "+entry.material);
        slots[slot]={...materials[entry.material],...entry};
      }
      const settings=slots[slot];
      for (const key of ["metal", "rough", "wear"]) {
        const n = settings?.[key];
        if (!Number.isFinite(n) || n < 0 || n > 1) fail(file, `finishes.${id}.${slot}.${key} must be in [0,1]`);
      }
      for (const key of ["detail", "bevel", "gradient", "occlusion", "chips", "scratches", "mix", "opacity"]) {
        const n=settings[key];
        if (n!==undefined && (!Number.isFinite(n) || n<0 || n>1 || (key==="bevel" && n===1)))
          fail(file, "finishes."+id+"."+slot+"."+key+" must be "+(key==="bevel"?"in [0,1)":"in [0,1]"));
      }
      if (settings.mask !== undefined && !["r", "g", "b"].includes(settings.mask))
        fail(file, `finishes.${id}.${slot}.mask must be r, g or b`);
    }
  }
  return Object.freeze({
    edges, finishes, materials,
    generation: raw.generation ?? {},
    root: rootPath,
    file: slash(file),
    paths: Object.freeze(paths),
    archetypes,
    budgets,
    grids,
    sizes,
    rarities,
    mannequinRarity,
    mannequinGrid,
    defaultGrid,
    clipFormat,
    unityUnitsPerStud,
    workClips: raw.workClips ?? null,
    asymmetricGroups: raw.asymmetricGroups ?? ["Prop", "Hat"],
    uncountedSlots: raw.uncountedSlots ?? ["skin", "dark", "light"],
  });
}

// Reads voxel.config.json from a folder or a file path. Without an argument: VOXEL_CONFIG, then the current folder.
export function loadConfig(where = process.env.VOXEL_CONFIG || ".") {
  let file = slash(where);
  if (!file.endsWith(".json")) file = `${file.replace(/\/$/, "")}/${CONFIG_NAME}`;
  if (!existsSync(file)) {
    throw new Error(`no ${CONFIG_NAME} in ${resolve(dirname(file))}: copy the one from voxel-helper-kit and adjust it, `
      + `or point VOXEL_CONFIG at yours`);
  }
  if (!statSync(file).isFile()) throw new Error(`${file} is not a file`);
  let raw;
  try {
    raw = JSON.parse(readText(file));
  } catch (e) {
    throw new Error(`${file}: not valid JSON (${e.message})`);
  }
  return normalizeConfig(raw, dirname(file), file);
}

// One config per process unless someone hands in their own (tests do).
let current = null;
export function getConfig() {
  current ??= loadConfig();
  return current;
}
export function setConfig(cfg) {
  current = cfg;
}

// A config, whatever the caller passed: a config object, a folder / file path, or nothing.
export function configOf(x) {
  if (x && typeof x === "object") return x;
  if (typeof x === "string") return loadConfig(x);
  return getConfig();
}

// A path for messages: relative to the current folder when that is shorter.
export function shown(path) {
  const rel = slash(relative(process.cwd(), path));
  return rel && !rel.startsWith("../../") ? rel : slash(path);
}

// How to call one of the kit's scripts from the current folder, for hints in error messages.
const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));
export function command(script, args = "") {
  const rel = slash(relative(process.cwd(), resolve(TOOLS_DIR, `${script}.mjs`))) || `${script}.mjs`;
  return `node ${rel}${args ? ` ${args}` : ""}`;
}

// ---- rules that come from the config -------------------------------------------------------------

// The budget row of a rarity on a grid: { blocks: [min, max], colors: [min, max], own, neon }, or null when the
// rarity or the grid is unknown. A rarity may raise its block ceiling per grid (maxBlocks).
export function budgetOf(rarity, grid, cfg = getConfig()) {
  const table = cfg.budgets[grid];
  const r = cfg.rarities[rarity];
  if (!table || !r) return null;
  const row = table[r.tier];
  const max = r.maxBlocks?.[String(grid)];
  return max ? { ...row, blocks: [row.blocks[0], max] } : row;
}

// Size limits of a rarity in units of the grid: { maxH, minH (null when there is no floor), maxBase }, or null.
// The config keeps them in studs, so a finer grid simply gets more units for the same size.
export function limitsOf(rarity, grid, cfg = getConfig()) {
  const r = cfg.rarities[rarity];
  if (!cfg.budgets[grid] || !r || !r.size) return null;
  const s = cfg.sizes[r.size];
  const units = (studs) => Math.round((studs / grid) * 1e6) / 1e6;
  return { maxH: units(s.maxHeight), minH: s.minHeight ? units(s.minHeight) : null, maxBase: units(s.maxBase) };
}

// The groups an archetype must have. An entry that is a list means "one of these".
export function requiredGroups(archetype, cfg = getConfig()) {
  return cfg.archetypes[archetype]?.required ?? null;
}

export const describeRequired = (list) => list.map((g) => (Array.isArray(g) ? `(${g.join(" or ")})` : g)).join(", ");
