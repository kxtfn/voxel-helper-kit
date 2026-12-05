// Shared bits of the test files. Importing this module also makes the test rules (tests/fixtures/rules.config.json)
// the config every tool uses when it isn't handed one, so the numbers in the tests don't depend on the example.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { normalizeConfig, setConfig } from "../tools/config.mjs";
import { readBB, parseBB } from "../tools/bbmodel.mjs";
import { toRecipe } from "../tools/bb2recipe.mjs";
import { parseBBT, toBBModel } from "../tools/bbgen.mjs";

const slash = (p) => p.replace(/\\/g, "/");
export const KIT = slash(fileURLToPath(new URL("..", import.meta.url))).replace(/\/$/, "");
export const at = (rel) => `${KIT}/${rel}`;

export const PROBE = at("tests/fixtures/probe.bbmodel");
export const PROBE_BBT = at("tests/fixtures/probe.bbt");
export const HD = at("tests/fixtures/detail_sample.bbt");
export const FOX_BBT = at("example/art/helpers/fox_flare.bbt");
export const FOX_BRIEF = at("example/art/briefs/fox_flare.md");
export const mannequinFile = (arch) => at(`example/art/anims/${arch}.bbmodel`);

// The rules the tests are written against: 14 rarities on six budget tiers plus five special categories.
export const RULES_RAW = JSON.parse(readFileSync(at("tests/fixtures/rules.config.json"), "utf8"));
// The same rules with the example's mannequins and nothing else (no helpers, no roster).
export const RULES = normalizeConfig({ ...RULES_RAW, paths: { ...RULES_RAW.paths, anims: "example/art/anims", helpers: "tests/fixtures/none", artJson: "tests/fixtures/none/art.json", roster: "tests/fixtures/none/roster.json" } }, KIT);
setConfig(RULES);

export const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
export const probeJson = () => readJson(PROBE);
export const probeRecipe = () => toRecipe(readBB(PROBE), { id: "probe", archetype: "spirit" });
export const hdText = () => readFileSync(HD, "utf8");
export const hdModel = () => toBBModel(parseBBT(hdText(), HD));
export const hdRecipe = (grid = 0.125) => toRecipe(parseBB(hdModel()), { id: "detail_sample", archetype: "biped", anim: "Stamp", grid });
export const blockCount = (r) => Object.values(r.groups).reduce((n, g) => n + g.blocks.length, 0);
export const has = (list, part) => list.some((m) => m.includes(part));
export const bbt = (...lines) => lines.join("\n") + "\n";

export const near = (a, b, eps = 1e-6, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} expected ${b}, got ${a}`);
export const nearList = (a, b, eps = 1e-6, what = "") => b.forEach((v, i) => near(a[i], v, eps, `${what}[${i}]`));

// A throwaway project: voxel.config.json with the test rules and default paths (roster.json, art/helpers, art/anims,
// art/briefs, out/...), plus the files you pass as { "relative/path": text }. Returns its root (forward slashes).
export function tempProject(prefix, files = {}, configPatch = {}) {
  const root = slash(mkdtempSync(join(tmpdir(), `vhk-${prefix}-`)));
  const { paths, ...rest } = RULES_RAW;
  const config = { ...rest, ...configPatch };
  writeFileSync(`${root}/voxel.config.json`, JSON.stringify(config, null, 2));
  for (const d of ["art/helpers", "art/anims", "art/briefs"]) mkdirSync(`${root}/${d}`, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(`${root}/${rel}`), { recursive: true });
    writeFileSync(`${root}/${rel}`, text);
  }
  return root;
}
export const removeProject = (root) => rmSync(root, { recursive: true, force: true });

// Runs one of the kit's scripts in a project folder, like a person would from a terminal.
export const runIn = (root, script, ...args) => spawnSync(process.execPath, [at(`tools/${script}`), ...args], { cwd: root, encoding: "utf8" });

// A project with the example fox as its only helper (rarity polar in the test rules).
export function foxProject(prefix, extraArt = {}) {
  return tempProject(prefix, {
    "art/helpers/fox_flare.bbt": readFileSync(FOX_BBT, "utf8"),
    "art/helpers/art.json": JSON.stringify({ fox_flare: { archetype: "critter", anim: "Bounce", grid: 0.125, rarity: "polar", asym: ["Tail", "Prop"] }, ...extraArt }),
  });
}
