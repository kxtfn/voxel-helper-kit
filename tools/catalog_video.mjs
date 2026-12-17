import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { configOf } from "./config.mjs";
import { loadCatalog } from "./catalog.mjs";
import { ffmpegArgs } from "./art_video.mjs";
import { viewFor } from "./art_preview.mjs";
import { renderRGBA } from "./voxel_render.mjs";
import { movingBoxes } from "./orbit.mjs";
import { buildMesh } from "./scene.mjs";
import { studioFrame } from "./studio.mjs";

export async function video(id, cfgOrPath, clipName) {
  const cfg = configOf(cfgOrPath);
  const scene = loadCatalog(cfg).build(id);
  if (clipName) {
    const clip = scene.clips?.find(c => c.name === clipName);
    if (!clip) throw new Error(cfg.paths.catalog + ": " + id + " has no clip " + clipName);
    scene.motion = clip.motion;
  }
  if (!scene.motion?.length) throw new Error(cfg.paths.catalog + ": " + id + " has no motion");
  const seconds = scene.motion[0].times.at(-1);
  const output = cfg.paths.export + "/catalog/" + id + (clipName ? "-" + clipName : "") + ".mp4";
  const fps = 24, size = 720;
  const count = Math.max(1, Math.round(seconds * fps));
  const bounds = [...scene.restBoxes];
  const seen = new Set();
  for (const track of scene.motion) {
    for (const t of track.times) {
      if (seen.has(t)) continue;
      seen.add(t);
      const frame = movingBoxes(scene, t);
      for (let i = 0; i < frame.length; i++) {
        const box = frame[i];
        if (box.cf.slice(0, 3).some((v, k) => v !== scene.restBoxes[i].cf[k])) bounds.push(box);
      }
    }
  }
  const view = viewFor(bounds, "34");
  const mesh = scene.restBoxes.some(b => b.finish) ? buildMesh(scene) : null;
  const opts = { width: size, height: size, edges: false };
  function* frames() {
    for (let i = 0; i < count; i++) {
      const boxes = movingBoxes(scene, i * seconds / count);
      const frame = mesh ? studioFrame(mesh, scene.restBoxes, boxes, view, opts) : renderRGBA(boxes, view, opts);
      yield Buffer.from(frame.rgba);
    }
  }
  mkdirSync(dirname(output), { recursive: true });
  const ff = spawn("ffmpeg", ffmpegArgs(output, size, size, fps), { stdio: ["pipe", "ignore", "pipe"] });
  let message = "";
  ff.stderr.on("data", chunk => { message += chunk; });
  const done = new Promise((ok, fail) => {
    ff.on("error", fail);
    ff.on("close", code => code === 0 ? ok() : fail(new Error(message)));
  });
  await Promise.all([done, pipeline(frames(), ff.stdin)]);
  return output;
}
if (process.argv[1]?.endsWith("catalog_video.mjs")) {
  video(process.argv[2], undefined, process.argv[3]).then(console.log).catch(e => { console.error(e.message); process.exitCode = 1; });
}
