// The brief: a plan in numbers that sits between the two lines of roster text and the .bbt.
//   node tools/art_brief.mjs <id…>            print the card: roster text, body type, clip, grid, budget, size
//                                             limits, required groups, mannequin height, neighbours, brief status
//   node tools/art_brief.mjs <id…> --new      also create the blank brief <briefs>/<id>.md (never overwrites one)
//   node tools/art_brief.mjs [<id…>] --check  compare each model with its brief (no ids: every brief); exit 1 on a miss
//
// A brief is Markdown with a small header between two "---" lines. The header is the part the tools check:
//   id: fox_flare
//   height: 44          # grid units, from the lowest point to the highest
//   width: 16           # span in X (left to right)
//   depth: 32           # span in Z (front to back)
//   blocks: 124         # number of blocks
//   palette: primary #F4F7FB secondary #C3D2E2 dark #23262E glow #9CFFE0
//   groups: Body Head Prop Tail LegFL LegFR LegBL LegBR
// An empty field is simply not checked. Tolerances: height ±10 %, width and depth ±15 %, blocks ±20 %. Palette slots
// must match exactly and groups are compared as sets (the automatic Extra group is ignored). The header itself is
// also held to the budget and size limits of the rarity, so a brief can't plan a model the converter would refuse.
// art_preview prints the same comparison for every model that has a brief.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { readText } from "./files.mjs";
import { SLOTS, EXTRA_GROUPS } from "./bbmodel.mjs";
import { budgetOf, limitsOf, rarityOf, readRoster, readArtJson, rosterEntry } from "./bb2recipe.mjs";
import { configOf, requiredGroups, describeRequired, shown, command } from "./config.mjs";

export const TOLERANCE = Object.freeze({ height: 0.1, width: 0.15, depth: 0.15, blocks: 0.2 });
const NUMBER_FIELDS = ["height", "width", "depth", "blocks"];
const FIELDS = ["id", ...NUMBER_FIELDS, "palette", "groups"];
const HEX = /^#[0-9A-Fa-f]{6}$/;

export const briefPath = (id, cfgOrPath) => `${configOf(cfgOrPath).paths.briefs}/${id}.md`;

// ---- the header ------------------------------------------------------------------------------
// Text -> { header, body }. Errors name the file and the line. A comment is " #" followed by a space or the end of
// the line, so "#F4F7FB" stays a colour.
export function parseBrief(text, path = "brief") {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0].trim() !== "---") throw new Error(`${path}:1: a brief starts with a header between two "---" lines`);
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) throw new Error(`${path}: no closing "---" of the header`);
  const header = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i].replace(/(^|\s)#(\s.*)?$/, "").trim();
    if (!line) continue;
    const m = /^([a-z]+)\s*:\s*(.*)$/.exec(line);
    if (!m) throw new Error(`${path}:${i + 1}: expected "field: value"`);
    const [, key, raw] = m;
    if (!FIELDS.includes(key)) throw new Error(`${path}:${i + 1}: unknown field "${key}" (fields: ${FIELDS.join(", ")})`);
    if (key in header) throw new Error(`${path}:${i + 1}: field "${key}" twice`);
    const value = raw.trim();
    if (!value) continue;
    if (NUMBER_FIELDS.includes(key)) {
      const n = Number(value);
      if (!Number.isInteger(n) || n <= 0) throw new Error(`${path}:${i + 1}: ${key} must be a positive integer (grid units)`);
      header[key] = n;
    } else if (key === "palette") {
      const words = value.split(/\s+/);
      if (words.length % 2) throw new Error(`${path}:${i + 1}: palette is pairs "slot #RRGGBB"`);
      header.palette = {};
      for (let j = 0; j < words.length; j += 2) {
        const [slot, hex] = [words[j], words[j + 1]];
        if (!SLOTS.includes(slot)) throw new Error(`${path}:${i + 1}: "${slot}" is not a slot (${SLOTS.join(", ")})`);
        if (!HEX.test(hex)) throw new Error(`${path}:${i + 1}: "${hex}" is not #RRGGBB`);
        header.palette[slot] = hex.toUpperCase();
      }
    } else if (key === "groups") {
      header.groups = value.split(/\s+/);
    } else {
      header.id = value;
    }
  }
  return { header, body: lines.slice(end + 1).join("\n") };
}

