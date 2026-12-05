// Reading Blockbench files (bbmodel.mjs) and turning them into checked recipes (bb2recipe.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { PROBE, RULES, probeJson, probeRecipe, has, tempProject, removeProject } from "./support.mjs";
import { parseBB } from "../tools/bbmodel.mjs";
import { toRecipe, validateRecipe, generate, meshHash, rarityOf } from "../tools/bb2recipe.mjs";
import { budgetOf, limitsOf, loadConfig, normalizeConfig } from "../tools/config.mjs";

const cube = (json, name) => json.elements.find((e) => e.name === name);
const throwsWith = (json, ...parts) =>
  assert.throws(() => parseBB(json), (e) => parts.every((p) => e.message.includes(p)), `expected an error with ${parts}`);

test("the probe becomes a recipe", () => {
  const r = probeRecipe();
  assert.equal(r.schema, 1);
  assert.equal(r.grid, 0.25);
  assert.equal(r.kind, "helper");
  assert.deepEqual(Object.keys(r.groups), ["Legs", "Body", "Head"]);
  assert.deepEqual(r.groups.Body.pivot, [0, 4, 0]);
  assert.equal(r.groups.Body.parent, undefined);
  assert.deepEqual(r.groups.Body.blocks[0], { at: [-4, 4, -2], size: [8, 5, 4], c: "primary" });
  const head = r.groups.Head.blocks;
  assert.deepEqual(head[0], { at: [-3, 9, -3], size: [6, 6, 6], c: "skin" });
  assert.deepEqual(head[1], { at: [-2, 12, -3], size: [1, 1, 1], c: "dark", flat: "front" });
  assert.equal(r.palette.primary, "#2FA866");
  assert.equal(Object.values(r.groups).reduce((n, g) => n + g.blocks.length, 0), 6);
});

test("parseBB gives group names by uuid and the raw animations", () => {
  const json = probeJson();
  const bb = parseBB(json);
  assert.equal(bb.groupsByUuid.get(json.groups[1].uuid), "Body");
  assert.equal(bb.animations, json.animations);
  assert.equal(bb.slots.get("skin"), "#F2C9A0");
});

test("parseBB refuses what a recipe can't hold, naming the cube or group", () => {
  let j = probeJson();
  cube(j, "torso").from = [-4.5, 4, -2];
  throwsWith(j, "torso", "integer");

  j = probeJson();
  cube(j, "torso").rotation = [0, 22.5, 0];
  throwsWith(j, "torso", "rotat");

  j = probeJson();
  cube(j, "torso").faces.north.texture = 1;
  throwsWith(j, "torso", "texture");

  j = probeJson();
  j.textures[0].name = "green";
  throwsWith(j, "green", "slot");

  j = probeJson();
  cube(j, "torso").name = "torso #neom";
  throwsWith(j, "#neom");

  j = probeJson();
  j.groups[1].origin = [0, 4.5, 0];
  throwsWith(j, "Body", "integer");
});

test("tags in cube names, and Extra subgroups", () => {
  const j = probeJson();
  cube(j, "torso").name = "torso #neon #cylinder #stud";
  const bb = parseBB(j);
  assert.deepEqual(bb.groups.get("Body").cubes[0].tags, { m: "neon", shape: "cylinder", stud: true });
  assert.equal(bb.groups.get("Body").cubes[0].name, "torso");

  // move one leg into Extra -> LegFL
  const j2 = probeJson();
  const extra = { ...j2.groups[0], name: "Extra", uuid: "e1", origin: [0, 0, 0] };
  const leg = { ...j2.groups[0], name: "LegFL", uuid: "e2", origin: [2, 4, 0] };
  j2.groups.push(extra, leg);
  j2.outliner.push({ uuid: "e1", children: [{ uuid: "e2", children: [cube(j2, "leg_l").uuid] }] });
  j2.outliner[0].children = [cube(j2, "leg_r").uuid];
  const r = toRecipe(parseBB(j2), { id: "probe", archetype: "spirit" });
  assert.equal(r.groups.LegFL.parent, "Extra");
  assert.deepEqual(r.groups.LegFL.pivot, [2, 4, 0]);
  assert.equal(r.groups.Extra.parent, undefined);
});

