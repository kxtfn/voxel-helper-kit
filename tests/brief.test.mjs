// The brief (art_brief.mjs): the header, the comparison with the model, the card and the blank template.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, copyFileSync } from "node:fs";
import { FOX_BRIEF, mannequinFile, foxProject, removeProject, runIn } from "./support.mjs";
import { parseBrief, checkBrief, checkHeader, measure, template, card, main } from "../tools/art_brief.mjs";
import { loadHelpers } from "../tools/art_preview.mjs";
import { loadConfig } from "../tools/config.mjs";

test("parseBrief reads the header, keeps #RRGGBB, names the file and line on mistakes", () => {
  const { header, body } = parseBrief("---\nid: x  # comment\nheight: 40\nwidth:\npalette: primary #a1b2c3 dark #000000\ngroups: Body Head\n---\n## Образ\n", "b.md");
  assert.deepEqual(header, { id: "x", height: 40, palette: { primary: "#A1B2C3", dark: "#000000" }, groups: ["Body", "Head"] });
  assert.match(body, /## Образ/);
  const fails = (text, part) => assert.throws(() => parseBrief(text, "b.md"), (e) => e.message.includes(part), part);
  fails("id: x\n", "b.md:1");
  fails("---\nid: x\n", "closing");
  fails("---\nsize: 3\n---\n", 'b.md:2: unknown field "size"');
  fails("---\nheight: 4.5\n---\n", "positive integer");
  fails("---\npalette: main #FFFFFF\n---\n", '"main" is not a slot');
  fails("---\npalette: primary #FFF\n---\n", "not #RRGGBB");
  fails("---\nid: a\nid: b\n---\n", "twice");
});

test("checkBrief: tolerances, palette and groups (Extra is ignored)", () => {
  const recipe = { palette: { primary: "#FFFFFF" }, groups: {
    Body: { blocks: [{ at: [-5, 0, -3], size: [10, 20, 6] }] }, Extra: { blocks: [] }, Tail: { blocks: [{ at: [0, 20, 3], size: [1, 2, 1] }] } } };
  assert.deepEqual({ ...measure(recipe), palette: undefined, groups: undefined }, { height: 22, width: 10, depth: 7, blocks: 2, palette: undefined, groups: undefined });
  const ok = (header) => Object.fromEntries(checkBrief(header, recipe).map((r) => [r.field, r.ok]));
  assert.deepEqual(ok({ height: 20, width: 9, blocks: 2 }), { height: true, width: true, blocks: true }); // ±10 %, at least 1 unit
  assert.deepEqual(ok({ height: 19, depth: 9 }), { height: false, depth: false });
  assert.deepEqual(ok({ palette: { primary: "#FFFFFF" }, groups: ["Body", "Tail"] }), { palette: true, groups: true });
  assert.deepEqual(ok({ palette: { primary: "#FFFFFF", dark: "#000000" }, groups: ["Body"] }), { palette: false, groups: false });
  assert.deepEqual(checkBrief({}, recipe), []);
});

test("the header is held to the converter's budget and size limits", () => {
  assert.deepEqual(checkHeader({ height: 36, width: 24, blocks: 60 }, "common", 0.125).errors, []);
  const errors = checkHeader({ height: 30, depth: 25, blocks: 90 }, "common", 0.125).errors.join("; ");
  for (const part of ["height 30 < 32", "depth 25 > 24", "blocks 90 > 80"]) assert.ok(errors.includes(part), part);
});

test("the example brief matches the example fox; the template parses; the card shows the rules", () => {
  const root = foxProject("brief");
  try {
    copyFileSync(FOX_BRIEF, `${root}/art/briefs/fox_flare.md`);
    copyFileSync(mannequinFile("critter"), `${root}/art/anims/critter.bbmodel`);
    const recipe = loadHelpers(["fox_flare"], root).get("fox_flare").recipe;
    const miss = checkBrief(parseBrief(readFileSync(FOX_BRIEF, "utf8"), "fox_flare.md").header, recipe).filter((r) => !r.ok);
    assert.deepEqual(miss, [], "brief and model differ");
    assert.deepEqual(parseBrief(template("fox_flare", root), "t").header, { id: "fox_flare", groups: ["Body", "Head", "Prop"] });
    const text = card("fox_flare", root);
    for (const part of ["Редкость: polar", "Бюджет: блоков 120–200", "высота ≤ 56", "обязательны Body, Head, Prop", "рост 32 ед.", "Бриф: "]) assert.ok(text.includes(part), `${part}\n${text}`);
    assert.ok(text.includes("нет в ростере"), "the test project has no roster");
  } finally {
    removeProject(root);
  }
});

test("art_brief --new writes the blank once; --check compares and exits 1 on a miss", async () => {
  const root = foxProject("brief-cli");
  try {
    copyFileSync(mannequinFile("critter"), `${root}/art/anims/critter.bbmodel`);
    let r = runIn(root, "art_brief.mjs", "fox_flare", "--new");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(`${root}/art/briefs/fox_flare.md`));
    r = runIn(root, "art_brief.mjs", "fox_flare", "--new");
    assert.match(r.stdout, /already exists/);
    r = runIn(root, "art_brief.mjs", "--check");
    assert.equal(r.status, 1, "the blank plans only the required groups");
    assert.match(r.stdout, /MISS groups .*not planned .*Tail/);
    copyFileSync(FOX_BRIEF, `${root}/art/briefs/fox_flare.md`);
    r = runIn(root, "art_brief.mjs", "--check");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /fox_flare: matches the plan/);
    const lines = [];
    const cfg = loadConfig(root);
    const changed = readFileSync(FOX_BRIEF, "utf8").replace("height: 44", "height: 30");
    (await import("node:fs")).writeFileSync(`${root}/art/briefs/fox_flare.md`, changed);
    assert.equal(await main(["fox_flare", "--check"], { cfg, log: (l) => lines.push(l) }), 1);
    assert.ok(lines.some((l) => /MISS height/.test(l)), lines.join("\n"));
  } finally {
    removeProject(root);
  }
});