// ---- what a model actually is ----------------------------------------------------------------
export function measure(recipe) {
  const all = Object.values(recipe.groups ?? {}).flatMap((g) => g.blocks);
  const span = (ax) => all.length ? Math.max(...all.map((b) => b.at[ax] + b.size[ax])) - Math.min(...all.map((b) => b.at[ax])) : 0;
  return {
    height: span(1), width: span(0), depth: span(2), blocks: all.length,
    palette: Object.fromEntries(Object.entries(recipe.palette ?? {}).map(([k, v]) => [k, String(v).toUpperCase()])),
    groups: Object.keys(recipe.groups ?? {}),
  };
}

// The header against the rules of its rarity: { errors } for a plan the converter would refuse.
export function checkHeader(header, rarity, grid, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const errors = [];
  const limits = limitsOf(rarity, grid, cfg);
  const budget = budgetOf(rarity, grid, cfg);
  if (limits) {
    if (header.height > limits.maxH) errors.push(`height ${header.height} > ${limits.maxH} (${rarity})`);
    if (header.height && limits.minH !== null && header.height < limits.minH) errors.push(`height ${header.height} < ${limits.minH} (${rarity})`);
    for (const k of ["width", "depth"]) if (header[k] > limits.maxBase) errors.push(`${k} ${header[k]} > ${limits.maxBase} (${rarity})`);
  }
  if (budget && header.blocks) {
    if (header.blocks > budget.blocks[1]) errors.push(`blocks ${header.blocks} > ${budget.blocks[1]} (${rarity})`);
    if (header.blocks < budget.blocks[0]) errors.push(`blocks ${header.blocks} < ${budget.blocks[0]} (${rarity})`);
  }
  return { errors };
}

// The model against its brief: rows { field, plan, fact, ok }, only for the fields the header fills in.
export function checkBrief(header, recipe) {
  const fact = measure(recipe);
  const rows = [];
  for (const k of NUMBER_FIELDS) {
    if (header[k] === undefined) continue;
    const ok = Math.abs(fact[k] - header[k]) <= Math.max(1, Math.round(header[k] * TOLERANCE[k]));
    rows.push({ field: k, plan: header[k], fact: fact[k], ok });
  }
  if (header.palette) {
    const slots = [...new Set([...Object.keys(header.palette), ...Object.keys(fact.palette)])].sort();
    const differ = slots.filter((s) => header.palette[s] !== fact.palette[s]);
    rows.push({
      field: "palette", ok: differ.length === 0,
      plan: differ.map((s) => `${s} ${header.palette[s] ?? "—"}`).join(", ") || "ok",
      fact: differ.map((s) => `${s} ${fact.palette[s] ?? "—"}`).join(", ") || "ok",
    });
  }
  if (header.groups) {
    const want = new Set(header.groups.filter((g) => g !== "Extra"));
    const have = new Set(fact.groups.filter((g) => g !== "Extra"));
    const missing = [...want].filter((g) => !have.has(g));
    const extra = [...have].filter((g) => !want.has(g));
    rows.push({
      field: "groups", ok: !missing.length && !extra.length,
      plan: missing.length ? `missing ${missing.join(" ")}` : "ok", fact: extra.length ? `not planned ${extra.join(" ")}` : "ok",
    });
  }
  return rows;
}

export const formatRows = (rows) => rows.map((r) => `  ${r.ok ? "ok  " : "MISS"} ${r.field.padEnd(8)} plan ${r.plan}  fact ${r.fact}`);

// For art_preview: the comparison for one model, or nothing when it has no brief.
export function briefLines(id, recipe, cfgOrPath) {
  const path = briefPath(id, cfgOrPath);
  if (!existsSync(path)) return [];
  try {
    const rows = checkBrief(parseBrief(readText(path), path).header, recipe);
    const miss = rows.filter((r) => !r.ok);
    return miss.length ? [`brief ${id}: ${miss.length} of ${rows.length} off the plan`, ...formatRows(miss)] : [`brief ${id}: the model matches the plan (${rows.length} fields)`];
  } catch (e) {
    return [`brief ${id}: ${e.message}`];
  }
}

// ---- the card --------------------------------------------------------------------------------
// Neighbours: finished recipes of the same body type, grid and budget tier. Their sizes help you pick a scale and
// a silhouette that is not a copy.
function neighbours(id, archetype, rarity, grid, artJson, roster, cfg) {
  const dir = cfg.paths.recipes;
  if (!existsSync(dir)) return [];
  const level = budgetOf(rarity, grid, cfg);
  const out = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    const other = basename(f, ".json");
    if (other === id || other.startsWith("mannequin_")) continue;
    const recipe = JSON.parse(readText(`${dir}/${f}`));
    if (recipe.archetype !== archetype || (recipe.grid ?? 0.25) !== grid) continue;
    if (budgetOf(rarityOf(other, artJson, roster, cfg), grid, cfg) !== level) continue;
    out.push({ id: other, ...measure(recipe) });
  }
  return out;
}

