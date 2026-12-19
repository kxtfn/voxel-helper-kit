// A model as plain text (.bbt) <-> a Blockbench .bbmodel.
//   node tools/bbgen.mjs                            every .bbt of the project -> the .bbmodel next to it
//   node tools/bbgen.mjs --check                    write nothing; exit 1 if a .bbmodel is out of date
//   node tools/bbgen.mjs --from in.bbmodel out.bbt  the other way round: a Blockbench file -> text
//   node tools/bbgen.mjs --force                    also overwrite .bbmodel files edited in Blockbench (drops the edits)
//
// The .bbt files are found under paths.helpers and paths.anims of voxel.config.json (subfolders included).
//
// Edits made in Blockbench are never lost quietly. Every .bbmodel bbgen writes is stamped with "bbgen:<hash>" in
// model_identifier, the hash of the geometry it wrote (blocks, groups, joints, palette; clips don't count). Before
// overwriting a .bbmodel, bbgen looks at the geometry on disk: if it matches the .bbt, or still matches its stamp
// (so only the .bbt changed), the file is rewritten. Anything else means somebody moved blocks in Blockbench, and
// bbgen stops with the exact --from command that turns their edit back into text (or --force to throw it away).
// A .bbmodel without a stamp counts as edited unless its .bbt is newer.
//
// The output looks exactly like a file Blockbench 5.2 saves itself (same keys, same order, one line), so both
// Blockbench and our converters read it without noticing a difference. All uuids come from sha256 of the model id
// and a name, so the same text always gives the same bytes.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readText, sha256, writeOrCheck } from "./files.mjs";
import { encodePNG } from "./png.mjs";
import { SLOTS, TOP_GROUPS, EXTRA_GROUPS, MATERIALS, SHAPES, FLAT_FACES, TEX_KINDS, COLOUR_FORMS, parseBB, parseColour, colourField } from "./bbmodel.mjs";
import { toneHex } from "./colors.mjs";
import { configOf, command } from "./config.mjs";
import { FORMS, FORM_ARGS, expandForm } from "./geometry.mjs";
import { readPath } from "./sweep.mjs";

// Where a main group hangs when the .bbt doesn't say: the joint table of the rig (pose.mjs uses the same one).
// "Root" means the top level. If the model has no such parent, the group hangs on Body (or on nothing).
const DEFAULT_PARENT = {
  Legs: "Root", Body: "Root", Head: "Body", Hat: "Head", ArmL: "Body", ArmR: "Body", Prop: "ArmR", Extra: "Body",
};
export function defaultParent(name, has) {
  if (EXTRA_GROUPS.includes(name)) return "Extra";
  const want = DEFAULT_PARENT[name] ?? "Body";
  if (want === "Root") return null;
  if (want !== name && has(want)) return want;
  return name !== "Body" && has("Body") ? "Body" : null;
}

const ID_RE = /^[A-Za-z0-9_.-]+$/;
const INT_RE = /^-?\d+$/;
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const KEYWORDS = ["model", "palette", "group", "box", "boxm", "mirror", ...FORMS];

