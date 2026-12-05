// .bbt text <-> Blockbench .bbmodel (bbgen.mjs), and keeping Blockbench edits safe.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, utimesSync, copyFileSync } from "node:fs";
import { PROBE, PROBE_BBT, FOX_BBT, readJson, probeJson, bbt, mannequinFile, tempProject, foxProject, removeProject, runIn } from "./support.mjs";
import { parseBB } from "../tools/bbmodel.mjs";
import { toRecipe } from "../tools/bb2recipe.mjs";
import { parseBBT, toBBModel, fromBBModel, geometryHash, stampOf, generateAll } from "../tools/bbgen.mjs";
import { encodePNG } from "../tools/png.mjs";

const MANNEQUINS = ["biped", "critter", "object"].map(mannequinFile);
const recipeOf = (json) => toRecipe(parseBB(json), { id: "x", archetype: "spirit" });
const SIMPLE = bbt(
  "model t",
  "palette primary #2FA866 skin #F2C9A0 dark #2B2B33",
  "group Body 0 4 0",
  "box Body torso -4 4 -2 8 5 4 primary",
);
const throwsLine = (text, line, ...parts) =>
  assert.throws(() => parseBBT(text, "t.bbt"), (e) => e.message.startsWith(`t.bbt:${line}:`) && parts.every((p) => e.message.includes(p)),
    `expected t.bbt:${line}: with ${parts}`);

test("the probe and the three mannequins survive .bbmodel -> .bbt -> .bbmodel (blocks, groups, joints, palette, clips)", () => {
  for (const path of [PROBE, ...MANNEQUINS]) {
    const bb = readJson(path);
    const back = toBBModel(parseBBT(fromBBModel(bb), path), bb);
    assert.deepEqual(recipeOf(back), recipeOf(bb), path);
    // the same animations, with their tracks moved to the new group uuids
    const names = (json) => new Map(json.groups.map((g) => [g.uuid, g.name]));
    const before = names(bb), after = names(back);
    assert.equal(back.animations.length, bb.animations.length, path);
    bb.animations.forEach((a, i) => {
      const b = back.animations[i];
      assert.deepEqual(Object.keys(b.animators).map((k) => after.get(k) ?? k), Object.keys(a.animators).map((k) => before.get(k) ?? k));
      const strip = (anim, nm) => JSON.stringify({ ...anim, animators: Object.fromEntries(Object.entries(anim.animators).map(([k, v]) => [nm.get(k) ?? k, v])) });
      assert.equal(strip(b, after), strip(a, before), `${path} clip ${a.name}`);
    });
  }
});

test("probe.bbt is exactly what --from prints for probe.bbmodel", () => {
  assert.equal(readFileSync(PROBE_BBT, "utf8").replace(/\r\n/g, "\n"), fromBBModel(probeJson()));
});

test("toBBModel is deterministic and every uuid is unique", () => {
  const m = () => parseBBT(fromBBModel(readJson(mannequinFile("critter"))), "c");
  assert.equal(JSON.stringify(toBBModel(m())), JSON.stringify(toBBModel(m())));
  const a = toBBModel(m());
  assert.ok(a.groups.every((g) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(g.uuid)));
  assert.equal(new Set([...a.groups, ...a.elements, ...a.textures].map((x) => x.uuid)).size, a.groups.length + a.elements.length + a.textures.length);
});

test("the output has the keys of a file Blockbench saved, in the same order", () => {
  const ref = probeJson();
  const out = toBBModel(parseBBT(SIMPLE, "t"));
  assert.deepEqual(Object.keys(out), Object.keys(ref));
  assert.deepEqual(out.meta, ref.meta);
  assert.deepEqual(Object.keys(out.elements[0]), Object.keys(ref.elements[0]));
  assert.deepEqual(Object.keys(out.elements[0].faces), Object.keys(ref.elements[0].faces));
  assert.deepEqual(Object.keys(out.elements[0].faces.up), ["uv", "texture"]);
  assert.deepEqual(Object.keys(out.groups[0]), Object.keys(ref.groups[0]));
  assert.deepEqual(Object.keys(out.textures[0]), Object.keys(ref.textures[0]));
  assert.deepEqual(Object.keys(out.outliner[0]), Object.keys(ref.outliner[0]));
  assert.equal(out.elements[0].box_uv, false);
  assert.deepEqual(out.elements[0].faces.east.uv, [0, 0, 4, 5]); // size z by size y
  assert.deepEqual(out.elements[0].faces.up.uv, [0, 0, 8, 4]);
  assert.deepEqual(out.elements[0].to, [4, 9, 2]);
  assert.deepEqual(out.resolution, { width: 16, height: 16 });
  assert.equal(out.ai_used, false, "a script wrote it, not an AI");
});

