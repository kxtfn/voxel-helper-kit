// Detailed models: colour fields (tones and own colours), face textures, the brightness jitter, the 0.125 grid.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { HD, bbt, has, hdText, hdModel, hdRecipe, blockCount, probeRecipe, mannequinFile, tempProject, removeProject } from "./support.mjs";
import { parseBB, readBB } from "../tools/bbmodel.mjs";
import { toRecipe, validateRecipe, generate } from "../tools/bb2recipe.mjs";
import { parseBBT, toBBModel, fromBBModel } from "../tools/bbgen.mjs";
import { decodePNG } from "../tools/voxel_render.mjs";
import { posedBoxes } from "../tools/pose.mjs";
import { toneHex, jitter, blockColor, fnv1a32, buildVectors } from "../tools/colors.mjs";
import { texel, TEX_KINDS, texSeed } from "../tools/textures.mjs";

const SIMPLE = bbt("model t", "palette primary #2FA866 skin #F2C9A0 dark #2B2B33", "group Body 0 4 0", "box Body torso -4 4 -2 8 5 4 primary");
const throwsLine = (text, line, ...parts) =>
  assert.throws(() => parseBBT(text, "t.bbt"), (e) => e.message.startsWith(`t.bbt:${line}:`) && parts.every((p) => e.message.includes(p)),
    `expected t.bbt:${line}: with ${parts}`);
const throwsWith = (json, ...parts) =>
  assert.throws(() => parseBB(json), (e) => parts.every((p) => e.message.includes(p)), `expected an error with ${parts}`);
const COLOURED = bbt(
  "model t",
  "palette primary #8E949C skin #F2C9A0 dark #2B2B33",
  "group Body 0 4 0",
  "box Body a -4 4 -2 8 5 4 primary+ tex:felt",
  "box Body b -4 9 -2 8 1 4 primary-",
  "box Body c -1 6 -3 2 2 1 #3e7cc7 flat:front",
  "box Body d -3 7 -3 1 1 1 skin#EDA98E flat:front tex:skin",
  "box Body e -2 3 -2 4 1 4 primary metal tex:metal",
);

test("bbt: the colour field forms and the tex tag", () => {
  const blocks = parseBBT(COLOURED, "t").groups[0].blocks;
  assert.deepEqual(blocks.map(({ slot, tone, rgb }) => ({ slot, tone, rgb })), [
    { slot: "primary", tone: 1, rgb: undefined },
    { slot: "primary", tone: -1, rgb: undefined },
    { slot: "prop", tone: undefined, rgb: "#3E7CC7" },
    { slot: "skin", tone: undefined, rgb: "#EDA98E" },
    { slot: "primary", tone: undefined, rgb: undefined },
  ]);
  assert.ok(!("tone" in blocks[4]) && !("rgb" in blocks[4]), "a plain slot has no tone or rgb keys");
  assert.deepEqual(blocks[0].tags, { tex: "felt" });
  assert.deepEqual(blocks[3].tags, { flat: "front", tex: "skin" });
  assert.deepEqual(blocks[4].tags, { m: "metal", tex: "metal" });
  // a boxm pair keeps its colour on both sides
  const pair = parseBBT(bbt("model t", "palette primary #8E949C", "group Legs 0 0 0", "boxm Legs leg 1 0 0 2 2 2 #3E7CC7 tex:knit"), "t").groups[0].blocks;
  assert.deepEqual(pair.map((b) => [b.name, b.slot, b.rgb, b.tags.tex]), [["leg_r", "prop", "#3E7CC7", "knit"], ["leg_l", "prop", "#3E7CC7", "knit"]]);
});

