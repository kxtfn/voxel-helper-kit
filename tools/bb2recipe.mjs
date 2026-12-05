// Blockbench model -> block recipe, with every rule of the project checked on the way.
//   node tools/bb2recipe.mjs          convert every helper and every mannequin, write the recipes
//   node tools/bb2recipe.mjs --check  write nothing; exit 1 if a recipe on disk is out of date
//   node tools/bb2recipe.mjs --force  rebuild a .bbmodel from its .bbt even if it was edited in Blockbench
//
// Where things are comes from voxel.config.json: helpers in paths.helpers (one .bbt or .bbmodel each, plus an entry
// in paths.artJson), mannequins in paths.anims (<archetype>.bbmodel, recipe id mannequin_<archetype>), recipes go to
// paths.recipes/<id>.json.
//
// Before converting, every .bbt is turned into its .bbmodel (bbgen.mjs), so the text file is always the source.
// If somebody edited the .bbmodel in Blockbench in the meantime, bbgen stops and tells you how to keep the edit.
//
// Each recipe carries `hash`: a short hash of its geometry and colours. The GLB exporter puts the same hash into
// the atlas map and assets.json, so you can always tell whether an uploaded mesh still matches its recipe.
import { existsSync, readdirSync } from "node:fs";
import { basename } from "node:path";
import { readText, sha256, writeOrCheck } from "./files.mjs";
import { parseBB, SLOTS, TEX_KINDS } from "./bbmodel.mjs";
import { generateAll as generateModels } from "./bbgen.mjs";
import { configOf, budgetOf, limitsOf, requiredGroups, shown, command } from "./config.mjs";

export { budgetOf, limitsOf };
const HEX_RE = /^#[0-9A-F]{6}$/;

// ---- the hash of what a mesh is made of -------------------------------------------------------
// Grid, palette and groups (parent, pivot, blocks) as canonical JSON with sorted keys -> sha256 -> 16 hex digits.
// The id, archetype and clip don't count, and neither do file bytes: re-exporting the same blocks and colours
// gives the same hash, so an uploaded mesh stays valid as long as the model itself doesn't change.
const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
};
export function meshHash(recipe) {
  const groups = {};
  for (const [name, g] of Object.entries(recipe.groups ?? {})) groups[name] = { parent: g.parent, pivot: g.pivot, blocks: g.blocks ?? [] };
  return sha256(canonical({ grid: recipe.grid ?? 0.25, palette: recipe.palette ?? {}, groups })).slice(0, 16);
}

// ---- conversion ------------------------------------------------------------------------------
export function toRecipe(bb, { id, archetype, anim, kind = "helper", grid = 0.25 }) {
  const palette = {};
  for (const slot of SLOTS) if (bb.slots.has(slot)) palette[slot] = bb.slots.get(slot);
  const groups = {};
  for (const g of bb.groups.values()) {
    const out = {};
    if (g.parent) out.parent = g.parent;
    out.pivot = [...g.pivot];
    out.blocks = g.cubes.map((c) => {
      const b = { at: [...c.at], size: [...c.size], c: c.slot };
      if (c.tone) b.tone = c.tone;
      if (c.rgb) b.rgb = c.rgb;
      if (c.tags.tex) b.tex = c.tags.tex;
      if (c.tags.m) b.m = c.tags.m;
      if (c.tags.shape) b.shape = c.tags.shape;
      if (c.tags.flat) b.flat = c.tags.flat;
      if (c.tags.stud) b.stud = true;
      return b;
    });
    groups[g.name] = out;
  }
  const recipe = { schema: 1, id, kind };
  if (archetype) recipe.archetype = archetype;
  if (anim) recipe.anim = anim;
  recipe.grid = grid;
  recipe.palette = palette;
  recipe.groups = groups;
  return recipe;
}