test("main groups may nest (Head in Body); Extra subgroups may not leave Extra", () => {
  const j = probeJson();
  const [, body, head] = j.outliner; // Legs, Body, Head
  body.children.push(head);
  j.outliner.splice(2, 1);
  const r = toRecipe(parseBB(j), { id: "probe", archetype: "spirit" });
  assert.equal(r.groups.Head.parent, "Body");
  assert.equal(r.groups.Body.parent, undefined);
  assert.deepEqual(r.groups.Head.pivot, [0, 9, 0]);

  const j2 = probeJson();
  j2.groups[2].name = "LegFL"; // a subgroup of Extra sitting inside Body
  j2.outliner[1].children.push(j2.outliner[2]);
  j2.outliner.splice(2, 1);
  throwsWith(j2, "LegFL", "not allowed inside");
});

// ---- validateRecipe -----------------------------------------------------------------------------
const groupsOf = (r) => Object.values(r.groups);

test("validate: the probe is clean as a common spirit", () => {
  const { errors, warnings } = validateRecipe(probeRecipe(), "common");
  assert.deepEqual(errors, []);
  assert.ok(has(warnings, "blocks 6 < 14"), warnings.join("|"));
});

test("validate: block and neon budgets", () => {
  let r = probeRecipe();
  // 19 extra 1x1x1 blocks stacked on top of the head -> 25 blocks
  for (let i = 0; i < 19; i++) r.groups.Head.blocks.push({ at: [-3 + (i % 6), 15 + Math.floor(i / 6), -3], size: [1, 1, 1], c: "skin" });
  assert.ok(has(validateRecipe(r, "common").errors, "blocks 25 > 24"));

  r = probeRecipe();
  r.groups.Body.blocks[0].m = "neon";
  assert.ok(has(validateRecipe(r, "common").errors, "neon 1 > 0"));
  assert.ok(!has(validateRecipe(r, "rare").errors, "neon"));
});

test("validate: the groups a body type needs, including a one-of rule", () => {
  const r = probeRecipe();
  r.archetype = "biped";
  const { errors } = validateRecipe(r, "common");
  assert.ok(has(errors, "Hat"));
  assert.ok(has(errors, "ArmL"));
  r.archetype = "object";
  assert.ok(has(validateRecipe(r, "common").errors, "needs group Prop or Hat"));
  r.archetype = "dragon";
  assert.ok(has(validateRecipe(r, "common").errors, 'unknown archetype "dragon"'));
});

test("validate: overlap, floating blocks, standing on the ground", () => {
  let r = probeRecipe();
  r.groups.Body.blocks.push({ at: [-1, 5, -1], size: [2, 2, 2], c: "primary" });
  assert.ok(has(validateRecipe(r, "common").errors, "overlap"));

  r = probeRecipe();
  r.groups.Head.blocks.push({ at: [10, 20, 0], size: [1, 1, 1], c: "skin" });
  assert.ok(has(validateRecipe(r, "common").errors, "floating"));

  r = probeRecipe();
  for (const g of groupsOf(r)) for (const b of g.blocks) b.at[1] += 1;
  assert.ok(has(validateRecipe(r, "common").errors, "y = 0"));
});

test("validate: height and base", () => {
  let r = probeRecipe();
  r.groups.Head.blocks[0].size[1] = 12; // top at 21
  assert.ok(has(validateRecipe(r, "common").errors, "height 21 > 20"));
  assert.ok(!has(validateRecipe(r, "polar").errors, "height"));

  r = probeRecipe();
  r.groups.Body.blocks[0].at[0] = -4;
  r.groups.Body.blocks[0].size[0] = 13; // x -4..9 -> 13 units
  assert.ok(has(validateRecipe(r, "common").errors, "base"));
});

