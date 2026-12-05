// The colour of one block in a recipe: slot tones, custom detail colours and a small per-block brightness
// jitter. The preview and the GLB export both use these functions, and a Roblox rig built from the same recipe
// should use the same numbers so all three match.
//   toneHex(hex, tone)                      -> "#RRGGBB"  tone +1: mix with white 0.22; -1: mix with black 0.20
//   jitter(group, index)                    -> number     1 + (h - 0.5) * 0.08, h = FNV-1a-32("<group>:<index>") / 2^32
//   blockColor(palette, block, group, index) -> "#RRGGBB" custom colour (block.rgb) or the slot's tone, then the jitter
//   node tools/colors.mjs --vectors <out.json>   writes test vectors for checking a port (see the bottom of the file)
//
// The exact arithmetic (if you port this, say to Luau, do the same steps in the same order):
//   mix:    c' = Math.round(c + (target - c) * k)  per channel (target 255 or 0), clamped to 0..255
//   jitter: index counts from 1 in the group's expanded block list (mirror copies included, the recipe's order)
//   block:  base = block.rgb or palette[block.c]; toned = toneHex(base, block.tone); without jitter when
//           block.m == "neon" or block.c == "glow"; else c' = Math.round(c * jitter) per channel, clamped
// FNV-1a-32 runs over the UTF-8 bytes of the text: offset 2166136261, prime 16777619, 32-bit wrap.
import { writeFileSync } from "node:fs";

export const TONE_LIGHT = 0.22;
export const TONE_DARK = 0.2;
export const JITTER = 0.08;
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;

export function fnv1a32(text) {
  let h = 2166136261;
  for (const byte of Buffer.from(String(text), "utf8")) h = Math.imul(h ^ byte, 16777619) >>> 0;
  return h >>> 0;
}

const channels = (hex) => {
  if (!HEX_RE.test(String(hex))) throw new Error(`bad colour "${hex}" (expected #RRGGBB)`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
};
const toHex = (rgb) => "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase();

export function toneHex(hex, tone) {
  const rgb = channels(hex);
  if (tone === undefined || tone === null || tone === 0) return toHex(rgb);
  if (tone !== 1 && tone !== -1) throw new Error(`bad tone ${tone} (expected -1, 0 or 1)`);
  const [target, k] = tone > 0 ? [255, TONE_LIGHT] : [0, TONE_DARK];
  return toHex(rgb.map((c) => c + (target - c) * k));
}

export function jitter(group, index) {
  const h = fnv1a32(`${group}:${index}`) / 4294967296;
  return 1 + (h - 0.5) * JITTER;
}

export const hasJitter = (block) => block.m !== "neon" && block.c !== "glow";

export function blockColor(palette, block, group, index) {
  const base = block.rgb ?? palette?.[block.c];
  if (!base) throw new Error(`${group}[${index}]: slot "${block.c}" is not in the palette`);
  const toned = toneHex(base, block.tone);
  if (!hasJitter(block)) return toned;
  const j = jitter(group, index);
  return toHex(channels(toned).map((c) => c * j));
}

// ---- test vectors for a port ----------------------------------------------------------------------
// If you re-implement the colours in your game (say in Luau), check your port against these numbers:
//   node tools/colors.mjs --vectors colors.vectors.json
export function buildVectors() {
  const palette = {
    primary: "#8E949C", secondary: "#D6332C", accent: "#F08A24", skin: "#F2C9A0",
    dark: "#2B2B33", light: "#F4F1EA", prop: "#9A5F35", glow: "#FFE58A",
  };
  const tones = [];
  for (const hex of ["#000000", "#FFFFFF", "#808080", ...Object.values(palette), "#3E7CC7"]) {
    for (const tone of [-1, 1]) tones.push({ Hex: hex, Tone: tone, Out: toneHex(hex, tone) });
  }
  const jitters = [];
  for (const group of ["Body", "Head", "Legs", "Hat", "ArmL", "ArmR", "Prop", "Extra", "Tail"]) {
    for (const index of [1, 2, 3, 7, 12, 40]) jitters.push({ Group: group, Index: index, Hash: fnv1a32(`${group}:${index}`), Value: jitter(group, index) });
  }
  const blocks = [];
  const add = (block, group, index) => blocks.push({ Block: block, Group: group, Index: index, Out: blockColor(palette, block, group, index) });
  const slots = ["primary", "secondary", "accent", "skin", "dark", "light", "prop"];
  slots.forEach((c, i) => {
    add({ c }, "Body", i + 1);
    add({ c, tone: 1 }, "Head", 2 * i + 3);
    add({ c, tone: -1 }, "Legs", 40 - i);
  });
  add({ c: "prop", rgb: "#3E7CC7" }, "ArmR", 3);
  add({ c: "prop", rgb: "#3E7CC7" }, "ArmL", 3);
  add({ c: "skin", rgb: "#EDA98E" }, "Head", 2);
  add({ c: "dark", rgb: "#3A2A22" }, "Head", 5);
  add({ c: "prop", rgb: "#F5C518" }, "Prop", 1);
  add({ c: "prop", rgb: "#FFFFFF" }, "Hat", 10);
  add({ c: "prop", rgb: "#000000" }, "Hat", 11);
  add({ c: "primary", m: "neon" }, "Body", 4);
  add({ c: "accent", tone: 1, m: "neon" }, "Hat", 6);
  add({ c: "glow" }, "Extra", 1);
  add({ c: "glow", tone: -1 }, "Orbit1", 2);
  add({ c: "glow", rgb: "#7FDBFF" }, "Orbit2", 1);
  add({ c: "light", m: "metal" }, "Body", 8);
  add({ c: "primary", m: "ice" }, "Tail", 20);
  add({ c: "secondary", tone: 1 }, "Wings", 33);
  return {
    _comment: "Made by voxel-helper-kit (colors.mjs --vectors). "
      + "Hash and Out are exact; compare Jitter.Value with a relative tolerance (1e-12): Rojo's JSON -> Luau conversion "
      + "may move a number by 1-2 ulp, while 1 + (Hash / 2^32 - 0.5) * 0.08 computed in Luau is exact.",
    Palette: palette,
    Tone: tones,
    Jitter: jitters,
    Block: blocks,
  };
}

export const vectorsText = () => JSON.stringify(buildVectors(), null, 2) + "\n";

if (process.argv[1]?.endsWith("colors.mjs")) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--vectors");
  if (i < 0 || !args[i + 1]) {
    console.error("usage: node tools/colors.mjs --vectors <out.json>");
    process.exit(1);
  }
  writeFileSync(args[i + 1], vectorsText());
  console.log(`written: ${args[i + 1]}`);
}