test("bbt: wrong colour fields and textures name the line", () => {
  throwsLine(SIMPLE + "box Body x 0 0 0 1 1 1 primary++\n", 5, "primary++", "colour");
  throwsLine(SIMPLE + "box Body x 0 0 0 1 1 1 #12345\n", 5, "#12345");
  throwsLine(SIMPLE + "box Body x 0 0 0 1 1 1 banana#123456\n", 5, "banana#123456");
  throwsLine(SIMPLE + "box Body x 0 0 0 1 1 1 primary tex:silk\n", 5, "silk", "felt");
  throwsLine(SIMPLE + "box Body x 0 0 0 1 1 1 primary tex:felt tex:fur\n", 5, "tex:fur");
  throwsLine(SIMPLE + "box Body x 0 0 0 1 1 1 accent+\n", 5, 'slot "accent"', "palette");
  // an own colour only names its class, and the class doesn't have to be in the palette
  assert.equal(parseBBT(SIMPLE + "box Body x 0 0 0 1 1 1 glow#FFE58A\n", "t").groups[0].blocks[1].slot, "glow");
});

test("bbt -> bbmodel: one texture per colour variant, named by the field and painted its colour", () => {
  const out = toBBModel(parseBBT(COLOURED, "t"));
  assert.deepEqual(out.textures.map((t) => t.name), ["primary", "skin", "dark", "primary+", "primary-", "prop#3E7CC7", "skin#EDA98E"]);
  const named = (n) => out.textures.find((t) => t.name === n);
  const first = (t) => {
    const { rgba } = decodePNG(Buffer.from(t.source.split(",")[1], "base64"));
    return "#" + [rgba[0], rgba[1], rgba[2]].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
  };
  assert.equal(first(named("primary+")), toneHex("#8E949C", 1));
  assert.equal(first(named("primary-")), toneHex("#8E949C", -1));
  assert.equal(first(named("prop#3E7CC7")), "#3E7CC7");
  assert.equal(out.elements[0].name, "a #tex:felt");
  assert.equal(out.elements[3].name, "d #flat:front #tex:skin");
  const bb = parseBB(out);
  assert.deepEqual(bb.groups.get("Body").cubes.map((c) => [c.slot, c.tone, c.rgb, c.tags.tex]), [
    ["primary", 1, undefined, "felt"], ["primary", -1, undefined, undefined], ["prop", undefined, "#3E7CC7", undefined],
    ["skin", undefined, "#EDA98E", "skin"], ["primary", undefined, undefined, "metal"],
  ]);
  assert.deepEqual([...bb.slots.keys()], ["primary", "skin", "dark"], "the palette is only the plain slots");
});

test("bbmodel: wrong variant textures name the cube", () => {
  let j = toBBModel(parseBBT(COLOURED, "t"));
  j.textures[0].name = "spare"; // primary+ without primary
  throwsWith(j, 'cube "a"', '"primary"');
  j = toBBModel(parseBBT(COLOURED, "t"));
  j.textures.find((t) => t.name === "prop#3E7CC7").name = "prop#3E7CC8";
  throwsWith(j, 'cube "c"', "#3E7CC8", "painted");
  j = toBBModel(parseBBT(COLOURED, "t"));
  j.textures[3].name = "primary++";
  throwsWith(j, 'cube "a"', "primary++");
  j = toBBModel(parseBBT(COLOURED, "t"));
  j.elements[0].name = "a #tex:silk";
  throwsWith(j, "#tex:silk");
});

test("bbt -> bbmodel -> bbt keeps every field (the detailed sample and the colour sample)", () => {
  for (const [text, file] of [[hdText(), HD], [COLOURED, "t"]]) {
    const a = parseBBT(text, file);
    const back = fromBBModel(toBBModel(a));
    const b = parseBBT(back, "back");
    // groups come back in outliner order (Prop inside ArmR), so compare them by name
    const strip = (m) => ({ palette: m.palette, groups: Object.fromEntries(m.groups.map(({ name, parent, pivot, blocks }) => [name, { parent, pivot, blocks }])) });
    assert.deepEqual(strip(b), strip(a), file);
    assert.equal(fromBBModel(toBBModel(b)), back, "the printed text is stable");
  }
  const printed = fromBBModel(toBBModel(parseBBT(COLOURED, "t")));
  assert.ok(printed.includes("box Body c -1 6 -3 2 2 1 #3E7CC7 flat:front"), printed);
  assert.ok(printed.includes("box Body d -3 7 -3 1 1 1 skin#EDA98E flat:front tex:skin"), printed);
  assert.ok(printed.includes("box Body a -4 4 -2 8 5 4 primary+ tex:felt"), printed);
});