test("a slot's colour is the first pixel of its PNG", () => {
  const out = toBBModel(parseBBT(SIMPLE, "t"));
  const bb = parseBB(out);
  assert.equal(bb.slots.get("primary"), "#2FA866");
  assert.equal(bb.slots.get("skin"), "#F2C9A0");
  assert.equal(bb.slots.get("dark"), "#2B2B33");
  assert.deepEqual(out.textures.map((t) => t.name), ["primary", "skin", "dark"]);
  assert.equal(out.elements[0].faces.north.texture, 0);
  const png = Buffer.from(out.textures[0].source.split(",")[1], "base64");
  assert.equal(png.readUInt32BE(16), 16);
  assert.equal(png.readUInt32BE(20), 16);
});

test("encodePNG writes a valid 8-bit RGBA file", () => {
  const rgba = new Uint8Array(2 * 2 * 4).map((_, i) => i * 10);
  const png = encodePNG(2, 2, rgba);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.toString("latin1", 12, 16), "IHDR");
  assert.equal(png[24], 8);
  assert.equal(png[25], 6);
  assert.equal(png.toString("latin1", png.length - 8, png.length - 4), "IEND");
  assert.throws(() => encodePNG(2, 2, new Uint8Array(3)));
});

test("boxm makes a mirrored pair, mirror copies a whole group", () => {
  const m = parseBBT(bbt(
    "model t", "palette primary #2FA866 dark #2B2B33",
    "group Legs 0 0 0",
    "boxm Legs leg 1 2 -1 2 2 2 primary",
    "group ArmR 5 12 0",
    "box ArmR arm_r 4 6 -1 2 4 2 primary",
    "box ArmR eye 4 9 -2 2 1 1 dark flat:left",
    "mirror ArmR ArmL",
  ), "t");
  const legs = m.groups.find((g) => g.name === "Legs").blocks;
  assert.deepEqual(legs.map((b) => [b.name, b.at]), [["leg_r", [1, 2, -1]], ["leg_l", [-3, 2, -1]]]);
  const arm = m.groups.find((g) => g.name === "ArmL");
  assert.deepEqual(arm.pivot, [-5, 12, 0]);
  assert.deepEqual(arm.blocks[0], { name: "arm_l", at: [-6, 6, -1], size: [2, 4, 2], slot: "primary", tags: {} });
  assert.equal(arm.blocks[1].tags.flat, "right"); // left <-> right in a mirror
  assert.deepEqual(m.groups.find((g) => g.name === "ArmL").parent, m.groups.find((g) => g.name === "ArmR").parent);
  // a block that ends on x = 0 mirrors without -0
  const z = parseBBT(bbt("model t", "palette primary #2FA866", "group Body 0 0 0", "boxm Body a -2 0 0 2 1 1 primary"), "t");
  assert.ok(z.groups[0].blocks.every((b) => !Object.is(b.at[0], -0)));
  assert.deepEqual(z.groups[0].blocks[1].at, [0, 0, 0]);
});