test("validate: special categories borrow a tier, a size class and their own block ceiling", () => {
  let r = probeRecipe();
  r.grid = 0.125;
  r.groups.Body.blocks[0].m = "neon";
  r.groups.Legs.blocks[0].m = "neon";
  r.groups.Legs.blocks[1].m = "neon";
  assert.ok(has(validateRecipe(r, "reward").errors, "neon 3 > 2 (reward)"));
  assert.ok(!has(validateRecipe(r, "event").errors, "neon"));
  for (const c of ["reward", "event", "secret", "exclusive", "limited"]) assert.ok(!has(validateRecipe(probeRecipe(), c).errors, "unknown"), c);

  r = probeRecipe();
  r.grid = 0.125;
  for (let i = 0; i < 260; i++) r.groups.Body.blocks.push({ at: [-12 + (i % 20), 30 + Math.floor(i / 20), 20], size: [1, 1, 1], c: "primary" });
  assert.ok(has(validateRecipe(r, "eternal").errors, "> 250"));
  assert.ok(!has(validateRecipe(r, "limited").errors, "blocks"));

  // the "wide" size class: a 4x4 stud base, but the height of the small class
  r = probeRecipe();
  r.groups.Body.blocks[0].at[0] = -4;
  r.groups.Body.blocks[0].size[0] = 13;
  assert.ok(!has(validateRecipe(r, "reward").errors, "base"));
  r.groups.Head.blocks[0].size[1] = 12; // top at 21
  assert.ok(has(validateRecipe(r, "secret").errors, "height 21 > 20"));
  assert.ok(!has(validateRecipe(r, "exclusive").errors, "height"));
});

test("validate: palette, and symmetry is only a warning", () => {
  let r = probeRecipe();
  r.groups.Body.blocks[0].c = "accent";
  assert.ok(has(validateRecipe(r, "common").errors, "palette"));

  r = probeRecipe();
  r.groups.Legs.blocks.pop(); // one leg only
  const v = validateRecipe(r, "common");
  assert.ok(has(v.warnings, "symmetr"));
  assert.ok(!has(v.errors, "symmetr"));
});

test("validate: one symmetry line per model; Prop, Hat, Orbit and art.json asym are exempt", () => {
  const r = probeRecipe();
  r.groups.Legs.blocks.pop();
  r.groups.Body.blocks.push({ at: [5, 0, 0], size: [1, 1, 1], c: "primary" });
  const w = validateRecipe(r, "common").warnings.filter((m) => m.includes("symmetr"));
  assert.equal(w.length, 1, w.join("\n"));
  assert.match(w[0], /Legs 1/);
  assert.ok(!validateRecipe(r, "common", { asym: ["Legs", "Body"] }).warnings.some((m) => m.includes("symmetr")));
  assert.deepEqual(RULES.asymmetricGroups, ["Prop", "Hat"]);
});

test("validate: workClips limits the anim field, when the config has the list", () => {
  const r = probeRecipe();
  r.anim = "Dance";
  assert.ok(has(validateRecipe(r, "common").errors, 'anim "Dance"'));
  const open = { ...RULES, workClips: null };
  assert.ok(!has(validateRecipe(r, "common", { cfg: open }).errors, "anim"));
});

// ---- the config's rules -------------------------------------------------------------------------
test("config: budgets and size limits come from the config, sizes in studs turn into grid units", () => {
  assert.deepEqual(budgetOf("common", 0.125), { blocks: [40, 80], colors: [2, 3], own: 4, neon: 0 });
  assert.deepEqual(budgetOf("limited", 0.125).blocks, [150, 300]);
  assert.deepEqual(budgetOf("limited", 0.25).blocks, [56, 90], "the ceiling is per grid");
  assert.equal(budgetOf("nope", 0.125), null);
  assert.equal(budgetOf("common", 0.5), null);
  assert.deepEqual(limitsOf("common", 0.25), { maxH: 20, minH: 16, maxBase: 12 });
  assert.deepEqual(limitsOf("common", 0.125), { maxH: 40, minH: 32, maxBase: 24 });
  assert.deepEqual(limitsOf("polar", 0.125), { maxH: 56, minH: null, maxBase: 32 });
  assert.deepEqual(limitsOf("reward", 0.125), { maxH: 40, minH: 32, maxBase: 32 });
});

test("config: a broken config is refused with the field that is wrong", () => {
  const base = JSON.parse(readFileSync(new URL("./fixtures/rules.config.json", import.meta.url), "utf8"));
  const fails = (patch, part) => assert.throws(() => normalizeConfig({ ...base, ...patch }, ".", "x.json"), (e) => e.message.includes(part), part);
  fails({ archetypes: {} }, "archetypes is empty");
  fails({ budgets: { "0.125": [{ blocks: [1] }] } }, "budgets.0.125[0]");
  fails({ rarities: { common: { tier: 9, size: "small" } } }, "rarities.common.tier");
  fails({ rarities: { common: { tier: 0, size: "huge" } } }, '"huge" is not in sizes');
  fails({ clipFormat: "xml" }, "clipFormat");
  fails({ mannequinGrid: 0.5 }, "mannequinGrid 0.5");
  assert.throws(() => loadConfig("tests/fixtures/none"), /no voxel\.config\.json/);
});