// The card is in Russian, like the rest of the guide; field names in the roster stay English.
export function card(id, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const roster = readRoster(cfg);
  const artJson = readArtJson(cfg);
  const h = rosterEntry(roster, id);
  const art = artJson[id];
  const rarity = rarityOf(id, artJson, roster, cfg);
  const grid = art?.grid ?? cfg.defaultGrid;
  const archetype = art?.archetype;
  const lines = [];
  lines.push(`# ${id}${h?.name ? ` — ${h.name}` : ""}`);
  if (!h) lines.push(`! нет в ростере ${shown(cfg.paths.roster)} — сначала добавьте запись { "id": "${id}", "rarity": …, "look": …, "prop": …, "work": … }`);
  lines.push(`Редкость: ${rarity ?? "?"}`);
  if (art) lines.push(`Тип: ${archetype}${art.anim ? `, клип работы: ${art.anim}` : ""}, сетка ${grid} stud (1 ед. = ${grid} stud)`);
  else lines.push(`! нет записи в ${shown(cfg.paths.artJson)}: добавьте "${id}": { "archetype": "${Object.keys(cfg.archetypes).join("|")}", "grid": ${cfg.defaultGrid} }; ниже — сетка ${grid}`);
  if (h) {
    lines.push("");
    if (h.look) lines.push(`Вид: ${h.look}`);
    if (h.prop) lines.push(`Предмет: ${h.prop}`);
    if (h.work) lines.push(`Работа: ${h.work}`);
    if (h.notes) lines.push(`Заметки: ${h.notes}`);
  }
  const budget = rarity && budgetOf(rarity, grid, cfg);
  const limits = rarity && limitsOf(rarity, grid, cfg);
  lines.push("");
  if (budget) lines.push(`Бюджет: блоков ${budget.blocks[0]}–${budget.blocks[1]}, цветов тела ${budget.colors[0]}–${budget.colors[1]} (${cfg.uncountedSlots.join(", ")} не считаются), своих цветов ≤ ${budget.own}, неона ≤ ${budget.neon}`);
  else if (rarity) lines.push(`! редкости "${rarity}" нет в rarities конфига или сетки ${grid} нет в budgets`);
  if (limits) {
    const st = (u) => +(u * grid).toFixed(3);
    const range = limits.minH === null ? `≤ ${limits.maxH} ед. (≤ ${st(limits.maxH)} stud)` : `${limits.minH}–${limits.maxH} ед. (${st(limits.minH)}–${st(limits.maxH)} stud)`;
    lines.push(`Габариты: высота ${range}, основание ≤ ${limits.maxBase}×${limits.maxBase} ед. (${st(limits.maxBase)} stud)`);
  }
  const required = archetype && requiredGroups(archetype, cfg);
  if (required) lines.push(`Группы: обязательны ${describeRequired(required)}; подгруппы Extra: ${EXTRA_GROUPS.join(" ")}`);
  const mannequin = archetype && cfg.archetypes[archetype]?.mannequinHeight;
  if (mannequin) {
    const u = (mannequin * cfg.mannequinGrid) / grid;
    lines.push(`Манекен ${archetype}: рост ${u} ед. на этой сетке; клипы масштабируются по росту модели, суставы — как у манекена (${shown(`${cfg.paths.anims}/${archetype}.bbmodel`)})`);
  } else if (archetype) {
    lines.push(`У типа ${archetype} нет манекена: клипов нет, предпросмотр покажет только позу покоя`);
  }
  if (art && rarity && budget) {
    const near = neighbours(id, archetype, rarity, grid, artJson, roster, cfg);
    if (near.length) {
      lines.push("", `Соседи (${archetype}, тот же уровень бюджета) — силуэт не повторять:`);
      for (const n of near) lines.push(`  ${n.id.padEnd(28)} высота ${n.height}, ${n.width}×${n.depth}, блоков ${n.blocks}`);
    }
  }
  const path = briefPath(id, cfg);
  lines.push("", existsSync(path) ? `Бриф: ${shown(path)}` : `Брифа нет: ${command("art_brief", `${id} --new`)} создаст заготовку; заполнить по SKILL.md, раздел 13`);
  if (rarity && budget) {
    const header = existsSync(path) ? parseBrief(readText(path), path).header : {};
    const { errors } = checkHeader(header, rarity, grid, cfg);
    errors.forEach((e) => lines.push(`! заголовок брифа нарушает правила: ${e}`));
  }
  return lines.join("\n");
}

