// Video renderer (art_video.mjs) and flat/no-edge render options (voxel_render.mjs, art_preview.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, statSync } from "node:fs";
import { RULES, foxProject, mannequinFile, removeProject } from "./support.mjs";
import { parseArgs as previewArgs, loadHelpers, viewFor } from "../tools/art_preview.mjs";
import { parseArgs, planTimeline, orbitView, frameLayout, renderFrame, hasFfmpeg, main } from "../tools/art_video.mjs";
import { renderRGBA, DEFAULT_BACKGROUND } from "../tools/voxel_render.mjs";
import { posedBoxes } from "../tools/pose.mjs";

test("renderRGBA: edges=false removes dark outlines and textured=false disables face texture noise", () => {
  const box = {
    cf: [0, 0.5, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    size: [1, 1, 1],
    color: "#D88B42",
    tex: "fur",
    seed: 42,
    grid: 0.125,
  };
  const view = viewFor([box], "34");
  const withEdges = renderRGBA([box], view, { width: 80, height: 80, edges: true, textured: true });
  const noEdges = renderRGBA([box], view, { width: 80, height: 80, edges: false, textured: true });
  const flatNoEdges = renderRGBA([box], view, { width: 80, height: 80, edges: false, textured: false });
  const flatPlain = renderRGBA([{ ...box, tex: undefined }], view, { width: 80, height: 80, edges: false, textured: true });

  assert.notDeepEqual(withEdges.rgba, noEdges.rgba, "edges: false changes edge pixels");
  assert.notDeepEqual(noEdges.rgba, flatNoEdges.rgba, "textured: false skips texel shader");
  assert.deepEqual(flatNoEdges.rgba, flatPlain.rgba, "textured: false matches untextured box pixel-for-pixel");
});

test("art_preview parseArgs: --no-edges and --flat toggle edges and textured", () => {
  const def = previewArgs(["fox_flare"], RULES);
  assert.equal(def.edges, true);
  assert.equal(def.textured, true);
  const clean = previewArgs(["fox_flare", "--no-edges", "--flat"], RULES);
  assert.equal(clean.edges, false);
  assert.equal(clean.textured, false);
});

test("art_video parseArgs: defaults, flags, and errors", () => {
  const a = parseArgs(["fox_flare"], RULES);
  assert.deepEqual(a.views, ["34", "side"]);
  assert.equal(a.fps, 30);
  assert.equal(a.edges, true);
  assert.equal(a.textured, true);
  assert.ok(a.out.endsWith("/fox_flare.mp4"));

  const b = parseArgs(["fox_flare", "--all", "--turntable", "--no-edges", "--flat", "--fps", "24", "--size", "160", "--loops", "2", "--out", "out/v.gif"], RULES);
  assert.equal(b.all, true);
  assert.equal(b.turntable, true);
  assert.deepEqual(b.views, ["34"]);
  assert.equal(b.edges, false);
  assert.equal(b.textured, false);
  assert.equal(b.fps, 24);
  assert.equal(b.size, 160);
  assert.equal(b.loops, 2);
  assert.equal(b.out, "out/v.gif");

  assert.throws(() => parseArgs([], RULES), /no id given/);
  assert.throws(() => parseArgs(["a", "--clip", "Work", "--all"], RULES), /only one of/);
  assert.throws(() => parseArgs(["a", "--fps", "120"], RULES), /bad --fps/);
  assert.throws(() => parseArgs(["a", "--views", "top"], RULES), /unknown view/);
  assert.throws(() => parseArgs(["a", "--nope"], RULES), /unknown option/);
});

test("art_video timeline, layout, orbitView and renderFrame", () => {
  const root = foxProject("video-unit");
  try {
    copyFileSync(mannequinFile("critter"), `${root}/art/anims/critter.bbmodel`);
    const helpers = loadHelpers(["fox_flare"], root);

    const allPlan = planTimeline(helpers, parseArgs(["fox_flare", "--all", "--fps", "10"], root));
    assert.deepEqual(allPlan.map((s) => s.clip), ["Work", "Idle", "Sleep"]);
    assert.equal(allPlan[0].frames, 10); // 1s * 10fps

    const singlePlan = planTimeline(helpers, parseArgs(["fox_flare", "--clip", "Work", "--duration", "0.5", "--fps", "10"], root));
    assert.equal(singlePlan.length, 1);
    assert.equal(singlePlan[0].frames, 5);

    const spinPlan = planTimeline(helpers, parseArgs(["fox_flare", "--turntable", "--fps", "10"], root));
    assert.equal(spinPlan[0].clip, null);
    assert.equal(spinPlan[0].frames, 30);

    // layout dimensions are always even (required for yuv420p)
    const layout = frameLayout(["fox_flare"], ["34", "side"], 101);
    assert.equal(layout.width % 2, 0);
    assert.equal(layout.height % 2, 0);

    const boxes = posedBoxes(helpers.get("fox_flare").recipe, null, 0, 1);
    const v0 = orbitView(boxes, 26, 0);
    const v90 = orbitView(boxes, 26, 90);
    assert.notDeepEqual(v0.eye, v90.eye);

    const frame = { width: layout.width, height: layout.height, rgba: new Uint8Array(layout.width * layout.height * 4) };
    const cams = new Map([
      [":fox_flare:boxes", boxes],
      [":fox_flare:34", viewFor(boxes, "34")],
      [":fox_flare:side", viewFor(boxes, "side")],
    ]);
    const opts = parseArgs(["fox_flare", "--turntable", "--no-edges", "--flat", "--size", "101"], root);
    renderFrame(frame, layout, helpers, new Map([["fox_flare", 1]]), cams, spinPlan[0], 0, 0.25, opts);
    assert.ok(frame.rgba.some((v, i) => i % 4 !== 3 && v !== 255), "frame drew non-white pixels");
  } finally {
    removeProject(root);
  }
});

test("art_video reports a clear error when ffmpeg is missing", async () => {
  const root = foxProject("video-no-ff");
  try {
    copyFileSync(mannequinFile("critter"), `${root}/art/anims/critter.bbmodel`);
    await assert.rejects(
      main(["fox_flare", "--clip", "Work", "--fps", "5", "--size", "64"], { cfg: root, log: () => {}, ffmpegBin: "definitely-not-ffmpeg-binary" }),
      /not found in PATH/,
    );
  } finally {
    removeProject(root);
  }
});

test("art_video renders a real MP4 when ffmpeg is installed", { skip: !hasFfmpeg() }, async () => {
  const root = foxProject("video-mp4");
  try {
    copyFileSync(mannequinFile("critter"), `${root}/art/anims/critter.bbmodel`);
    const out = `${root}/out/preview/fox_test.mp4`;
    const res = await main(
      ["fox_flare", "--clip", "Work", "--views", "34", "--fps", "6", "--size", "96", "--duration", "0.5", "--no-edges", "--flat", "--out", out],
      { cfg: root, log: () => {} },
    );
    assert.equal(res.frames, 3);
    assert.ok(existsSync(out));
    assert.ok(statSync(out).size > 1000, "MP4 has non-trivial size");
  } finally {
    removeProject(root);
  }
});
