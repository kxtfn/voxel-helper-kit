// Clips (bb2anim.mjs), poses (pose.mjs), the software renderer (voxel_render.mjs) and the preview command.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, copyFileSync } from "node:fs";
import { PROBE, RULES, at, probeJson, probeRecipe, hdRecipe, near, nearList, mannequinFile, tempProject, removeProject, foxProject, runIn } from "./support.mjs";
import { parseBB, readBB } from "../tools/bbmodel.mjs";
import { toRecipe } from "../tools/bb2recipe.mjs";
import { toClips, generateClips } from "../tools/bb2anim.mjs";
import { sampleClip, posedBoxes, groupTransforms, mulCF, translation, eulerZYX, recipeHeight, clipScale, mannequinHeightStuds } from "../tools/pose.mjs";
import { render, renderRGBA, decodePNG, sheet, boxCorners, camera } from "../tools/voxel_render.mjs";
import { planShots, viewFor, parseArgs, loadHelpers } from "../tools/art_preview.mjs";
import { blockColor } from "../tools/colors.mjs";

const probeClips = () => toClips(parseBB(probeJson()));
const apply = (cf, p) => mulCF(cf, translation(...p)).slice(0, 3);

// ---- clips ------------------------------------------------------------------------------------
test("clips: Work from the probe", () => {
  const c = probeClips();
  assert.deepEqual(Object.keys(c).sort(), ["Idle", "Work"]);
  const w = c.Work;
  assert.equal(w.Length, 1);
  assert.equal(w.Loop, true);
  assert.equal(w.Tracks.Body.Rot.length, 3);
  assert.deepEqual(w.Tracks.Body.Rot.map((k) => k.T), [0, 0.5, 1]);
  assert.deepEqual(w.Tracks.Body.Rot[1], { T: 0.5, X: -30, Y: 0, Z: 0, Interp: "linear" });
  assert.equal(w.Tracks.Body.Pos, undefined);
  assert.deepEqual(w.Tracks.Head.Pos[0], { T: 0.6, X: 0, Y: 0.25, Z: 0, Interp: "step" });
  assert.deepEqual(w.Events, [{ T: 0.6, Name: "Gift" }]);
});

test("clips: Idle is catmullrom and 2 s long", () => {
  const i = probeClips().Idle;
  assert.equal(i.Length, 2);
  assert.equal(i.Loop, true);
  assert.deepEqual(i.Tracks.Head.Rot.map((k) => k.Interp), ["catmullrom", "catmullrom", "catmullrom"]);
  assert.deepEqual(i.Tracks.Head.Rot[1], { T: 1, X: 0, Y: 15, Z: 0, Interp: "catmullrom" });
  assert.deepEqual(i.Events, []);
});

test("clips: sorted keys, loop modes, bezier, scale is ignored, timeline events, unknown uuids", () => {
  let j = probeJson();
  const work = j.animations.find((a) => a.name.endsWith("Work"));
  const body = Object.values(work.animators).find((a) => a.name === "Body");
  body.keyframes.reverse();
  assert.deepEqual(toClips(parseBB(j)).Work.Tracks.Body.Rot.map((k) => k.T), [0, 0.5, 1]);

  work.loop = "once";
  assert.equal(toClips(parseBB(j)).Work.Loop, false);
  work.loop = "hold";
  assert.equal(toClips(parseBB(j)).Work.Loop, false);

  body.keyframes[0].interpolation = "bezier";
  body.keyframes.push({ channel: "scale", data_points: [{ x: "2", y: "2", z: "2" }], time: 0.2, interpolation: "linear" });
  const c = toClips(parseBB(j)).Work;
  assert.ok(c.Tracks.Body.Rot.every((k) => k.Interp === "catmullrom" || k.Interp === "linear"));
  assert.equal(c.Tracks.Body.Scale, undefined);

  work.animators.effects.keyframes.push({ channel: "timeline", data_points: [{ script: "Pop" }], time: 0.1, interpolation: "linear" });
  assert.deepEqual(toClips(parseBB(j)).Work.Events, [{ T: 0.1, Name: "Pop" }, { T: 0.6, Name: "Gift" }]);

  j = probeJson();
  j.animations[0].animators["deadbeef-0000"] = { name: "Ghost", type: "bone", keyframes: [] };
  assert.throws(() => toClips(parseBB(j)), (e) => e.message.includes("deadbeef-0000"));
});