test("recipe: the detailed sample on grid 0.125 is a clean common helper; blocks carry tone, rgb, tex", () => {
  const r = hdRecipe();
  assert.equal(r.grid, 0.125);
  assert.deepEqual(validateRecipe(r, "common").errors, []);
  assert.ok(blockCount(r) >= 40 && blockCount(r) <= 80, `${blockCount(r)} blocks`);
  assert.deepEqual(Object.keys(r.palette), ["primary", "secondary", "accent", "skin", "dark", "light"]);
  assert.deepEqual(r.groups.Legs.blocks.find((b) => b.tone === 1 && b.tex === "felt"), { at: [1, 10, -6], size: [7, 2, 10], c: "primary", tone: 1, tex: "felt" });
  assert.deepEqual(r.groups.ArmR.blocks[2], { at: [8, 10, -3], size: [4, 3, 6], c: "prop", rgb: "#3E7CC7", tex: "knit" });
  assert.deepEqual(r.groups.Body.blocks.find((b) => b.m), { at: [6, 17, -8], size: [2, 2, 2], c: "light", m: "metal" });
  // the same blocks on the coarse grid are far over its budget and size
  const old = validateRecipe(hdRecipe(0.25), "common").errors;
  assert.ok(has(old, "blocks 73 > 24") && has(old, "height 40 > 20"), old.join("|"));
});

test("validate on grid 0.125: twice the units for the same studs; tones are not extra colours", () => {
  const flat = (y, extra = {}) => ({ at: [0, y, -6], size: [1, 1, 1], c: "dark", flat: "front", ...extra });
  let r = hdRecipe();
  for (let i = blockCount(r); i < 81; i++) r.groups.Head.blocks.push(flat(23));
  assert.ok(has(validateRecipe(r, "common").errors, "blocks 81 > 80"));
  assert.ok(!has(validateRecipe(r, "rare").errors, "blocks"), "rare allows 100");

  r = hdRecipe();
  r.groups.Head.blocks.push(flat(24, { c: "prop", rgb: "#123456" }));
  assert.ok(has(validateRecipe(r, "common").errors, "own colours 5 > 4"));
  assert.ok(!has(validateRecipe(r, "rare").errors, "own colours"));
  r.groups.Head.blocks.push(flat(25, { c: "skin", rgb: "#123456" })); // the same colour in another class: still 5
  assert.ok(has(validateRecipe(r, "common").errors, "own colours 5 > 4"));

  r = hdRecipe();
  r.groups.Hat.blocks.find((b) => b.at[1] === 39).size[1] = 2; // the ridge goes up to 41
  assert.ok(has(validateRecipe(r, "common").errors, "height 41 > 40"));
  assert.ok(!has(validateRecipe(hdRecipe(), "common").errors, "height"), "40 is allowed");
  assert.ok(!has(validateRecipe(r, "polar").errors, "height"), "the large size class allows 56");

  r = hdRecipe();
  r.groups.ArmR.blocks[0].size[0] = 5; // the sleeve makes the base 25 wide
  assert.ok(has(validateRecipe(r, "common").errors, "base x 25 > 24"));

  // tones and own colours don't add body colours: 3 slots (primary, secondary, accent)
  assert.ok(!has(validateRecipe(hdRecipe(), "common").warnings, "body colours"));
  r = hdRecipe();
  r.groups.Head.blocks.push(flat(24, { c: "glow", tone: -1 }));
  r.palette.glow = "#FFE58A";
  assert.ok(has(validateRecipe(r, "common").errors, "body colours 4 > 3"));

  r = hdRecipe();
  r.groups.Head.blocks.push(flat(24, { c: "prop", rgb: "#123456", tone: 1 }), flat(25, { tex: "silk" }), flat(26, { c: "accent", tone: 2 }));
  const e = validateRecipe(r, "common").errors;
  assert.ok(has(e, "not both") && has(e, '"silk"') && has(e, "tone 2"), e.join("|"));
  r = hdRecipe();
  r.grid = 0.5;
  assert.ok(has(validateRecipe(r, "common").errors, "grid 0.5"));
});

