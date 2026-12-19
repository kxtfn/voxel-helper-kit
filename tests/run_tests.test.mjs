import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, unlinkSync, writeFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {at, tempProject, removeProject} from "./support.mjs";

test("Test runner scopes discovery and explicit selections to the kit", t => {
  const unexpected = 'throw Error("unexpected test executed")';
  const root = tempProject("runner with spaces", {
    "tools/run_tests.mjs": readFileSync(at("tools/run_tests.mjs")),
    "tests/one.test.mjs": 'import test from "node:test"; test("first case", () => {});',
    "tests/two.test.mjs": 'import test from "node:test"; test("second case", () => {});',
    "tests/nested/other.test.mjs": unexpected,
    "tests/support.test.js": unexpected,
    "out/archive/tests/one.test.mjs": unexpected,
  });
  t.after(() => removeProject(root));
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const run = (...args) => spawnSync(process.execPath, [root+"/tools/run_tests.mjs", "--test-reporter=tap", ...args],
    {cwd: root+"/out", encoding: "utf8", env});
  const all = run();
  assert.equal(all.status, 0, all.stdout+all.stderr);
  assert.match(all.stdout, /# pass 2\b/);
  const single = run("tests\\one.test.mjs", "--test-name-pattern", "first case", "./tests/one.test.mjs");
  assert.equal(single.status, 0, single.stdout+single.stderr);
  assert.match(single.stdout, /# pass 1\b/);
  assert.doesNotMatch(single.stdout, /second case/);
  for (const bad of ["tests/nested/other.test.mjs","out/archive/tests/one.test.mjs","tests/missing.test.mjs"]) {
    const result = run(bad);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(bad));
    assert.doesNotMatch(result.stdout, /unexpected test executed/);
  }
  writeFileSync(root+"/tests/two.test.mjs", unexpected);
  assert.equal(run("tests/two.test.mjs").status, 1);
  unlinkSync(root+"/tests/one.test.mjs");
  unlinkSync(root+"/tests/two.test.mjs");
  const empty = run();
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /no test files found/);
  assert.doesNotMatch(empty.stdout, /unexpected test executed/);
});