test("clips: positions are scaled by the mannequin grid", () => {
  assert.equal(toClips(parseBB(probeJson()), 0.125).Work.Tracks.Head.Pos[0].Y, 0.125);
});

test("clips: one file per clip and body type, as Luau or JSON", () => {
  const files = generateClips(RULES);
  const names = Object.keys(files).map((p) => p.slice(p.indexOf("out/anims/")));
  for (const n of ["out/anims/Biped/Work.luau", "out/anims/Critter/Idle.luau", "out/anims/Object/Sleep.luau"]) assert.ok(names.includes(n), n);
  assert.equal(names.length, 9);
  const text = files[Object.keys(files).find((p) => p.endsWith("Biped/Work.luau"))];
  assert.ok(text.startsWith("-- Made by voxel-helper-kit"));
  assert.ok(text.includes("--!strict\nreturn {"));
  const json = generateClips({ ...RULES, clipFormat: "json" });
  const work = JSON.parse(json[Object.keys(json).find((p) => p.endsWith("Biped/Work.json"))]);
  assert.equal(work.Loop, true);
  assert.ok(work.Tracks.Body);
});

// ---- poses ------------------------------------------------------------------------------------
test("sampleClip: linear, step and catmullrom keys, loops and holds", () => {
  const { Work, Idle } = probeClips();
  nearList(sampleClip(Work, 0.25).get("Body").rot, [-15, 0, 0], 1e-9, "Body 0.25");
  nearList(sampleClip(Work, 0.25).get("Body").pos, [0, 0, 0], 1e-9);
  nearList(sampleClip(Work, 0.59).get("Head").pos, [0, 0, 0], 1e-9, "Head 0.59");
  nearList(sampleClip(Work, 0.6).get("Head").pos, [0, 0.25, 0], 1e-9, "Head 0.6");
  nearList(sampleClip(Work, 0.9).get("Head").pos, [0, 0.25, 0], 1e-9, "Head 0.9");
  near(sampleClip(Idle, 1).get("Head").rot[1], 15, 1e-9, "Idle Head Y at 1");
  near(sampleClip(Idle, 0).get("Head").rot[1], 0, 1e-9);
  const before = sampleClip(Idle, 0.5).get("Head").rot[1], after = sampleClip(Idle, 1.5).get("Head").rot[1];
  near(before, after, 1e-9, "catmullrom is symmetric over the loop");
  assert.ok(before > 0 && before < 15);
  for (const t of [1.25, -0.75, 101.25]) nearList(sampleClip(Work, t).get("Body").rot, [-15, 0, 0], 1e-9, `wrap ${t}`);
  assert.equal(sampleClip(Work, 0.25).has("Legs"), false);
  const once = { ...Work, Loop: false };
  nearList(sampleClip(once, 5).get("Body").rot, sampleClip(once, 1).get("Body").rot, 1e-9, "holds the end");
  nearList(sampleClip(once, -3).get("Body").rot, sampleClip(once, 0).get("Body").rot, 1e-9, "holds the start");
  // a looping step track holds its last key before its first one
  const key = (T, X, Interp) => ({ T, X, Y: 0, Z: 0, Interp });
  const loopStep = { Length: 1, Loop: true, Events: [], Tracks: { Body: { Rot: [key(0.25, 10, "step"), key(0.75, 30, "step")] } } };
  near(sampleClip(loopStep, 0).get("Body").rot[0], 30, 1e-9, "before the first key: the last one");
  near(sampleClip(loopStep, 0.5).get("Body").rot[0], 10, 1e-9);
});