// ---- reading .bbt ----------------------------------------------------------------------------
// A comment is a '#' that starts the line or is followed by a space / the end of the line.
// '#2FA866' (a colour) and '#neon' (a tag) are not comments.
const stripComment = (line) => line.replace(/^#.*$|(?:^|\s)#(?:\s.*)?$/, "");

const swapSide = (name) => name.replace(/_(f|b)?([rl])$/, (_, fb = "", s) => `_${fb}${s === "r" ? "l" : "r"}`);
const swapGroupSide = (name) => name.replace(/(R|L)$/, (s) => (s === "R" ? "L" : "R"));

function parseTags(words, fail) {
  const tags = {};
  for (const raw of words) {
    const word = raw.startsWith("#") ? raw.slice(1) : raw;
    const [key, arg] = word.split(":");
    if (MATERIALS.includes(key) && arg === undefined && !tags.m) tags.m = key;
    else if (SHAPES.includes(key) && arg === undefined && !tags.shape) tags.shape = key;
    else if (key === "stud" && arg === undefined && !tags.stud) tags.stud = true;
    else if (key === "flat" && FLAT_FACES.includes(arg) && !tags.flat) tags.flat = arg;
    else if (key === "tex" && arg !== undefined && !TEX_KINDS.includes(arg)) fail(`unknown texture "${arg}" in "${raw}" (textures: ${TEX_KINDS.join(" ")})`);
    else if (key === "tex" && arg !== undefined && !tags.tex) tags.tex = arg;
    else fail(`unknown or repeated tag "${raw}" (tags: ${[...MATERIALS, ...SHAPES, "stud", "flat:<face>", "tex:<kind>"].join(" ")})`);
  }
  return tags;
}

function mirrorBlock(b, fail) {
  if (b.tags.shape === "wedge" || b.tags.shape === "corner") {
    fail(`block "${b.name}" is #${b.tags.shape}: a mirror copy would face the wrong way (model the other side by hand)`);
  }
  const tags = { ...b.tags };
  if (tags.flat === "left") tags.flat = "right";
  else if (tags.flat === "right") tags.flat = "left";
  return { ...b, ...(b.pick?{pick:{...b.pick,mirror:!b.pick.mirror}}:{}), name: swapSide(b.name), at: [0 - (b.at[0] + b.size[0]), b.at[1], b.at[2]], size: [...b.size], tags };
}

export function parseBBT(text, file = "<bbt>", trace) {
  let id = null;
  const palette = {};
  const groups = [];
  const byName = new Map();
  const lines = text.replace(/\r\n/g, "\n").split("\n");

  const blockNames = new Map();
  lines.forEach((rawLine, i) => {
    const words = stripComment(rawLine).trim().split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const lineNo = i + 1;
    const fail = (msg) => { throw new Error(`${file}:${lineNo}: ${msg}`); };
    const [kw, ...args] = words;
    const int = (s, what) => {
      if (!INT_RE.test(s)) fail(`${what} must be an integer, got "${s}"`);
      return Number(s) + 0;
    };
    const ints = (list, what) => list.map((s, k) => int(s, `${what}[${"xyz"[k]}]`));
    const need = (min, max, usage) => {
      if (args.length < min || args.length > max) fail(`${kw}: expected ${usage}`);
    };
    const groupOf = (name) => {
      const g = byName.get(name);
      if (!g) fail(`group "${name}" is not declared (declare it with a group line first)`);
      return g;
    };
    const addGroup = (name, pivot, parentSpec) => {
      if (!TOP_GROUPS.includes(name) && !EXTRA_GROUPS.includes(name)) {
        fail(`unknown group name "${name}" (allowed: ${TOP_GROUPS.join(", ")}; inside Extra: ${EXTRA_GROUPS.join(", ")})`);
      }
      if (byName.has(name)) fail(`group "${name}" is declared twice`);
      const g = { name, parent: null, parentSpec, pivot, blocks: [], line: lineNo };
      groups.push(g);
      byName.set(name, g);
      return g;
    };
    const addBlock = (g, block) => {
      if (!blockNames.has(g)) blockNames.set(g, new Set());
      const names = blockNames.get(g);
      if (names.has(block.name)) fail(`block name "${block.name}" is used twice in group ${g.name}`);
      names.add(block.name);
      g.blocks.push(block);
    };
    const readBox = () => {
      const [, name] = args;
      if (/[#\s]/.test(name)) fail(`bad block name "${name}"`);
      const at = ints(args.slice(2, 5), "at");
      const size = ints(args.slice(5, 8), "size");
      if (size.some((s) => s < 1)) fail(`size must be at least 1 on every axis, got ${size.join(" ")}`);
      const colour = parseColour(args[8]);
      if (!colour) fail(`bad colour "${args[8]}" (${COLOUR_FORMS}; slots: ${SLOTS.join(", ")})`);
      // a slot and its tones need the slot in the palette; an own colour only names its class
      if (!colour.rgb && !(colour.slot in palette)) fail(`slot "${colour.slot}" is not in the palette (${Object.keys(palette).join(", ") || "palette is empty"})`);
      return { name, at, size, ...colour, tags: parseTags(args.slice(9), fail), ...(trace?{pick:trace(id,lineNo)}:{}) };
    };

    if (FORMS.includes(kw)) {
      const fields=FORM_ARGS[kw]??[];
      need(9+fields.length,11+fields.length,"<Group> <name> x y z sx sy sz <slot> "+fields.join(" ")+" [tags]");
      const g = groupOf(args[0]);
      const params=Object.fromEntries(fields.map(k=>{
        const token=args.splice(9,1)[0];
        return [k,k==="path"?readPath(token,why=>fail(args[1]+": "+why)):int(token,args[1]+": "+k)];
      }));
      for (const part of expandForm(kw, readBox(), params, fail)) addBlock(g, part);
      return;
    }
    switch (kw) {
      case "model":
        need(1, 1, "model <id>");
        if (id !== null) fail("model is declared twice");
        if (!ID_RE.test(args[0])) fail(`bad model id "${args[0]}" (letters, digits, _ . -)`);
        id = args[0];
        break;
      case "palette":
        if (args.length === 0 || args.length % 2) fail("palette: expected pairs <slot> #RRGGBB");
        for (let k = 0; k < args.length; k += 2) {
          if (!SLOTS.includes(args[k])) fail(`"${args[k]}" is not a colour slot (${SLOTS.join(", ")})`);
          if (args[k] in palette) fail(`slot "${args[k]}" is set twice`);
          if (!HEX_RE.test(args[k + 1])) fail(`colour of "${args[k]}" must look like #RRGGBB, got "${args[k + 1]}"`);
          palette[args[k]] = args[k + 1].toUpperCase();
        }
        break;
      case "group": {
        need(4, 5, "group <Name> x y z [Parent|Root]");
        addGroup(args[0], ints(args.slice(1, 4), "joint"), args[4]);
        break;
      }
      case "box": {
        need(9, 12, "box <Group> <name> x y z sx sy sz <slot> [tags]");
        const g = groupOf(args[0]);
        addBlock(g, readBox());
        break;
      }
      case "boxm": {
        need(9, 12, "boxm <Group> <name> x y z sx sy sz <slot> [tags]");
        const g = groupOf(args[0]);
        const block = readBox();
        if (/_[lr]$/.test(block.name)) fail(`boxm name "${block.name}" must not end in _l / _r (the pair gets both)`);
        if (block.at[0] < 0 && block.at[0] + block.size[0] > 0) fail(`boxm "${block.name}" crosses x = 0: it would overlap its own mirror`);
        const right = { ...block, name: `${block.name}_r` };
        const left = mirrorBlock(right, fail);
        left.name = `${block.name}_l`;
        addBlock(g, right);
        addBlock(g, left);
        break;
      }
      case "mirror": {
        need(2, 2, "mirror <Source> <NewGroup>");
        const src = groupOf(args[0]);
        const g = addGroup(args[1], [0 - src.pivot[0], src.pivot[1], src.pivot[2]], src.parentSpec);
        for (const b of src.blocks) addBlock(g, mirrorBlock(b, fail));
        break;
      }
      default:
        fail(`unknown word "${kw}" (expected ${KEYWORDS.join(", ")})`);
    }
  });

  if (id === null) throw new Error(`${file}:1: no "model <id>" line`);

  // Extra is created on its own when a subgroup needs it
  const firstExtra = groups.findIndex((g) => EXTRA_GROUPS.includes(g.name) || g.parentSpec === "Extra");
  if (firstExtra >= 0 && !byName.has("Extra")) {
    const g = { name: "Extra", parent: null, parentSpec: undefined, pivot: [0, 0, 0], blocks: [], line: groups[firstExtra].line };
    groups.splice(firstExtra, 0, g);
    byName.set("Extra", g);
  }
  // parents
  for (const g of groups) {
    const fail = (msg) => { throw new Error(`${file}:${g.line}: group "${g.name}": ${msg}`); };
    const isExtraSub = EXTRA_GROUPS.includes(g.name);
    let parent;
    if (g.parentSpec === undefined) parent = defaultParent(g.name, (n) => byName.has(n));
    else if (g.parentSpec === "Root") parent = null;
    else parent = g.parentSpec;
    if (parent !== null) {
      if (!byName.has(parent)) fail(`parent "${parent}" is not declared`);
      if (parent === g.name) fail("cannot be its own parent");
      if (EXTRA_GROUPS.includes(parent)) fail(`nothing may sit inside "${parent}"`);
      if (parent === "Extra" && !isExtraSub) fail(`only ${EXTRA_GROUPS.join(", ")} may sit inside Extra`);
      if (parent !== "Extra" && isExtraSub) fail(`must sit inside Extra, not "${parent}"`);
    } else if (isExtraSub) {
      fail("must sit inside Extra");
    }
    g.parent = parent;
  }
  for (const g of groups) {
    for (let p = g.parent, n = 0; p !== null; p = byName.get(p).parent) {
      if (p === g.name || ++n > groups.length) throw new Error(`${file}:${g.line}: group "${g.name}": parents form a loop`);
    }
  }

  const ordered = {};
  for (const s of SLOTS) if (s in palette) ordered[s] = palette[s];
  return {
    id,
    palette: ordered,
    groups: groups.map(({ name, parent, pivot, blocks, line }) => ({ name, parent, pivot, blocks, line })),
  };
}

// ---- writing .bbmodel ------------------------------------------------------------------------
const uuidFrom = (key) => {
  const h = sha256(key);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

function slotTexture(modelId, name, hex, index) {
  const rgba = new Uint8Array(16 * 16 * 4);
  for (let p = 0; p < 256; p++) {
    rgba[p * 4] = parseInt(hex.slice(1, 3), 16);
    rgba[p * 4 + 1] = parseInt(hex.slice(3, 5), 16);
    rgba[p * 4 + 2] = parseInt(hex.slice(5, 7), 16);
    rgba[p * 4 + 3] = 255;
  }
  return {
    name, path: "", folder: "", namespace: "", id: String(index), group: "", scope: 0, width: 16, height: 16,
    uv_width: 16, uv_height: 16, particle: false, use_as_default: false, layers_enabled: false, sync_to_project: "",
    file_format: "png", render_mode: "default", render_sides: "auto", wrap_mode: "limited", pbr_channel: "color",
    fps: 7, force_translucent: false, frame_time: 1, frame_order_type: "loop", frame_order: "", frame_interpolate: false,
    visible: true, internal: true, saved: true, uuid: uuidFrom(`${modelId}:texture:${name}`),
    source: "data:image/png;base64," + encodePNG(16, 16, rgba).toString("base64"),
  };
}

const blockName = (b) => {
  const t = b.tags;
  return [b.name, t.m && `#${t.m}`, t.shape && `#${t.shape}`, t.stud && "#stud", t.flat && `#flat:${t.flat}`, t.tex && `#tex:${t.tex}`].filter(Boolean).join(" ");
};

function cubeElement(modelId, group, b, textureIndex) {
  const [sx, sy, sz] = b.size;
  const face = (w, h) => ({ uv: [0, 0, w, h], texture: textureIndex });
  const uuid = uuidFrom(`${modelId}:${group}/${b.name}`);
  return {
    name: blockName(b), box_uv: false, render_order: "default", locked: false, export: true, scope: 0,
    allow_mirror_modeling: true, from: [...b.at], to: b.at.map((v, i) => v + b.size[i]), autouv: 1,
    color: parseInt(uuid.slice(0, 2), 16) % 10, origin: [0, 0, 0],
    faces: { north: face(sx, sy), east: face(sz, sy), south: face(sx, sy), west: face(sz, sy), up: face(sx, sz), down: face(sx, sz) },
    type: "cube", uuid,
  };
}

function groupObject(modelId, g) {
  return {
    name: g.name, uuid: uuidFrom(`${modelId}:${g.name}`), export: true, locked: false, scope: 0, selected: false,
    visibility: true, _static: { properties: {}, temp_data: {} }, origin: [...g.pivot], rotation: [0, 0, 0], color: 0,
    children: [], reset: false, shade: true, mirror_uv: false, autouv: 0, isOpen: false, primary_selected: false,
  };
}

// Clips of `previous` move to the new file; every animator is re-addressed from the old group uuid to the new one.
function carryAnimations(previous, newUuidByName) {
  const oldName = new Map((previous.groups ?? []).map((g) => [g.uuid, g.name]));
  return JSON.parse(JSON.stringify(previous.animations ?? [])).map((anim) => {
    const animators = {};
    for (const [key, animator] of Object.entries(anim.animators ?? {})) {
      if (animator.type === "effect" || key === "effects") { animators[key] = animator; continue; }
      const name = oldName.get(key) ?? animator.name;
      const uuid = newUuidByName.get(name);
      if (!uuid) throw new Error(`animation "${anim.name}": the track of group "${name}" has no group in the model`);
      animators[uuid] = animator;
    }
    return { ...anim, animators };
  });
}

// Textures: every palette slot (in palette order), then one per tone / own colour the blocks use, in the order
// of first use; the name is the colour field (own colours with their class: prop#3E7CC7), the PNG its colour.
export function toBBModel(model, previous) {
  const slots = Object.keys(model.palette);
  const textures = slots.map((s, i) => slotTexture(model.id, s, model.palette[s], i));
  const textureOf = new Map(slots.map((s, i) => [s, i]));
  const textureFor = (g, b) => {
    const name = colourField(b);
    if (!textureOf.has(name)) {
      if (!b.rgb && !(b.slot in model.palette)) throw new Error(`group ${g.name}, block "${b.name}": slot "${b.slot}" is not in the palette`);
      textureOf.set(name, textures.length);
      textures.push(slotTexture(model.id, name, b.rgb ?? toneHex(model.palette[b.slot], b.tone), textures.length));
    }
    return textureOf.get(name);
  };
  const groupData = model.groups.map((g) => groupObject(model.id, g));
  const dataOf = new Map(model.groups.map((g, i) => [g.name, groupData[i]]));
  const elements = [];
  // outliner: sub-groups first, then the cubes, as Blockbench lists them
  const node = (g) => {
    const children = model.groups.filter((c) => c.parent === g.name).map(node);
    for (const b of g.blocks) {
      const el = cubeElement(model.id, g.name, b, textureFor(g, b));
      elements.push(el);
      children.push(el.uuid);
    }
    return { uuid: dataOf.get(g.name).uuid, isOpen: false, children };
  };
  const outliner = model.groups.filter((g) => g.parent === null).map(node);
  const uuidByName = new Map(model.groups.map((g) => [g.name, dataOf.get(g.name).uuid]));
  return {
    meta: { format_version: "5.0", model_format: "free", box_uv: false },
    name: model.id, model_identifier: "", visible_box: [1, 1, 0], variable_placeholders: "", multi_file_ruleset: "",
    variable_placeholder_buttons: [], timeline_setups: [], unhandled_root_fields: {}, ai_used: false, ai_agents: "",
    resolution: { width: 16, height: 16 },
    elements, groups: groupData, outliner,
    textures,
    animations: previous ? carryAnimations(previous, uuidByName) : [],
  };
}

// The geometry of a .bbmodel as the text bbgen --from makes of it, hashed (16 hex): blocks, groups, joints and the
// palette; the clips and Blockbench's own fields do not count. Throws when the model cannot be read as a helper.
export const geometryHash = (bb) => sha256(fromBBModel(bb)).slice(0, 16);
const STAMP = "bbgen:";
export const stampOf = (bb) => {
  const m = /^bbgen:([0-9a-f]{16})$/.exec(String(bb?.model_identifier ?? ""));
  return m ? m[1] : null;
};
// toBBModel with the stamp of its geometry in model_identifier
export function toStampedBBModel(model, previous) {
  const bb = toBBModel(model, previous);
  bb.model_identifier = STAMP + geometryHash(bb);
  return bb;
}

// Why `previous` (the .bbmodel on disk) must not be replaced by `fresh` (made from the .bbt): null when it may.
export function blockbenchEdit(previous, fresh, bbmodelPath, bbtPath) {
  let current = null;
  try { current = geometryHash(previous); } catch { /* not readable as a helper: edited */ }
  const want = stampOf(fresh);
  if (current !== null && current === want) return null; // the same blocks: only the stamp or clips change
  const stamp = stampOf(previous);
  if (stamp !== null && current === stamp) return null; // untouched since bbgen: the .bbt changed
  if (stamp === null && current !== null) {
    // no stamp (written before the rule): the newer file wins
    try { if (statSync(bbtPath).mtimeMs > statSync(bbmodelPath).mtimeMs) return null; } catch { /* missing: refuse */ }
  }
  return `${bbmodelPath}: edited in Blockbench since bbgen wrote it (its blocks differ from ${bbtPath}); `
    + `keep the edit: ${command("bbgen", `--from ${bbmodelPath} ${bbtPath}`)}, then run again; `
    + `drop it: ${command("bbgen", "--force")}`;
}

// ---- .bbmodel -> .bbt ------------------------------------------------------------------------
export function fromBBModel(bb) {
  const parsed = parseBB(bb);
  const id = String(bb.name ?? "model").replace(/\s+/g, "_");
  const out = [`model ${ID_RE.test(id) ? id : "model"}`];
  out.push("palette " + SLOTS.filter((s) => parsed.slots.has(s)).map((s) => `${s} ${parsed.slots.get(s)}`).join(" "));
  const has = (n) => parsed.groups.has(n);
  for (const g of parsed.groups.values()) {
    out.push("");
    const want = defaultParent(g.name, has);
    const parent = g.parent === want ? "" : ` ${g.parent ?? "Root"}`;
    out.push(`group ${g.name} ${g.pivot.join(" ")}${parent}`);
    const used = new Set();
    for (const c of g.cubes) {
      if (!c.name || /\s/.test(c.name)) throw new Error(`cube "${c.name || "(unnamed)"}" in group ${g.name}: a name for .bbt has no spaces and is not empty`);
      const tags = [c.tags.m, c.tags.shape, c.tags.stud && "stud", c.tags.flat && `flat:${c.tags.flat}`, c.tags.tex && `tex:${c.tags.tex}`].filter(Boolean);
      let name = c.name; // a name seen twice in one group (the probe has two "eye") gets _2, _3 ...
      for (let n = 2; used.has(name); n++) name = `${c.name}_${n}`;
      used.add(name);
      out.push(["box", g.name, name, ...c.at, ...c.size, colourField(c, { explicitClass: false }), ...tags].join(" "));
    }
  }
  return out.join("\n") + "\n";
}

// ---- files -----------------------------------------------------------------------------------
export const serialize = (bb) => JSON.stringify(bb);

function findBBT(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) findBBT(path, found);
    else if (e.name.endsWith(".bbt")) found.push(path);
  }
  return found;
}

// Every .bbt of the project -> { "<path>.bbmodel": text }. Clips already in the .bbmodel on disk are carried over.
// A .bbmodel that was edited in Blockbench is skipped with an error, unless opts.force.
export function generateAll(cfgOrPath, opts = {}) {
  const cfg = configOf(cfgOrPath);
  const files = {};
  const errors = [];
  const found = new Set([...findBBT(cfg.paths.helpers), ...findBBT(cfg.paths.anims)]);
  for (const path of [...found].sort()) {
    try {
      const out = path.replace(/\.bbt$/, ".bbmodel");
      let previous;
      if (existsSync(out)) previous = JSON.parse(readText(out));
      const fresh = toStampedBBModel(parseBBT(readText(path), path), previous);
      const edit = previous && !opts.force ? blockbenchEdit(previous, fresh, out, path) : null;
      if (edit) {
        errors.push(edit);
        continue;
      }
      files[out] = serialize(fresh);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { files, errors };
}

if (process.argv[1]?.endsWith("bbgen.mjs")) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === "--from") {
      if (args.length !== 3) throw new Error(`usage: ${command("bbgen", "--from <in.bbmodel> <out.bbt>")}`);
      writeFileSync(args[2], fromBBModel(JSON.parse(readFileSync(args[1], "utf8"))));
      console.log(`written: ${args[2]}`);
    } else {
      const check = args.includes("--check");
      const { files, errors } = generateAll(configOf(), { force: args.includes("--force") });
      if (errors.length) throw new Error(errors.join("\n  "));
      const differ = writeOrCheck(files, check);
      if (check) {
        if (differ.length) {
          console.error(`Stale .bbmodel (run ${command("bbgen")}):\n  ` + differ.join("\n  "));
          process.exit(1);
        }
        console.log(`bbgen --check: ${Object.keys(files).length} files up to date`);
      } else {
        console.log(differ.length ? `written: ${differ.join(", ")}` : "nothing changed");
      }
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