// ---- validation ------------------------------------------------------------------------------
const lo = (b) => b.at;
const hi = (b) => b.at.map((v, i) => v + b.size[i]);
function overlaps(a, b) {
  const [al, ah, bl, bh] = [lo(a), hi(a), lo(b), hi(b)];
  return [0, 1, 2].every((i) => Math.min(ah[i], bh[i]) - Math.max(al[i], bl[i]) > 0);
}
// Two boxes touch when they share a piece of a face: they meet on one axis and overlap on the other two.
function touches(a, b) {
  const [al, ah, bl, bh] = [lo(a), hi(a), lo(b), hi(b)];
  for (let ax = 0; ax < 3; ax++) {
    if (ah[ax] !== bl[ax] && bh[ax] !== al[ax]) continue;
    const others = [0, 1, 2].filter((i) => i !== ax);
    if (others.every((i) => Math.min(ah[i], bh[i]) - Math.max(al[i], bl[i]) > 0)) return true;
  }
  return false;
}

// Returns { errors, warnings }. Errors stop the conversion; warnings are printed and let it through.
// opts.asym: extra groups that are allowed to be asymmetric (art.json "asym"); opts.cfg: the project config.
export function validateRecipe(recipe, rarity, opts = {}) {
  const cfg = configOf(opts.cfg);
  const errors = [];
  const warnings = [];
  const groupEntries = Object.entries(recipe.groups ?? {});
  const all = []; // { g, i, b }
  for (const [g, grp] of groupEntries) grp.blocks.forEach((b, i) => all.push({ g, i, b }));
  const solid = all.filter((e) => !e.b.flat);
  const tag = ({ g, i, b }) => `${g}[${i}] at ${JSON.stringify(b.at)}`;

  for (const e of all) {
    if (![...e.b.at, ...e.b.size].every(Number.isInteger)) errors.push(`${tag(e)}: coordinates and sizes must be integer`);
    if (e.b.size.some((s) => s < 1)) errors.push(`${tag(e)}: size must be at least 1`);
  }
  if (recipe.anim && cfg.workClips && !cfg.workClips.includes(recipe.anim)) errors.push(`anim "${recipe.anim}" is not one of ${cfg.workClips.join(", ")}`);

  // the groups this body type can't do without
  const have = new Set(groupEntries.map(([g]) => g));
  const arch = recipe.archetype;
  const required = arch === undefined ? [] : requiredGroups(arch, cfg);
  if (required === null) errors.push(`unknown archetype "${arch}" (known: ${Object.keys(cfg.archetypes).join(", ")})`);
  for (const need of required ?? []) {
    const options = Array.isArray(need) ? need : [need];
    if (!options.some((g) => have.has(g))) errors.push(`archetype ${arch} needs group ${options.join(" or ")}`);
  }

  // Palette, tones, own colours and textures. An own colour (rgb) names its class in `c`: any slot, even one that
  // is not in the palette.
  for (const e of all) {
    const { b } = e;
    if (b.rgb === undefined && !(b.c in recipe.palette)) errors.push(`${tag(e)}: slot "${b.c}" is not in the palette`);
    if (b.rgb !== undefined && !SLOTS.includes(b.c)) errors.push(`${tag(e)}: class "${b.c}" of an own colour is not a slot`);
    if (b.rgb !== undefined && !HEX_RE.test(b.rgb)) errors.push(`${tag(e)}: own colour "${b.rgb}" must look like #RRGGBB (upper case)`);
    if (b.tone !== undefined && b.tone !== 1 && b.tone !== -1) errors.push(`${tag(e)}: tone ${b.tone} is not -1 or 1`);
    if (b.tone !== undefined && b.rgb !== undefined) errors.push(`${tag(e)}: a block has a tone or an own colour, not both`);
    if (b.tex !== undefined && !TEX_KINDS.includes(b.tex)) errors.push(`${tag(e)}: texture "${b.tex}" is not one of ${TEX_KINDS.join(", ")}`);
  }

  // budgets
  const grid = recipe.grid ?? 0.25;
  const budget = budgetOf(rarity, grid, cfg);
  if (!cfg.budgets[grid]) {
    errors.push(`grid ${grid} has no budget table (grids: ${cfg.grids.join(", ")})`);
  } else if (!budget) {
    errors.push(`unknown rarity "${rarity}" (known: ${Object.keys(cfg.rarities).join(", ")})`);
  } else {
    const n = all.length;
    if (n > budget.blocks[1]) errors.push(`blocks ${n} > ${budget.blocks[1]} (${rarity})`);
    if (n < budget.blocks[0]) warnings.push(`blocks ${n} < ${budget.blocks[0]} (${rarity})`);
    const neon = all.filter((e) => e.b.m === "neon").length;
    if (neon > budget.neon) errors.push(`neon ${neon} > ${budget.neon} (${rarity})`);
    // Body colours are the slots of blocks without an own colour (a tone counts as its slot); some slots don't count.
    const free = new Set(cfg.uncountedSlots);
    const colors = new Set(all.filter((e) => e.b.rgb === undefined).map((e) => e.b.c).filter((c) => !free.has(c))).size;
    if (colors > budget.colors[1]) errors.push(`body colours ${colors} > ${budget.colors[1]} (${rarity})`);
    if (colors < budget.colors[0]) warnings.push(`body colours ${colors} < ${budget.colors[0]} (${rarity})`);
    const own = new Set(all.filter((e) => e.b.rgb !== undefined).map((e) => String(e.b.rgb).toUpperCase())).size;
    if (own > budget.own) errors.push(`own colours ${own} > ${budget.own} (${rarity})`);
  }

  // size, and standing on the ground
  if (all.length) {
    const minY = Math.min(...all.map((e) => lo(e.b)[1]));
    const maxY = Math.max(...all.map((e) => hi(e.b)[1]));
    const span = (ax) => Math.max(...all.map((e) => hi(e.b)[ax])) - Math.min(...all.map((e) => lo(e.b)[ax]));
    if (minY !== 0) errors.push(`lowest point y = ${minY}, must be y = 0`);
    const limits = limitsOf(rarity, grid, cfg);
    if (limits) {
      const { maxH, minH, maxBase } = limits;
      const height = maxY - minY;
      if (height > maxH) errors.push(`height ${height} > ${maxH}`);
      if (minH !== null && height < minH) warnings.push(`height ${height} < ${minH}`);
      for (const [name, ax] of [["x", 0], ["z", 2]]) {
        if (span(ax) > maxBase) errors.push(`base ${name} ${span(ax)} > ${maxBase}`);
      }
    }
  }

  // Blocks may not overlap (flat overlays sit inside their neighbour on purpose and are exempt).
  for (let a = 0; a < solid.length; a++) {
    for (let b = a + 1; b < solid.length; b++) {
      if (overlaps(solid[a].b, solid[b].b)) errors.push(`overlap: ${tag(solid[a])} and ${tag(solid[b])}`);
    }
  }

  // Nothing floats: every solid block shares a face with some other solid block. Joints split a model into
  // groups (legs touch the body of another group), so any block counts. Orbit satellites are meant to float.
  for (const e of solid) {
    if (e.g.startsWith("Orbit")) continue;
    if (!solid.some((o) => o !== e && touches(e.b, o.b))) errors.push(`floating: ${tag(e)} touches no other block`);
  }

  // Mirror symmetry in X is only a warning, one line per model with a count per group. The prop, the hat, the
  // satellites and whatever art.json lists in "asym" are allowed to be lopsided.
  const key = (at, size, b) => JSON.stringify([at, size, b.c, b.tone ?? 0, b.rgb ?? "", b.tex ?? "", b.m ?? "", b.shape ?? "", b.stud ?? false]);
  const keys = new Map();
  for (const e of solid) keys.set(key(e.b.at, e.b.size, e.b), (keys.get(key(e.b.at, e.b.size, e.b)) ?? 0) + 1);
  const exempt = new Set([...cfg.asymmetricGroups, ...(opts.asym ?? [])]);
  const lonely = new Map(); // group -> blocks without a mirror twin
  for (const e of solid) {
    if (exempt.has(e.g) || e.g.startsWith("Orbit")) continue;
    const mirrored = key([-(e.b.at[0] + e.b.size[0]), e.b.at[1], e.b.at[2]], e.b.size, e.b);
    if (!keys.has(mirrored)) lonely.set(e.g, (lonely.get(e.g) ?? 0) + 1);
  }
  if (lonely.size) {
    const list = [...lonely].map(([g, n]) => `${g} ${n}`).join(", ");
    warnings.push(`symmetry: blocks without a mirror in X: ${list} (art.json "asym": [groups] when on purpose)`);
  }
  return { errors, warnings };
}