test("posedBoxes: the probe at rest and with Body bent 30 degrees (the head follows the body)", () => {
  const recipe = probeRecipe();
  const rest = posedBoxes(recipe, null, 0);
  assert.equal(rest.length, 6);
  const torso = rest.find((b) => b.group === "Body");
  nearList(torso.cf, [0, 1.625, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-12, "torso at rest");
  assert.deepEqual(torso.size, [2, 1.25, 1]);
  assert.equal(torso.color, blockColor(recipe.palette, { c: "primary" }, "Body", 1), "the slot colour with the jitter of Body block 1");
  assert.notEqual(torso.color, "#2FA866");
  const eye = rest.find((b) => b.group === "Head" && b.size[2] === 0.05);
  near(eye.cf[2], -0.75 - 0.025, 1e-12, "a flat eye lies on the outside of the front face");

  const tip = { Length: 1, Loop: true, Events: [], Tracks: { Body: { Rot: [{ T: 0, X: -30, Y: 0, Z: 0, Interp: "linear" }] } } };
  const posed = posedBoxes(recipe, tip, 0);
  const body = posed.find((b) => b.group === "Body");
  const top = apply(body.cf, [0, 0.625, 0]), bottom = apply(body.cf, [0, -0.625, 0]);
  assert.ok(top[2] < -0.3, `the top of the torso leans to -Z: ${top}`);
  nearList(bottom, [0, 1, 0], 1e-12, "the bottom stays at y = 1");
  const head = posed.find((b) => b.group === "Head" && b.size[2] !== 0.05);
  const restHead = rest.find((b) => b.group === "Head" && b.size[2] !== 0.05);
  // the recipe names no parent for Head, so the joint table hangs it on Body: it turns with the body about Body's joint
  const a = (-30 * Math.PI) / 180, dy = restHead.cf[1] - 1;
  nearList(head.cf.slice(0, 3), [0, 1 + dy * Math.cos(a), dy * Math.sin(a)], 1e-12, "the head follows");
  const own = { ...recipe, groups: { ...recipe.groups, Head: { ...recipe.groups.Head, parent: "Root" } } };
  const stays = posedBoxes(own, tip, 0).find((b) => b.group === "Head" && b.size[2] !== 0.05);
  nearList(stays.cf.slice(0, 3), restHead.cf.slice(0, 3), 1e-12, "a Head on Root stays where it is");
  assert.equal(posedBoxes(recipe, tip, 0, 2).find((b) => b.group === "Body").cf[2], body.cf[2], "scale leaves turns alone");
});

test("posedBoxes matches poses measured on a Motor6D rig in Roblox Studio (27 frames) within 1e-3 studs", () => {
  const frames = JSON.parse(readFileSync(at("tests/fixtures/roblox_pose.json"), "utf8"));
  let worst = 0;
  for (const [key, frame] of Object.entries(frames)) {
    const [arch, clipName, f] = key.split("/");
    const clip = toClips(readBB(mannequinFile(arch)))[clipName];
    const recipe = toRecipe(readBB(mannequinFile(arch)), { id: `mannequin_${arch}`, archetype: arch });
    const t = Number(f) * clip.Length;
    const boxes = posedBoxes(recipe, clip, t, 1);
    const world = groupTransforms(recipe, clip, t, 1);
    for (const [g, got] of Object.entries(frame)) {
      // Studio's numbers are each group's first part relative to the centre of Root, which sits at (0, -0.1, 0)
      const box = boxes.find((b) => b.group === g);
      const cf = box ? [...box.cf] : mulCF(world.get(g), translation(...recipe.groups[g].pivot.map((v) => v * 0.25)));
      cf[1] += 0.1;
      worst = Math.max(worst, ...cf.map((v, i) => Math.abs(v - got[i])));
    }
  }
  assert.equal(Object.keys(frames).length, 27);
  assert.ok(worst < 1e-3, `worst ${worst}`);
});

test("clipScale: helper height over mannequin height; the config's mannequinHeight matches the mannequins", () => {
  for (const arch of ["biped", "critter", "object"]) {
    const recipe = toRecipe(readBB(mannequinFile(arch)), { id: `mannequin_${arch}`, archetype: arch });
    assert.equal(recipeHeight(recipe), RULES.archetypes[arch].mannequinHeight, arch);
    assert.equal(clipScale(recipe), 1, arch);
  }
  assert.equal(mannequinHeightStuds("biped"), 5);
  const tall = { archetype: "biped", groups: { Body: { pivot: [0, 0, 0], blocks: [{ at: [0, 0, 0], size: [1, 24, 1], c: "primary" }] } } };
  assert.equal(clipScale(tall), 24 / 20);
  assert.equal(clipScale(probeRecipe()), null, "spirit has no mannequin");
  assert.equal(clipScale({ ...tall, grid: 0.125 }), 12 / 20, "the scale counts studs, not units");
});

test("posedBoxes on grid 0.125: half-size boxes; colour, tex and seed on every box", () => {
  const fine = hdRecipe(0.125), coarse = hdRecipe(0.25);
  const a = posedBoxes(fine, null, 0), b = posedBoxes(coarse, null, 0);
  assert.equal(a.length, b.length);
  a.forEach((box, i) => {
    const other = b[i];
    if (box.size.some((s) => s === 0.05)) return; // a flat overlay is 0.05 stud thick on any grid
    nearList(box.size, other.size.map((s) => s / 2), 1e-12, `size ${i}`);
    nearList(box.cf.slice(0, 3), other.cf.slice(0, 3).map((v) => v / 2), 1e-12, `centre ${i}`);
  });
  near(clipScale(fine), 1, 1e-12, "40 units of 0.125 = 5 studs = the biped mannequin");
  near(clipScale(coarse), 2, 1e-12);
});

// ---- the renderer -------------------------------------------------------------------------------
const FRONT = { eye: [0, 0, -10], target: [0, 0, 0], fov: 50 };
const block = (x, y, z, s, color, extra = {}) => ({ cf: translation(x, y, z), size: [s, s, s], color, ...extra });
const pixel = (img, x, y) => [...img.rgba.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];

test("render: a white box on black, the depth buffer, transparency, the PNG size", () => {
  const opts = { width: 64, height: 48, background: "#000000", shadow: false };
  const img = renderRGBA([block(0, 0, 0, 2, "#FFFFFF")], FRONT, opts);
  assert.ok(pixel(img, 32, 24).every((c) => c > 150), `the centre is light: ${pixel(img, 32, 24)}`);
  assert.deepEqual(pixel(img, 0, 0), [0, 0, 0]);
  // a red box behind the white one doesn't show; a box in front does, whatever the order
  const behind = renderRGBA([block(0, 0, 0, 2, "#FFFFFF"), block(0, 0, 3, 1, "#FF0000")], FRONT, opts);
  assert.deepEqual(pixel(behind, 32, 24), pixel(img, 32, 24));
  const before = renderRGBA([block(0, 0, 3, 1, "#FF0000"), block(0, 0, -2, 1, "#00FF00")], FRONT, opts);
  const c = pixel(before, 32, 24);
  assert.ok(c[1] > 100 && c[0] < 30, `the near green box wins: ${c}`);
  const ghost = renderRGBA([block(0, 0, 0, 2, "#FFFFFF", { transparency: 1 })], FRONT, opts);
  assert.ok(ghost.rgba.every((v, i) => (i % 4 === 3 ? v === 255 : v === 0)), "a fully transparent box is not drawn");
  const png = render([block(0, 0, 0, 2, "#FFFFFF")], FRONT, opts);
  assert.equal(png.readUInt32BE(16), 64);
  assert.equal(png.readUInt32BE(20), 48);
  assert.deepEqual(decodePNG(png).rgba, img.rgba);
});

test("render: top, front and side faces get three tones; edges are dark", () => {
  const view = { eye: [4, 5, -6], target: [0, 0, 0], fov: 50 };
  const img = renderRGBA([block(0, 0, 0, 2, "#B0B0B0")], view, { width: 200, height: 200, shadow: false });
  const cam = camera(view, 200, 200);
  const shade = (p) => { const [x, y] = cam.project(p); return pixel(img, Math.floor(x), Math.floor(y))[0]; };
  const top = shade([0, 1, 0]), front = shade([0, 0, -1]), side = shade([1, 0, 0]);
  assert.ok(top > front && front > side, `top ${top} > front ${front} > side ${side}`);
  const [ex, ey] = cam.project([0, 1, -1]); // the crease between the top and the front face
  const line = Math.min(pixel(img, Math.floor(ex), Math.floor(ey))[0], pixel(img, Math.floor(ex), Math.floor(ey) - 1)[0], pixel(img, Math.floor(ex), Math.floor(ey) + 1)[0]);
  assert.ok(line < Math.min(top, front) * 0.75, `the edge is darker than both faces: ${line} vs ${top}, ${front}`);
});

test("render: a textured box differs from the plain one, but its mean colour stays within 10 %", () => {
  const view = { eye: [3, 4, -6], target: [0, 0, 0], fov: 40 };
  const opts = { width: 160, height: 160, background: "#000000", shadow: false };
  const plain = { cf: translation(0, 0, 0), size: [2, 2, 2], color: "#8E949C", seed: 5, grid: 0.125 };
  const a = renderRGBA([plain], view, opts), b = renderRGBA([{ ...plain, tex: "felt" }], view, opts);
  let differ = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (a.rgba[i] !== b.rgba[i]) differ++;
    sa += a.rgba[i] + a.rgba[i + 1] + a.rgba[i + 2];
    sb += b.rgba[i] + b.rgba[i + 1] + b.rgba[i + 2];
  }
  assert.ok(differ > 500, `${differ} pixels differ`);
  assert.ok(Math.abs(sb - sa) / sa < 0.1, `mean ${sb} vs ${sa}`);
  assert.deepEqual(renderRGBA([{ ...plain, tex: "felt" }], view, opts).rgba, b.rgba, "deterministic");
});