test("validate on grid 0.25: the mannequins and the probe use the coarse table", () => {
  for (const arch of ["biped", "critter", "object"]) {
    const r = toRecipe(readBB(mannequinFile(arch)), { id: `mannequin_${arch}`, archetype: arch });
    assert.equal(r.grid, 0.25);
    assert.deepEqual(validateRecipe(r, "common").errors, [], arch);
  }
  assert.deepEqual(validateRecipe(probeRecipe(), "common").errors, []);
  assert.ok(has(validateRecipe(probeRecipe(), "common").warnings, "blocks 6 < 14"));
});

test("bb2recipe: the art.json grid goes into the recipe; without it the config's defaultGrid", () => {
  const root = tempProject("grid", { "art/helpers/detail_sample.bbmodel": JSON.stringify(hdModel()) });
  const art = (entry) => writeArt(root, entry);
  try {
    art({ detail_sample: { archetype: "biped", anim: "Stamp", rarity: "common", grid: 0.125 } });
    const g = generate(root);
    assert.deepEqual(g.errors, []);
    const recipe = JSON.parse(g.files[Object.keys(g.files).find((p) => p.endsWith("detail_sample.json"))]);
    assert.equal(recipe.grid, 0.125);
    assert.deepEqual(recipe.groups.ArmR.blocks[3], { at: [9, 11, -6], size: [2, 2, 3], c: "prop", rgb: "#3E7CC7", tex: "knit" });
    art({ detail_sample: { archetype: "biped", anim: "Stamp", rarity: "common" } }); // the test rules default to 0.25: over budget
    assert.ok(has(generate(root).errors, "detail_sample: blocks 73 > 24"));
  } finally {
    removeProject(root);
  }
});

function writeArt(root, entry) {
  writeFileSync(`${root}/art/helpers/art.json`, JSON.stringify(entry));
}

// ---- colours ------------------------------------------------------------------------------------
test("colors: tones, the FNV-1a hash and the jitter", () => {
  assert.equal(fnv1a32(""), 2166136261);
  assert.equal(fnv1a32("a"), 0xe40c292c); // the published FNV-1a 32 test value
  assert.equal(toneHex("#000000", 1), "#383838"); // 255 * 0.22 = 56.1
  assert.equal(toneHex("#FFFFFF", -1), "#CCCCCC"); // 255 * 0.8 = 204
  assert.equal(toneHex("#8e949c", 0), "#8E949C");
  for (let i = 1; i <= 40; i++) {
    const j = jitter("Head", i);
    assert.ok(j >= 0.96 && j < 1.04, `jitter ${j}`);
  }
  assert.notEqual(jitter("Body", 1), jitter("Body", 2));
  const palette = { primary: "#8E949C", glow: "#FFE58A" };
  assert.equal(blockColor(palette, { c: "primary", m: "neon" }, "Body", 1), "#8E949C", "neon has no jitter");
  assert.equal(blockColor(palette, { c: "glow" }, "Body", 1), "#FFE58A", "glow has no jitter");
  assert.equal(blockColor(palette, { c: "glow", rgb: "#7FDBFF" }, "Body", 1), "#7FDBFF", "nor an own colour of class glow");
  assert.equal(blockColor(palette, { c: "primary", tone: 1, m: "neon" }, "Body", 1), toneHex("#8E949C", 1));
  const j = jitter("Body", 1);
  const scaled = (hex) => "#" + [1, 3, 5].map((i) => Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * j)).toString(16).padStart(2, "0")).join("").toUpperCase();
  assert.equal(blockColor(palette, { c: "primary", m: "metal" }, "Body", 1), scaled("#8E949C"), "metal gets the jitter");
  assert.equal(blockColor(palette, { c: "prop", rgb: "#3E7CC7" }, "Body", 1), scaled("#3E7CC7"), "an own colour needs no palette");
  assert.throws(() => blockColor(palette, { c: "accent" }, "Body", 3), /Body\[3\].*accent/);
});