// ---- roster and art.json ------------------------------------------------------------------------
// The roster is either { "helpers": [ ... ] } or a plain list; each entry has at least id and rarity.
export function rosterList(roster) {
  if (Array.isArray(roster)) return roster;
  if (Array.isArray(roster?.helpers)) return roster.helpers;
  return [];
}
export const rosterEntry = (roster, id) => rosterList(roster).find((h) => h.id === id) ?? null;

export function readRoster(cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  return existsSync(cfg.paths.roster) ? JSON.parse(readText(cfg.paths.roster)) : { helpers: [] };
}
export function readArtJson(cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  return existsSync(cfg.paths.artJson) ? JSON.parse(readText(cfg.paths.artJson)) : {};
}

// Which rarity a model is checked against: art.json "rarity" if set, else the roster's. Mannequins default to
// the config's mannequinRarity. null when nobody knows. bb2recipe, the preview and the brief all use this one rule.
export function rarityOf(id, artJson, roster, cfg) {
  const entry = artJson[id] ?? {};
  if (entry.rarity) return entry.rarity;
  if (/^mannequin_/.test(id)) return configOf(cfg).mannequinRarity;
  return rosterEntry(roster, id)?.rarity ?? null;
}

// ---- CLI -------------------------------------------------------------------------------------
function stable(value) {
  // keep number lists on one line: [x, y, z]
  const text = JSON.stringify(value, null, 2);
  return text.replace(/\[\s*(-?\d[\d.\s,-]*?)\s*\]/g, (_, n) => "[" + n.split(/\s*,\s*/).join(", ") + "]") + "\n";
}