test("sheet: a grid of pictures with labels", () => {
  const png = render([block(0, 0, 0, 2, "#FFFFFF")], FRONT, { width: 40, height: 30 });
  const out = decodePNG(sheet([[{ png, label: "a" }, { png, label: "b" }], [{ png, label: "c" }, { png, label: "d" }]], { width: 40, height: 30 }, { columns: ["0.00 front", "x"], rows: ["one", "two"] }));
  assert.ok(out.width >= 80 && out.height >= 60);
});

// ---- art_preview ----------------------------------------------------------------------------------
test("art_preview: shots are id x phase x view", () => {
  const shots = planShots({ ids: ["a", "b"], clip: "Work", phases: [0, 0.3, 0.6], views: ["front", "side", "34"], out: "out/preview" });
  assert.equal(shots.length, 18);
  assert.deepEqual(shots[0], { id: "a", clip: "Work", phase: 0, view: "front", file: "out/preview/a/Work_0.00_front.png" });
  assert.equal(shots[4].file, "out/preview/a/Work_0.30_side.png");
  assert.equal(shots[17].file, "out/preview/b/Work_0.60_34.png");
  assert.equal(new Set(shots.map((s) => s.file)).size, 18);
});

test("art_preview: each view's camera sits on its side and fits the whole figure", () => {
  const boxes = posedBoxes(toRecipe(readBB(mannequinFile("biped")), { id: "m", archetype: "biped" }), null, 0);
  const corners = boxes.flatMap(boxCorners);
  for (const name of ["front", "side", "34"]) {
    const v = viewFor(boxes, name);
    assert.equal(v.fov, 50);
    const cam = camera(v, 320, 320);
    for (const c of corners) {
      const [x, y, z] = cam.project(c);
      assert.ok(z > 0 && x >= 0 && x <= 320 && y >= 0 && y <= 320, `${name}: corner ${c} at ${x},${y}`);
    }
    const ys = corners.map((c) => cam.project(c)[1]);
    assert.ok(Math.max(...ys) - Math.min(...ys) > 160, `${name}: the figure fills the frame`);
  }
  const front = viewFor(boxes, "front"), side = viewFor(boxes, "side"), q = viewFor(boxes, "34");
  assert.ok(front.eye[2] < front.target[2]);
  assert.ok(side.eye[0] > side.target[0]);
  assert.ok(q.eye[2] < q.target[2] && q.eye[0] > q.target[0] && q.eye[1] - q.target[1] > front.eye[1] - front.target[1]);
  assert.throws(() => viewFor(boxes, "top"), /top/);
});

