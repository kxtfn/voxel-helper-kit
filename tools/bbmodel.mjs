// Reads Blockbench .bbmodel files and turns the JSON into groups of cubes, using the same axes as a block
// recipe. Blockbench's north is -Z, which is also the way a recipe faces, so no axis needs flipping.
// Anything that breaks the rules throws an Error that names the cube (or group, or texture) at fault.
//
// A cube's colour is the name of its texture, written the same way as the colour field in a .bbt:
//   "primary"              a palette slot
//   "primary+" / "primary-" the light / dark tone of that slot
//   "prop#3E7CC7"          a custom colour that belongs to the prop class ("#3E7CC7" on its own means prop too)
// The palette comes from the PNGs of the plain slot textures. Tones are computed from their slot (their PNG is
// only there so Blockbench shows something sensible). A custom colour is read from its name, and its PNG has
// to match that name.
import { readText } from "./files.mjs";
import { inflateSync } from "node:zlib";
import { TEX_KINDS } from "./textures.mjs";

export const SLOTS = ["primary", "secondary", "accent", "skin", "dark", "light", "prop", "glow"];
export const TOP_GROUPS = [
  "Legs", "Body", "Head", "Hat", "ArmL", "ArmR", "Prop", "Extra",
  "ForearmL", "ForearmR", "HandL", "HandR", "ThighL", "ThighR",
  "ShinL", "ShinR", "FootL", "FootR",
];
export const EXTRA_GROUPS = ["LegFL", "LegFR", "LegBL", "LegBR", "Tail", "Wings", "Orbit1", "Orbit2", "Orbit3"];
export const MATERIALS = ["neon", "ice", "metal"];
export const SHAPES = ["wedge", "corner", "cylinder"];
export const FLAT_FACES = ["front", "back", "left", "right", "top", "bottom"];
const FACES = ["north", "east", "south", "west", "up", "down"];
export { TEX_KINDS };
export const COLOUR_FORMS = "slot, slot+, slot-, #RRGGBB or slot#RRGGBB";

// Colour field -> { slot, tone?, rgb? }, or null if the text isn't a valid colour.
// For a custom colour, slot holds its class.
export function parseColour(field) {
  const text = String(field ?? "");
  let m = /^([a-z]+)([+-])?$/.exec(text);
  if (m) {
    if (!SLOTS.includes(m[1])) return null;
    const c = { slot: m[1] };
    if (m[2]) c.tone = m[2] === "+" ? 1 : -1;
    return c;
  }
  m = /^([a-z]+)?#([0-9A-Fa-f]{6})$/.exec(text);
  if (m) {
    if (m[1] !== undefined && !SLOTS.includes(m[1])) return null;
    return { slot: m[1] ?? "prop", rgb: "#" + m[2].toUpperCase() };
  }
  return null;
}

// { slot, tone?, rgb? } -> colour field. Texture names always spell out the class of a custom colour
// (prop#3E7CC7); the .bbt leaves the default class out (#3E7CC7).
export function colourField(c, { explicitClass = true } = {}) {
  if (c.rgb) return (explicitClass || c.slot !== "prop" ? c.slot : "") + c.rgb;
  return c.slot + (c.tone > 0 ? "+" : c.tone < 0 ? "-" : "");
}

export function readBB(path) {
  return parseBB(JSON.parse(readText(path)));
}