test("default parents follow the joint table, an explicit parent wins", () => {
  const head = (extra = "") => bbt(
    "model t", "palette primary #2FA866",
    "group Legs 0 0 0", "group Body 0 4 0", "group Head 0 9 0" + extra, "group Hat 0 15 0", "group ArmL -5 10 0", "group ArmR 5 10 0", "group Prop 5 5 0",
    "group LegFL 2 4 -2",
  );
  const parents = (text) => Object.fromEntries(parseBBT(text, "t").groups.map((g) => [g.name, g.parent]));
  assert.deepEqual(parents(head()), {
    Legs: null, Body: null, Head: "Body", Hat: "Head", ArmL: "Body", ArmR: "Body", Prop: "ArmR", Extra: "Body", LegFL: "Extra",
  });
  assert.equal(parents(head(" Root")).Head, null);
  assert.equal(parents(head(" Legs")).Head, "Legs");
  // the groups come out nested in Blockbench's outliner
  const out = toBBModel(parseBBT(head(), "t"));
  const name = new Map(out.groups.map((g) => [g.uuid, g.name]));
  const tree = (n) => (typeof n === "string" ? "cube" : { [name.get(n.uuid)]: n.children.map(tree) });
  assert.deepEqual(out.outliner.map(tree), [
    { Legs: [] },
    { Body: [{ Head: [{ Hat: [] }] }, { ArmL: [] }, { ArmR: [{ Prop: [] }] }, { Extra: [{ LegFL: [] }] }] },
  ]);
  // a missing parent falls back: no Head -> the hat hangs on Body; no Body -> top level
  assert.equal(parents(bbt("model t", "palette primary #2FA866", "group Body 0 0 0", "group Hat 0 9 0")).Hat, "Body");
  assert.equal(parents(bbt("model t", "palette primary #2FA866", "group Head 0 0 0")).Head, null);
  // Extra appears by itself when a subgroup needs it
  const e = parseBBT(bbt("model t", "palette primary #2FA866", "group Body 0 4 0", "group Tail 0 8 4"), "t");
  assert.deepEqual(e.groups.map((g) => g.name), ["Body", "Extra", "Tail"]);
});

test("clips follow their group to its new uuid; a clip on a group that is gone fails", () => {
  const prev = probeJson();
  const model = parseBBT(fromBBModel(prev), "p");
  const out = toBBModel(model, prev);
  const bodyOld = prev.groups.find((g) => g.name === "Body").uuid;
  const bodyNew = out.groups.find((g) => g.name === "Body").uuid;
  assert.notEqual(bodyOld, bodyNew);
  const workOld = prev.animations.find((a) => a.name === "animation.Work");
  const workNew = out.animations.find((a) => a.name === "animation.Work");
  assert.deepEqual(workNew.animators[bodyNew].keyframes, workOld.animators[bodyOld].keyframes);
  assert.equal(workNew.animators[bodyOld], undefined);
  assert.deepEqual(workNew.animators.effects, workOld.animators.effects);
  assert.equal(prev.animations[0].animators[bodyOld].name, "Body"); // the previous file is left alone

  const noBody = { ...model, groups: model.groups.filter((g) => g.name !== "Body") };
  assert.throws(() => toBBModel(noBody, prev), (e) => e.message.includes('"Body"'));
  assert.deepEqual(toBBModel(model).animations, []);
});

test("mistakes in a .bbt name the file, the line and the reason", () => {
  throwsLine(SIMPLE + "banana 1 2 3\n", 5, "unknown word", "banana");
  throwsLine(SIMPLE + "box Head eye 0 0 0 1 1 1 dark\n", 5, 'group "Head" is not declared');
  throwsLine(SIMPLE + "box Body eye 0 0 0 1 1 1 glow\n", 5, 'slot "glow"', "palette");
  throwsLine(SIMPLE + "box Body eye 0.5 0 0 1 1 1 dark\n", 5, "integer", "0.5");
  throwsLine(SIMPLE + "box Body eye 0 0 0 0 1 1 dark\n", 5, "size");
  throwsLine(SIMPLE + "boxm Body eye -2 0 0 1 1 1 dark wedge\n", 5, "wedge");
  throwsLine(SIMPLE + "mirror Body Hat\nmirror Hat Hat\n", 6, "declared twice");
  throwsLine(SIMPLE + "box Body torso 0 0 0 1 1 1 dark\n", 5, 'name "torso"', "twice");
  throwsLine(SIMPLE + "box Body eye 0 0 0 1 1 1 dark neom\n", 5, "neom");
  throwsLine(SIMPLE + "group Banana 0 0 0\n", 5, "unknown group name");
  throwsLine(SIMPLE + "group Hat 0 0 0 Nowhere\n", 5, "Nowhere");
  throwsLine(SIMPLE.replace("model t", "model t\nmodel u"), 2, "twice");
  throwsLine("model t\npalette banana #000000\n", 2, "colour slot");
  throwsLine("model t\npalette primary 2FA866\n", 2, "#RRGGBB");
  assert.throws(() => parseBBT("palette primary #000000\n", "t.bbt"), /t\.bbt:1:.*model/);
  // wedges and corners can't be mirrored (they would face the wrong way); a pair can't cross its own mirror
  throwsLine(bbt("model t", "palette primary #2FA866", "group ArmR 5 0 0", "box ArmR a 4 0 0 1 1 1 primary corner", "mirror ArmR ArmL"), 5, "corner");
  throwsLine(bbt("model t", "palette primary #2FA866", "group Body 0 0 0", "boxm Body a -1 0 0 3 1 1 primary"), 4, "crosses x = 0");
  throwsLine(bbt("model t", "palette primary #2FA866", "group Body 0 0 0", "group Head 0 0 0 Hat", "group Hat 0 0 0 Head"), 4, "loop");
  throwsLine(bbt("model t", "palette primary #2FA866", "group Body 0 0 0", "group LegFL 0 0 0 Body"), 4, "inside Extra");
});