test("colors: the control points for a port agree with the functions", () => {
  const v = buildVectors();
  assert.ok(v.Block.length >= 30, `${v.Block.length} block rows`);
  const body1 = v.Jitter.find((x) => x.Group === "Body" && x.Index === 1);
  assert.equal(jitter("Body", 1), body1.Value);
  assert.equal(fnv1a32("Body:1"), body1.Hash);
  for (const t of v.Tone) assert.equal(toneHex(t.Hex, t.Tone), t.Out, `${t.Hex} ${t.Tone}`);
  for (const b of v.Block) assert.equal(blockColor(v.Palette, b.Block, b.Group, b.Index), b.Out, JSON.stringify(b));
});

test("textures: deterministic, within 0.6..1.4, every kind its own pattern, texels follow the grid", () => {
  assert.deepEqual([...TEX_KINDS], ["felt", "fur", "knit", "cloth", "hair", "skin", "plastic", "metal", "wood", "snow"]);
  const half = [0.5, 0.375, 0.25];
  const points = [];
  for (let i = 0; i < 400; i++) {
    const a = ((i * 37) % 97) / 97, b = ((i * 61) % 89) / 89;
    points.push([[(a * 2 - 1) * half[0], (b * 2 - 1) * half[1], -half[2]], 2], [[(a * 2 - 1) * half[0], half[1], (b * 2 - 1) * half[2]], 1]);
  }
  const seed = texSeed("Body", 3);
  const values = {};
  for (const kind of TEX_KINDS) {
    values[kind] = points.map(([p, axis]) => texel(kind, p, half, axis, seed, 0.125));
    for (const m of values[kind]) assert.ok(m >= 0.6 && m <= 1.4, `${kind}: ${m}`);
    assert.deepEqual(points.map(([p, axis]) => texel(kind, p, half, axis, seed, 0.125)), values[kind], `${kind} is deterministic`);
    assert.ok(new Set(values[kind].map((m) => m.toFixed(4))).size > 3, `${kind} is not flat`);
  }
  for (let a = 0; a < TEX_KINDS.length; a++) for (let b = a + 1; b < TEX_KINDS.length; b++) {
    assert.notDeepEqual(values[TEX_KINDS[a]], values[TEX_KINDS[b]], `${TEX_KINDS[a]} vs ${TEX_KINDS[b]}`);
  }
  // one texel = grid / 4: points inside one texel share a value
  const inner = [0.01, 0.02, -half[2]];
  assert.equal(texel("felt", inner, half, 2, seed, 0.125), texel("felt", [0.03, 0.005, -half[2]], half, 2, seed, 0.125));
  assert.notEqual(texel("felt", inner, half, 2, seed, 0.125), texel("felt", inner, half, 2, seed + 1, 0.125), "the seed changes the pattern");
  assert.ok(texel("skin", [half[0] - 0.01, 0, -half[2]], half, 2, seed, 0.125) < 0.95, "the border of a face is a dark line");
  assert.throws(() => texel("silk", inner, half, 2, seed, 0.125), /silk/);
});

test("posed boxes carry blockColor of their block, the texture seed and the grid", () => {
  const fine = hdRecipe(0.125);
  const a = posedBoxes(fine, null, 0);
  const shaft = a.find((x) => x.group === "Legs" && x.tex === "felt");
  assert.equal(shaft.color, blockColor(fine.palette, fine.groups.Legs.blocks[4], "Legs", 5));
  assert.equal(shaft.seed, texSeed("Legs", 5));
  assert.equal(shaft.grid, 0.125);
  assert.equal(a.find((x) => x.material === "metal" && x.group === "Body").tex, undefined);
  const mitten = a.find((x) => x.group === "ArmR" && x.tex === "knit");
  assert.equal(mitten.color, blockColor(fine.palette, { c: "prop", rgb: "#3E7CC7" }, "ArmR", 3));
});