// Colour of the first pixel of a base64 PNG (8-bit RGB or RGBA). Slot textures are a single solid
// colour, and the first pixel of a PNG is never predicted from a neighbour, so it can be read as is.
function pngColor(dataUri, slot) {
  const comma = String(dataUri ?? "").indexOf(",");
  if (comma < 0) throw new Error(`texture "${slot}": no embedded image`);
  const png = Buffer.from(dataUri.slice(comma + 1), "base64");
  const depth = png[24], type = png[25];
  if (depth !== 8 || (type !== 2 && type !== 6)) throw new Error(`texture "${slot}": only 8-bit RGB/RGBA PNG is supported`);
  const idat = [];
  for (let o = 8; o < png.length;) {
    const len = png.readUInt32BE(o);
    if (png.toString("latin1", o + 4, o + 8) === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return "#" + [raw[1], raw[2], raw[3]].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function parseName(raw) {
  const parts = String(raw ?? "").split("#");
  const name = parts[0].trim();
  const tags = {};
  for (const tag of parts.slice(1).map((t) => t.trim())) {
    const [key, arg] = tag.split(":");
    if (MATERIALS.includes(key) && arg === undefined && !tags.m) tags.m = key;
    else if (SHAPES.includes(key) && arg === undefined && !tags.shape) tags.shape = key;
    else if (key === "stud" && arg === undefined) tags.stud = true;
    else if (key === "flat" && FLAT_FACES.includes(arg) && !tags.flat) tags.flat = arg;
    else if (key === "tex" && TEX_KINDS.includes(arg) && !tags.tex) tags.tex = arg;
    else throw new Error(`cube "${name}": unknown or repeated tag #${tag}${key === "tex" ? ` (textures: ${TEX_KINDS.join(", ")})` : ""}`);
  }
  return { name, tags };
}

const isInt = (n) => Number.isInteger(n);
const vec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number");

function readCube(el, textures, slots) {
  const { name, tags } = parseName(el.name);
  const label = name || "(unnamed)";
  if (el.type !== undefined && el.type !== "cube") throw new Error(`cube "${label}": element type "${el.type}" is not a cube`);
  if (el.rotation && el.rotation.some((v) => v !== 0)) throw new Error(`cube "${label}": rotation is not allowed (only groups rotate, in clips)`);
  if (!vec3(el.from) || !vec3(el.to)) throw new Error(`cube "${label}": from/to missing`);
  if (![...el.from, ...el.to].every(isInt)) throw new Error(`cube "${label}": coordinates must be integer, got from ${JSON.stringify(el.from)} to ${JSON.stringify(el.to)}`);
  const size = el.to.map((v, i) => v - el.from[i]);
  if (size.some((s) => s < 1)) throw new Error(`cube "${label}": size must be at least 1 on every axis, got ${JSON.stringify(size)}`);

  const used = new Set();
  for (const f of FACES) {
    const tex = el.faces?.[f]?.texture;
    if (tex === undefined || tex === null) throw new Error(`cube "${label}": face ${f} has no texture`);
    used.add(tex);
  }
  if (used.size !== 1) throw new Error(`cube "${label}": faces use different textures`);
  const texture = textures[[...used][0]];
  if (!texture) throw new Error(`cube "${label}": texture index ${[...used][0]} does not exist`);
  const colour = parseColour(texture.name);
  if (!colour) throw new Error(`cube "${label}": texture "${texture.name}" is not a colour slot (${SLOTS.join(", ")}) or a variant of one (${COLOUR_FORMS})`);
  if (!colour.rgb && !slots.has(colour.slot)) {
    throw new Error(`cube "${label}": texture "${texture.name}" needs the slot texture "${colour.slot}" (the palette colour its tone is made from)`);
  }
  if (colour.rgb) {
    const png = pngColor(texture.source, texture.name);
    if (png !== colour.rgb) throw new Error(`cube "${label}": texture "${texture.name}" is painted ${png}, its name says ${colour.rgb} (rename or repaint it)`);
  }
  return { name, at: [...el.from], size, ...colour, tags };
}

export function parseBB(json) {
  const textures = json.textures ?? [];
  const slots = new Map();
  for (const t of textures) if (SLOTS.includes(t.name) && !slots.has(t.name)) slots.set(t.name, pngColor(t.source, t.name));

  const elements = new Map((json.elements ?? []).map((e) => [e.uuid, e]));
  const groupData = new Map((json.groups ?? []).map((g) => [g.uuid, g]));
  const groupsByUuid = new Map((json.groups ?? []).map((g) => [g.uuid, g.name]));
  const groups = new Map();

  function walkGroup(node, parentName) {
    const data = groupData.get(node.uuid);
    if (!data) throw new Error(`outliner group ${node.uuid} is not in groups[]`);
    const name = data.name;
    // A main group may sit inside another main group (Head in Body, Prop in ArmR). Blockbench then moves it
    // along with its parent, just like a Motor6D chain does in Roblox, and the recipe records that parent.
    const allowed = parentName === null ? TOP_GROUPS
      : parentName === "Extra" ? EXTRA_GROUPS
      : TOP_GROUPS.includes(parentName) ? TOP_GROUPS : [];
    if (!allowed.includes(name)) {
      throw new Error(parentName === null
        ? `group "${name}": unknown group name (allowed: ${TOP_GROUPS.join(", ")})`
        : `group "${name}": not allowed inside "${parentName}"${parentName === "Extra" ? ` (allowed: ${EXTRA_GROUPS.join(", ")})` : ""}`);
    }
    if (groups.has(name)) throw new Error(`group "${name}": defined twice`);
    if (!vec3(data.origin) || !data.origin.every(isInt)) throw new Error(`group "${name}": origin must be integer, got ${JSON.stringify(data.origin)}`);
    const group = { name, parent: parentName, pivot: [...data.origin], cubes: [] };
    groups.set(name, group);
    for (const child of node.children ?? []) {
      if (typeof child === "string") {
        const el = elements.get(child);
        if (!el) throw new Error(`group "${name}": child ${child} is not in elements[]`);
        group.cubes.push(readCube(el, textures, slots));
      } else {
        walkGroup(child, name);
      }
    }
  }

  for (const node of json.outliner ?? []) {
    if (typeof node === "string") {
      const el = elements.get(node);
      throw new Error(`cube "${parseName(el?.name).name || node}": is not inside a group`);
    }
    walkGroup(node, null);
  }
  return { groups, slots, animations: json.animations ?? [], groupsByUuid };
}