test("comments, and a colour or tag that starts with #", () => {
  const m = parseBBT(bbt(
    "# a whole-line comment", "model t   # trailing", "palette primary #2FA866 # the colour", "#nospace comment",
    "group Body 0 4 0 #", "box Body torso -4 4 -2 8 5 4 primary #neon # tags may have a hash too",
  ), "t");
  assert.equal(m.palette.primary, "#2FA866");
  assert.equal(m.groups[0].blocks[0].tags.m, "neon");
});

test("a .bbt is the source for bb2recipe, and --check notices a stale .bbmodel", () => {
  const root = tempProject("bbt-source", {
    "art/helpers/art.json": JSON.stringify({ mannequin_spirit: { anim: "Float" } }),
    "art/anims/spirit.bbt": readFileSync(PROBE_BBT, "utf8"),
  });
  try {
    const text = readFileSync(PROBE_BBT, "utf8");
    assert.equal(runIn(root, "bbgen.mjs", "--check").status, 1); // no .bbmodel yet
    let r = runIn(root, "bb2recipe.mjs", "--check");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Stale \.bbmodel/);

    r = runIn(root, "bb2recipe.mjs");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(existsSync(`${root}/art/anims/spirit.bbmodel`));
    assert.ok(existsSync(`${root}/out/recipes/mannequin_spirit.json`));
    assert.equal(runIn(root, "bbgen.mjs", "--check").status, 0);
    r = runIn(root, "bb2recipe.mjs", "--check");
    assert.equal(r.status, 0, r.stdout + r.stderr);

    writeFileSync(`${root}/art/anims/spirit.bbt`, text.replace("eye -2 12", "eye -2 13"));
    assert.equal(runIn(root, "bbgen.mjs", "--check").status, 1);
    assert.equal(runIn(root, "bb2recipe.mjs", "--check").status, 1);
    // a .bbmodel saved by hand is never overwritten quietly: refused, --force overwrites
    writeFileSync(`${root}/art/anims/spirit.bbmodel`, "{}");
    r = runIn(root, "bbgen.mjs");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /edited in Blockbench.*bbgen\.mjs --from .*spirit\.bbmodel .*spirit\.bbt/);
    assert.equal(readFileSync(`${root}/art/anims/spirit.bbmodel`, "utf8"), "{}");
    r = runIn(root, "bbgen.mjs", "--force");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(JSON.parse(readFileSync(`${root}/art/anims/spirit.bbmodel`, "utf8")).name, "probe");
  } finally {
    removeProject(root);
  }
});