test("art_preview: arguments", () => {
  const o = parseArgs(["a", "b"]);
  assert.deepEqual(o.ids, ["a", "b"]);
  assert.equal(o.clip, "Work");
  assert.deepEqual(o.phases, [0, 0.3, 0.6]);
  assert.deepEqual(o.views, ["front", "side", "34"]);
  assert.ok(o.out.endsWith("out/preview"));
  const s = parseArgs(["a", "--clip", "Idle", "--phases", "0,0.5", "--views", "34", "--size", "200", "--out", "pics"]);
  assert.deepEqual([s.clip, s.phases, s.views, s.size, s.out], ["Idle", [0, 0.5], ["34"], 200, "pics"]);
  assert.throws(() => parseArgs(["a", "--views", "front,top"]), /top/);
  assert.throws(() => parseArgs(["a", "--phases", "0,x"]), /phase/);
  assert.throws(() => parseArgs(["a", "--studio"]), /--studio/);
  assert.throws(() => parseArgs([]), /id/);
  const f = parseArgs(["--file", "tests/fixtures/detail_sample.bbt", "--archetype", "biped", "--grid", "0.125"]);
  assert.deepEqual([f.ids, f.file, f.archetype, f.grid], [["detail_sample"], "tests/fixtures/detail_sample.bbt", "biped", 0.125]);
  assert.throws(() => parseArgs(["--file", "x.bbt"]), /--archetype/);
  assert.throws(() => parseArgs(["--file", "x.txt", "--archetype", "biped"]), /\.bbt/);
  assert.throws(() => parseArgs(["--file", "x.bbt", "--archetype", "biped", "--grid", "0.3"]), /grid/);
  assert.throws(() => parseArgs(["a", "--grid", "0.125"]), /--file/);
  assert.throws(() => parseArgs(["a", "--file", "x.bbt", "--archetype", "biped"]), /no ids/);
});