const heightUnits = (recipe) => {
  const all = Object.values(recipe.groups).flatMap((g) => g.blocks);
  return all.length ? Math.max(...all.map((b) => b.at[1] + b.size[1])) - Math.min(...all.map((b) => b.at[1])) : 0;
};

// Every model the project has, as conversion jobs (no model files are read here).
export function jobsOf(cfg) {
  const errors = [];
  const jobs = [];
  const roster = readRoster(cfg);
  const artJson = readArtJson(cfg);
  const dir = cfg.paths.helpers;
  const ids = new Set();
  for (const f of existsSync(dir) ? readdirSync(dir).filter((n) => /\.(bbmodel|bbt)$/.test(n)) : []) ids.add(f.replace(/\.(bbmodel|bbt)$/, ""));
  for (const id of [...ids].sort()) {
    const entry = artJson[id];
    if (!entry) { errors.push(`${id}: no entry in ${shown(cfg.paths.artJson)}`); continue; }
    const rarity = rarityOf(id, artJson, roster, cfg);
    if (!rarity) { errors.push(`${id}: no rarity in ${shown(cfg.paths.artJson)} or in the roster ${shown(cfg.paths.roster)}`); continue; }
    jobs.push({ id, file: `${dir}/${id}.bbmodel`, archetype: entry.archetype, anim: entry.anim, rarity, grid: entry.grid ?? cfg.defaultGrid, asym: entry.asym });
  }
  // Mannequins: <anims>/<archetype>.bbmodel becomes the helper mannequin_<archetype>, always on mannequinGrid,
  // because its clips set the scale for everybody of that archetype.
  const animDir = cfg.paths.anims;
  for (const f of existsSync(animDir) ? readdirSync(animDir).filter((n) => n.endsWith(".bbmodel")).sort() : []) {
    const archetype = basename(f, ".bbmodel");
    const id = `mannequin_${archetype}`;
    const entry = artJson[id] ?? {};
    if (entry.archetype !== undefined && entry.archetype !== archetype) {
      errors.push(`${id}: art.json says archetype "${entry.archetype}", but the file is ${shown(`${animDir}/${f}`)}`);
      continue;
    }
    if (entry.grid !== undefined && entry.grid !== cfg.mannequinGrid) {
      errors.push(`${id}: a mannequin lives on grid ${cfg.mannequinGrid} (its clips set the scale for every helper), art.json says ${entry.grid}`);
      continue;
    }
    jobs.push({ id, file: `${animDir}/${f}`, archetype, anim: entry.anim, rarity: rarityOf(id, artJson, roster, cfg), grid: cfg.mannequinGrid, asym: entry.asym, mannequin: true });
  }
  return { jobs, errors };
}