// ---- bb2recipe over a whole project ---------------------------------------------------------------
test("bb2recipe: <anims>/<archetype>.bbmodel becomes the helper mannequin_<archetype>", () => {
  const root = tempProject("mannequin");
  try {
    copyFileSync(PROBE, `${root}/art/anims/spirit.bbmodel`);
    const art = (entry) => writeFileSync(`${root}/art/helpers/art.json`, JSON.stringify(entry));

    art({ mannequin_spirit: { anim: "Float" } });
    let g = generate(root);
    assert.deepEqual(g.errors, []);
    const out = Object.keys(g.files).find((p) => p.endsWith("out/recipes/mannequin_spirit.json"));
    assert.ok(out, Object.keys(g.files).join());
    const recipe = JSON.parse(g.files[out]);
    assert.equal(recipe.id, "mannequin_spirit");
    assert.equal(recipe.archetype, "spirit");
    assert.equal(recipe.anim, "Float");
    assert.equal(recipe.hash, meshHash(recipe));
    assert.ok(g.warnings.some((w) => w.startsWith("mannequin_spirit: blocks 6 < 14 (common)")), g.warnings.join("|"));

    art({}); // a mannequin needs no art.json entry
    assert.deepEqual(generate(root).errors, []);
    art({ mannequin_spirit: { archetype: "biped", anim: "Float" } });
    assert.ok(has(generate(root).errors, 'says archetype "biped"'));
    art({ mannequin_spirit: { grid: 0.125 } });
    assert.ok(has(generate(root).errors, "a mannequin lives on grid 0.25"));
  } finally {
    removeProject(root);
  }
});

test("bb2recipe: the example mannequins convert cleanly and match mannequinHeight", () => {
  const g = generate(RULES);
  assert.deepEqual(g.errors, []);
  for (const a of ["biped", "critter", "object"]) {
    const path = Object.keys(g.files).find((p) => p.endsWith(`/mannequin_${a}.json`));
    assert.ok(path, a);
    const r = JSON.parse(g.files[path]);
    assert.equal(r.archetype, a);
    const blocks = Object.values(r.groups).reduce((n, grp) => n + grp.blocks.length, 0);
    assert.ok(blocks >= 14 && blocks <= 24, `${a}: ${blocks} blocks`);
  }
  const wrong = { ...RULES, archetypes: { ...RULES.archetypes, biped: { ...RULES.archetypes.biped, mannequinHeight: 21 } } };
  assert.ok(has(generate(wrong).errors, "mannequin_biped: the mannequin is 20 units tall"));
});

test("bb2recipe: a helper needs an art.json entry and a rarity from art.json or the roster", () => {
  const root = tempProject("rarity", {
    "art/helpers/probe.bbmodel": readFileSync(PROBE, "utf8"),
    "art/helpers/art.json": JSON.stringify({ probe: { archetype: "spirit" } }),
  });
  try {
    assert.ok(has(generate(root).errors, "probe: no rarity"));
    writeFileSync(`${root}/roster.json`, JSON.stringify({ helpers: [{ id: "probe", rarity: "rare", look: "a test figure" }] }));
    let g = generate(root);
    assert.deepEqual(g.errors, []);
    assert.ok(has(g.warnings, "(rare)"));
    writeFileSync(`${root}/roster.json`, JSON.stringify([{ id: "probe", rarity: "epic" }])); // a plain list works too
    assert.ok(has(generate(root).warnings, "(epic)"));
    writeFileSync(`${root}/art/helpers/art.json`, JSON.stringify({}));
    assert.ok(has(generate(root).errors, "probe: no entry in"));
    assert.equal(rarityOf("probe", { probe: { rarity: "mythic" } }, [{ id: "probe", rarity: "epic" }], RULES), "mythic", "art.json wins");
    assert.equal(rarityOf("mannequin_x", {}, [], RULES), "common");
  } finally {
    removeProject(root);
  }
});