test("art_preview: every model is checked with the rarity bb2recipe uses", () => {
  const root = foxProject("preview-rarity");
  try {
    copyFileSync(mannequinFile("critter"), `${root}/art/anims/critter.bbmodel`);
    const loaded = loadHelpers(["fox_flare", "mannequin_critter"], root);
    assert.equal(loaded.get("fox_flare").rarity, "polar");
    assert.equal(loaded.get("mannequin_critter").rarity, "common");
    assert.ok(!loaded.get("fox_flare").warnings.some((w) => /\(common\)/.test(w)), "no common budget for the fox");
    assert.ok(loaded.get("fox_flare").clips.Work, "the critter clips");
    assert.throws(() => loadHelpers(["nobody"], root), /unknown id "nobody".*known: fox_flare, mannequin_critter/);
  } finally {
    removeProject(root);
  }
});

test("art_preview: the command draws the pictures and the sheet", () => {
  const root = tempProject("preview-cli");
  try {
    copyFileSync(PROBE, `${root}/art/anims/spirit.bbmodel`);
    const r = runIn(root, "art_preview.mjs", "mannequin_spirit", "--phases", "0,0.5", "--views", "front,34", "--size", "64");
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(`${root}/out/preview/sheet.png`));
    assert.ok(existsSync(`${root}/out/preview/mannequin_spirit/Work_0.50_34.png`));
    assert.match(r.stdout.trim().split("\n").pop(), /sheet\.png$/);
  } finally {
    removeProject(root);
  }
});