export function template(id, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const archetype = readArtJson(cfg)[id]?.archetype;
  const groups = (requiredGroups(archetype, cfg) ?? []).map((g) => (Array.isArray(g) ? g[0] : g));
  return `---
id: ${id}
height:      # ед. сетки, от земли до верха
width:       # размах по X
depth:       # размах по Z
blocks:
palette:     # слот #RRGGBB …
groups: ${groups.join(" ")}
---
<!-- Заполняется по SKILL.md, раздел 13 «Build brief». Карточка: ${command("art_brief", id)} -->

## Образ
<!-- одна фраза: кто это и чем запоминается; редкость задаёт планку -->

## Силуэт
<!-- 1–3 черты, которые читаются издалека, по важности; самая широкая и самая высокая часть с числами -->

## Пропорции
<!-- голова : тело : ноги в ед.; ширина плеч/груди против талии; где центр тяжести -->

## Группы и блоки
<!-- по группам: сустав (x y z), из чего состоит, сколько блоков; сумма = blocks -->

## Цвета и материалы
<!-- слот → что им красится; оттенки +/− (светлые только по верхним кромкам), свои цвета, neon/metal/ice, tex: -->

## Лицо
<!-- глаза, брови, рот, нос: flat:front, размеры; выражение -->

## Предмет и работа
<!-- предмет: где (Prop в ArmR / Hat …), размер против тела; что двигает клип работы, что должно быть свободно -->

## Не делать
<!-- ошибки, которых ждём именно здесь (таблица SKILL.md, раздел 7), и чем отличаться от соседей -->
`;
}

// ---- CLI -------------------------------------------------------------------------------------
export async function main(argv, { cfg = configOf(), log = console.log } = {}) {
  const ids = argv.filter((a) => !a.startsWith("--"));
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  for (const f of flags) if (!["--new", "--check"].includes(f)) throw new Error(`unknown flag ${f} (--new, --check)`);
  if (flags.has("--check")) {
    const dir = cfg.paths.briefs;
    const list = ids.length ? ids : (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".md")).map((n) => basename(n, ".md")).sort() : []);
    if (!list.length) { log(`no briefs in ${shown(dir)}`); return 0; }
    const { loadHelpers } = await import("./art_preview.mjs");
    const helpers = loadHelpers(list, cfg);
    const artJson = readArtJson(cfg);
    const roster = readRoster(cfg);
    let bad = 0;
    for (const id of list) {
      const path = briefPath(id, cfg);
      if (!existsSync(path)) { log(`${id}: no brief ${shown(path)}`); bad++; continue; }
      const { header } = parseBrief(readText(path), path);
      if (header.id && header.id !== id) { log(`${id}: the header says id "${header.id}"`); bad++; }
      const recipe = helpers.get(id).recipe;
      const rows = checkBrief(header, recipe);
      const { errors } = checkHeader(header, rarityOf(id, artJson, roster, cfg), recipe.grid ?? 0.25, cfg);
      const miss = rows.filter((r) => !r.ok).length + errors.length;
      log(`${id}: ${miss ? `${miss} off the plan` : "matches the plan"}`);
      formatRows(rows).forEach((l) => log(l));
      errors.forEach((e) => log(`  PLAN ${e}`));
      if (miss) bad++;
    }
    return bad ? 1 : 0;
  }
  if (!ids.length) throw new Error(`usage: ${command("art_brief", "<id…> [--new]")}  |  ${command("art_brief", "[<id…>] --check")}`);
  for (const id of ids) {
    if (flags.has("--new")) {
      const path = briefPath(id, cfg);
      if (existsSync(path)) log(`${shown(path)} already exists, left as is`);
      else {
        mkdirSync(cfg.paths.briefs, { recursive: true });
        writeFileSync(path, template(id, cfg));
        log(`written ${shown(path)}`);
      }
    }
    log(card(id, cfg));
    log("");
  }
  return 0;
}

if (process.argv[1]?.endsWith("art_brief.mjs")) {
  main(process.argv.slice(2)).then((code) => process.exit(code)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
