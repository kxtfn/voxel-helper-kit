// The commands from the README, run on a fresh copy of the example project: what a clean clone has to manage.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { at, runIn } from "./support.mjs";
import { fromGLB } from "../tools/bb2glb.mjs";

test("the example: recipes, clips, brief check, pictures and meshes from a clean copy", () => {
  const root = mkdtempSync(join(tmpdir(), "vhk-example-")).replace(/\\/g, "/");
  try {
    cpSync(at("voxel.config.json"), `${root}/voxel.config.json`);
    cpSync(at("example"), `${root}/example`, { recursive: true, filter: (src) => !src.endsWith(".bbmodel") || src.includes("anims") });
    assert.ok(!existsSync(`${root}/example/art/helpers/fox_flare.bbmodel`), "only the .bbt to start with");
    const ok = (...args) => {
      const r = runIn(root, ...args);
      assert.equal(r.status, 0, `${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
      return r.stdout;
    };
    assert.match(ok("bb2recipe.mjs"), /out\/recipes\/fox_flare\.json/);
    assert.ok(existsSync(`${root}/example/art/helpers/fox_flare.bbmodel`), "bbgen wrote the Blockbench file");
    ok("bb2recipe.mjs", "--check");
    assert.match(ok("bb2anim.mjs"), /out\/anims\/Critter\/Work\.luau/);
    assert.match(ok("art_brief.mjs", "fox_flare"), /Бюджет: блоков 120–200/);
    assert.match(ok("art_brief.mjs", "--check"), /fox_flare: matches the plan/);
    const preview = ok("art_preview.mjs", "fox_flare", "--clip", "Idle", "--phases", "0", "--size", "96");
    assert.match(preview, /3 pictures/);
    assert.ok(existsSync(`${root}/out/preview/sheet.png`));
    ok("bb2glb.mjs", "fox_flare", "--flat");
    const glb = fromGLB(readFileSync(`${root}/out/export/fox_flare.flat.glb`));
    assert.ok(glb.triangles.length > 500);
    assert.ok(existsSync(`${root}/out/atlas/fox_flare.json`));
    ok("bb2glb.mjs", "--all", "--flat", "--check");
    // the kit can be run from another folder: the config is found in the current one
    assert.match(ok("bb2recipe.mjs", "--check"), /up to date/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