test("a stamped .bbmodel edited in Blockbench is refused with the exact --from command; --force drops the edit", () => {
  const root = foxProject("bbgen-edit");
  const model = `${root}/art/helpers/fox_flare.bbmodel`;
  try {
    let r = runIn(root, "bbgen.mjs");
    assert.equal(r.status, 0, r.stderr);
    const written = JSON.parse(readFileSync(model, "utf8"));
    assert.equal(stampOf(written), geometryHash(written), "the stamp is the hash of the written geometry");
    // "Blockbench": one cube moved a cell up and saved (the stamp stays as it was)
    const edited = JSON.parse(readFileSync(model, "utf8"));
    edited.elements[0].from[1] += 1;
    edited.elements[0].to[1] += 1;
    writeFileSync(model, JSON.stringify(edited));
    for (const args of [[], ["--check"]]) {
      r = runIn(root, "bbgen.mjs", ...args);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /fox_flare\.bbmodel: edited in Blockbench/);
      assert.match(r.stderr, /bbgen\.mjs --from art\/helpers\/fox_flare\.bbmodel art\/helpers\/fox_flare\.bbt/);
    }
    r = runIn(root, "bb2recipe.mjs");
    assert.equal(r.status, 1, "bb2recipe refuses too");
    assert.match(r.stderr, /edited in Blockbench/);
    assert.deepEqual(JSON.parse(readFileSync(model, "utf8")), edited, "the edit is still on disk");
    // keep it: --from turns the edit into the .bbt, after that bbgen agrees with the file
    r = runIn(root, "bbgen.mjs", "--from", "art/helpers/fox_flare.bbmodel", "art/helpers/fox_flare.bbt");
    assert.equal(r.status, 0, r.stderr);
    r = runIn(root, "bbgen.mjs");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(geometryHash(JSON.parse(readFileSync(model, "utf8"))), geometryHash(edited), "the edit survived");
    // or drop it: --force
    edited.elements[1].from[0] -= 1;
    writeFileSync(model, JSON.stringify(edited));
    assert.equal(runIn(root, "bbgen.mjs").status, 1);
    r = runIn(root, "bbgen.mjs", "--force");
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(geometryHash(JSON.parse(readFileSync(model, "utf8"))), geometryHash(edited), "--force wrote the .bbt's geometry");
  } finally {
    removeProject(root);
  }
});

test("an edited .bbt rebuilds a stamped .bbmodel; an unstamped one only when the .bbt is newer", () => {
  const root = foxProject("bbgen-bbt");
  const bbtPath = `${root}/art/helpers/fox_flare.bbt`;
  const model = `${root}/art/helpers/fox_flare.bbmodel`;
  try {
    assert.equal(runIn(root, "bbgen.mjs").status, 0);
    const before = readFileSync(model, "utf8");
    // the normal way: change the .bbt, run again (the stamp still matches the file on disk)
    const lines = readFileSync(bbtPath, "utf8").split("\n");
    const i = lines.findIndex((l) => l.startsWith("box "));
    const words = lines[i].split(" ");
    words[4] = String(Number(words[4]) + 1); // y of the first box
    lines[i] = words.join(" ");
    writeFileSync(bbtPath, lines.join("\n"));
    let r = runIn(root, "bbgen.mjs");
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(readFileSync(model, "utf8"), before, "rebuilt");
    // a .bbmodel without a stamp that differs from its .bbt
    const legacy = JSON.parse(before);
    legacy.model_identifier = "";
    writeFileSync(model, JSON.stringify(legacy));
    const old = new Date(Date.now() - 60000), now = new Date();
    utimesSync(model, now, now);
    utimesSync(bbtPath, old, old);
    r = runIn(root, "bbgen.mjs");
    assert.equal(r.status, 1, "the .bbmodel is newer: refused");
    assert.match(r.stderr, /edited in Blockbench/);
    utimesSync(bbtPath, now, now);
    utimesSync(model, old, old);
    r = runIn(root, "bbgen.mjs");
    assert.equal(r.status, 0, "the .bbt is newer: written " + r.stderr);
    assert.ok(stampOf(JSON.parse(readFileSync(model, "utf8"))), "stamped now");
  } finally {
    removeProject(root);
  }
});

test("bbgen finds .bbt files in subfolders of helpers and anims", () => {
  const root = tempProject("bbgen-tree", { "art/helpers/forest/fox.bbt": readFileSync(FOX_BBT, "utf8") });
  try {
    copyFileSync(PROBE, `${root}/art/anims/spirit.bbmodel`); // a plain .bbmodel without a .bbt is left alone
    const { files, errors } = generateAll(root);
    assert.deepEqual(errors, []);
    assert.deepEqual(Object.keys(files).map((p) => p.slice(root.length + 1)), ["art/helpers/forest/fox.bbmodel"]);
  } finally {
    removeProject(root);
  }
});