// models: bbgen's output held in memory ({ path: text }); a .bbmodel listed there is read from it, not from disk.
// Without it, bbgen runs in memory first, so a helper that only has a .bbt converts too.
export function generate(cfgOrPath, models = null) {
  const cfg = configOf(cfgOrPath);
  const { jobs, errors } = jobsOf(cfg);
  if (models === null) {
    const made = generateModels(cfg);
    errors.push(...made.errors);
    models = made.files;
  }
  const files = {};
  const warnings = [];
  for (const job of jobs) {
    try {
      const text = models?.[job.file] ?? (existsSync(job.file) ? readText(job.file) : null);
      if (text === null) throw new Error(`${shown(job.file)} is missing`);
      const recipe = toRecipe(parseBB(JSON.parse(text)), job);
      recipe.hash = meshHash(recipe);
      const v = validateRecipe(recipe, job.rarity, { asym: job.asym, cfg });
      if (job.mannequin) {
        const want = cfg.archetypes[job.archetype]?.mannequinHeight;
        const height = heightUnits(recipe);
        if (want !== undefined && height !== want) v.errors.push(`the mannequin is ${height} units tall, but the config says archetypes.${job.archetype}.mannequinHeight = ${want}`);
      }
      v.errors.forEach((m) => errors.push(`${job.id}: ${m}`));
      v.warnings.forEach((m) => warnings.push(`${job.id}: ${m}`));
      if (!v.errors.length) files[`${cfg.paths.recipes}/${job.id}.json`] = stable(recipe);
    } catch (e) {
      errors.push(`${job.id}: ${e.message}`);
    }
  }
  return { errors, warnings, files };
}

export function main(argv, { cfg = configOf(), log = console.log, warn = console.warn } = {}) {
  const check = argv.includes("--check");
  const models = generateModels(cfg, { force: argv.includes("--force") });
  if (models.errors.length) throw new Error("bbgen errors:\n  " + models.errors.join("\n  "));
  const staleModels = writeOrCheck(models.files, check);
  if (check && staleModels.length) throw new Error(`Stale .bbmodel (run ${command("bbgen")}):\n  ` + staleModels.map(shown).join("\n  "));
  const { errors, warnings, files } = generate(cfg, models.files);
  warnings.forEach((w) => warn(`warning: ${w}`));
  if (errors.length) throw new Error("Recipe errors:\n  " + errors.join("\n  "));
  const differ = writeOrCheck(files, check);
  if (check) {
    if (differ.length) throw new Error(`Stale recipes (run ${command("bb2recipe")}):\n  ` + differ.map(shown).join("\n  "));
    log(`bb2recipe --check: ${Object.keys(files).length} recipes up to date`);
  } else {
    log(differ.length ? `written: ${differ.map(shown).join(", ")}` : `nothing changed (${Object.keys(files).length} recipes)`);
  }
}

if (process.argv[1]?.endsWith("bb2recipe.mjs")) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
