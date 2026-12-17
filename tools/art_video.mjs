// Renders animation videos (.mp4, .gif, .webm) of models using the software rasterizer and system ffmpeg.
//   node tools/art_video.mjs <id…> [--clip Work | --clips A,B | --all] [--views 34,side] [--fps 30]
//                                  [--size 320] [--loops 1] [--duration <sec>] [--turntable]
//                                  [--no-edges] [--flat] [--out <file.mp4|dir>]
//   node tools/art_video.mjs --file <path.bbt|.bbmodel> --archetype <a> [--grid 0.125] [same options]
//
// Everything is rendered in memory with voxel_render.mjs and streamed as raw RGBA frames into ffmpeg's stdin
// (no temporary PNG files, no npm dependencies). Requires `ffmpeg` in PATH.
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { loadHelpers, viewFor, VIEWS } from "./art_preview.mjs";
import { posedBoxes, clipScale } from "./pose.mjs";
import { renderRGBA, boxCorners, visibleBoxes, drawText, textWidth, DEFAULT_BACKGROUND } from "./voxel_render.mjs";
import { configOf, shown, command } from "./config.mjs";

const FOV = 50;
const FILL = 0.86;
const REST_TURNTABLE_SEC = 3.0;
const VIDEO_EXT = /\.(mp4|gif|webm)$/i;
const USAGE = "<id…> [--clip Work | --clips A,B | --all] [--views 34,side] [--fps 30] [--size 320] [--loops 1] [--duration <s>] [--turntable] [--no-edges] [--flat] [--out <file|dir>]";

// ---- arguments -------------------------------------------------------------------------------
export function parseArgs(argv, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const o = {
    ids: [], clip: null, clips: null, all: false, views: null, fps: 30, size: 320,
    loops: 1, duration: null, turntable: false, edges: true, textured: true,
    out: null, file: null, archetype: null, grid: null,
  };
  const value = (i, flag) => {
    if (i >= argv.length || argv[i].startsWith("--")) throw new Error(`${flag} needs a value`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--clip") o.clip = value(++i, a);
    else if (a === "--clips") o.clips = value(++i, a).split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--all") o.all = true;
    else if (a === "--views") {
      o.views = value(++i, a).split(",");
      for (const v of o.views) if (!VIEWS.includes(v)) throw new Error(`unknown view "${v}" (views: ${VIEWS.join(", ")})`);
    } else if (a === "--fps") {
      o.fps = Number(value(++i, a));
      if (!Number.isInteger(o.fps) || o.fps < 1 || o.fps > 60) throw new Error(`bad --fps ${argv[i]} (expected 1..60)`);
    } else if (a === "--size") {
      o.size = Number(value(++i, a));
      if (!Number.isInteger(o.size) || o.size < 64 || o.size > 1024) throw new Error(`bad --size ${argv[i]} (expected 64..1024)`);
    } else if (a === "--loops") {
      o.loops = Number(value(++i, a));
      if (!Number.isFinite(o.loops) || o.loops <= 0) throw new Error(`bad --loops ${argv[i]}`);
    } else if (a === "--duration") {
      o.duration = Number(value(++i, a));
      if (!Number.isFinite(o.duration) || o.duration <= 0) throw new Error(`bad --duration ${argv[i]}`);
    } else if (a === "--turntable") o.turntable = true;
    else if (a === "--no-edges") o.edges = false;
    else if (a === "--flat") o.textured = false;
    else if (a === "--out") o.out = value(++i, a);
    else if (a === "--file") o.file = value(++i, a);
    else if (a === "--archetype") o.archetype = value(++i, a);
    else if (a === "--grid") {
      o.grid = Number(value(++i, a));
      if (!cfg.grids.includes(o.grid)) throw new Error(`bad --grid ${argv[i]} (grids: ${cfg.grids.join(", ")})`);
    } else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else o.ids.push(a);
  }
  const clipModes = [o.clip !== null, o.clips !== null, o.all].filter(Boolean).length;
  if (clipModes > 1) throw new Error("use only one of --clip, --clips, --all");
  if (o.clips && !o.clips.length) throw new Error("--clips needs at least one clip name");
  if (o.file) {
    if (!/\.(bbt|bbmodel)$/.test(o.file)) throw new Error(`--file ${o.file}: expected a .bbt or .bbmodel`);
    if (o.ids.length) throw new Error("--file renders one model: give no ids with it");
    if (!cfg.archetypes[o.archetype]) throw new Error(`--file needs --archetype (${Object.keys(cfg.archetypes).join(", ")})`);
    o.ids.push(basename(o.file).replace(/\.(bbt|bbmodel)$/, ""));
  } else if (o.archetype || o.grid !== null) throw new Error("--archetype and --grid go with --file (art.json has them for everything else)");
  if (!o.ids.length) throw new Error(`usage: ${command("art_video", USAGE)}  (no id given)`);
  o.views ??= o.turntable ? ["34"] : ["34", "side"];
  // default output file under paths.preview
  const baseName = o.ids.length === 1 ? `${o.ids[0]}.mp4` : "video.mp4";
  if (!o.out) o.out = `${cfg.paths.preview}/${baseName}`;
  else if (!VIDEO_EXT.test(o.out)) o.out = `${o.out.replace(/[\\/]+$/, "")}/${baseName}`;
  return o;
}

// ---- camera ----------------------------------------------------------------------------------
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const crossV = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// Camera at any elevation / azimuth (degrees) that fits every corner of `boxes` with the same FOV & margin as viewFor.
export function orbitView(boxes, elevationDeg, azimuthDeg, aspect = 1) {
  const corners = visibleBoxes(boxes).flatMap(boxCorners);
  if (!corners.length) corners.push([0, 0, 0], [0, 1, 0]);
  const lo = [0, 1, 2].map((i) => Math.min(...corners.map((c) => c[i])));
  const hi = [0, 1, 2].map((i) => Math.max(...corners.map((c) => c[i])));
  const target = lo.map((v, i) => (v + hi[i]) / 2);
  const el = (elevationDeg * Math.PI) / 180, az = (azimuthDeg * Math.PI) / 180;
  const dir = [Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)];
  const f = dir.map((x) => -x);
  const r = norm(crossV(f, [0, 1, 0]));
  const u = crossV(r, f);
  const tanY = Math.tan((FOV * Math.PI) / 360) * FILL, tanX = tanY * aspect;
  // use bounding sphere radius so distance never pumps while orbiting 360 degrees
  let radius = 0.25;
  for (const c of corners) radius = Math.max(radius, Math.hypot(c[0] - target[0], c[1] - target[1], c[2] - target[2]));
  const dist = Math.max(radius / tanX, radius / tanY) + radius * 0.2;
  return { eye: target.map((v, i) => v + dir[i] * dist), target, fov: FOV };
}

// ---- timeline & layout -----------------------------------------------------------------------
// Resolves which clip segments to play for the loaded helpers.
export function planTimeline(helpers, opts) {
  const first = [...helpers.values()][0];
  const allNames = first.clips ? Object.keys(first.clips) : [];
  let clipNames;
  if (opts.all) {
    clipNames = allNames.length ? allNames : [null];
  } else if (opts.clips) {
    clipNames = opts.clips;
  } else if (opts.clip) {
    clipNames = [opts.clip];
  } else if (opts.turntable || !allNames.length) {
    clipNames = [null];
  } else {
    clipNames = [allNames.includes("Work") ? "Work" : allNames[0]];
  }
  for (const name of clipNames) {
    if (name === null) continue;
    for (const [id, h] of helpers) {
      if (!h.clips) throw new Error(`${id}: body type ${h.archetype} has no mannequin clips (use --turntable for a rest-pose spin)`);
      if (!h.clips[name]) throw new Error(`${id}: body type ${h.archetype} has no clip "${name}" (clips: ${Object.keys(h.clips).join(", ")})`);
    }
  }
  return clipNames.map((name) => {
    const baseLen = name === null
      ? REST_TURNTABLE_SEC
      : Math.max(...[...helpers.values()].map((h) => h.clips[name].Length || 1));
    const duration = opts.duration ?? baseLen * opts.loops;
    const frames = Math.max(1, Math.round(duration * opts.fps));
    return { clip: name, duration, frames };
  });
}

const even = (n) => (n % 2 === 0 ? n : n + 1);

export function frameLayout(ids, views, cellSize) {
  const pad = 12, gap = 8, head = 46;
  const rowBand = ids.length > 1 ? 22 : 0;
  const width = even(pad * 2 + views.length * cellSize + Math.max(0, views.length - 1) * gap);
  const height = even(pad * 2 + head + ids.length * (rowBand + cellSize) + Math.max(0, ids.length - 1) * gap);
  return { width, height, pad, gap, head, rowBand, cell: cellSize };
}

function blit(dst, dstW, src, ox, oy) {
  for (let y = 0; y < src.height; y++) {
    const from = y * src.width * 4;
    dst.set(src.rgba.subarray(from, from + src.width * 4), ((oy + y) * dstW + ox) * 4);
  }
}

// Draws one composite RGBA frame of all models x views at segment time `t` (seconds) and progress `u` in [0, 1).
export function renderFrame(frame, layout, helpers, scales, cams, seg, t, u, opts) {
  const { width: W, pad, gap, head, rowBand, cell } = layout;
  const ids = [...helpers.keys()];
  frame.rgba.fill(255);
  const title = `${ids.length === 1 ? ids[0] : `${ids.length} MODELS`}  -  ${seg.clip ?? "REST"}${opts.turntable ? " (360)" : ""}`;
  drawText(frame, pad, pad, title, [20, 22, 28], 2, W - pad * 2);
  for (let x = pad; x < W - pad; x++) frame.rgba.set([205, 210, 218, 255], ((pad + 18) * W + x) * 4);
  opts.views.forEach((v, c) => {
    const cx = pad + c * (cell + gap);
    const label = v === "34" ? "3/4" : v;
    const tw = textWidth(label, 2);
    drawText(frame, cx + Math.max(0, (cell - tw) >> 1), pad + 24, label, [70, 74, 84], 2, cell);
  });

  let y = pad + head;
  for (const id of ids) {
    if (rowBand) {
      drawText(frame, pad, y + 2, id, [30, 32, 40], 2, W - pad * 2);
      y += rowBand;
    }
    const h = helpers.get(id);
    const clip = seg.clip ? h.clips[seg.clip] : null;
    const sampleT = clip && !clip.Loop && seg.duration > clip.Length ? t % (clip.Length + 0.15) : t;
    const boxes = posedBoxes(h.recipe, clip, clip ? sampleT : 0, scales.get(id));
    opts.views.forEach((v, c) => {
      const cx = pad + c * (cell + gap);
      const view = opts.turntable
        ? orbitView(cams.get(`${seg.clip ?? ""}:${id}:boxes`), v === "34" ? 26 : 8, (v === "side" ? 90 : v === "34" ? 45 : 0) + u * 360)
        : cams.get(`${seg.clip ?? ""}:${id}:${v}`);
      const pic = renderRGBA(boxes, view, { width: cell, height: cell, background: DEFAULT_BACKGROUND, edges: opts.edges, textured: opts.textured });
      blit(frame.rgba, W, pic, cx, y);
    });
    y += cell + gap;
  }
}

// ---- ffmpeg ----------------------------------------------------------------------------------
export function hasFfmpeg(bin = "ffmpeg") {
  const r = spawnSync(bin, ["-version"], { stdio: "ignore" });
  return !r.error && r.status === 0;
}

export function ffmpegArgs(outPath, width, height, fps) {
  const base = ["-y", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`, "-framerate", String(fps), "-i", "-"];
  if (/\.gif$/i.test(outPath)) {
    return [...base, "-vf", "split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse", outPath];
  }
  if (/\.webm$/i.test(outPath)) {
    return [...base, "-c:v", "libvpx-vp9", "-crf", "24", "-b:v", "0", "-pix_fmt", "yuv420p", outPath];
  }
  return [...base, "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", outPath];
}

// ---- CLI -------------------------------------------------------------------------------------
export async function main(argv, { cfg = configOf(), log = console.log, ffmpegBin = "ffmpeg" } = {}) {
  const started = Date.now();
  const opts = parseArgs(argv, cfg);
  if (!hasFfmpeg(ffmpegBin)) {
    throw new Error(`${ffmpegBin} not found in PATH: install ffmpeg to render video (PNG previews still work via ${command("art_preview")})`);
  }
  const helpers = loadHelpers(opts.ids, cfg, opts.file && { id: opts.ids[0], path: opts.file, archetype: opts.archetype, grid: opts.grid ?? undefined });
  for (const [id, h] of helpers) for (const w of h.warnings) log(`warning: ${id}: ${w}`);
  const timeline = planTimeline(helpers, opts);
  const scales = new Map();
  for (const [id, h] of helpers) scales.set(id, id === `mannequin_${h.archetype}` ? 1 : clipScale(h.recipe, cfg) ?? 1);

  // precompute one fixed camera per (segment, model, view) across the clip's range of motion
  const cams = new Map();
  for (const seg of timeline) {
    for (const [id, h] of helpers) {
      const clip = seg.clip ? h.clips[seg.clip] : null;
      const samples = clip ? 16 : 0;
      const all = [];
      for (let k = 0; k <= samples; k++) {
        all.push(...posedBoxes(h.recipe, clip, clip ? (k / Math.max(1, samples)) * clip.Length : 0, scales.get(id)));
      }
      cams.set(`${seg.clip ?? ""}:${id}:boxes`, all);
      for (const v of opts.views) cams.set(`${seg.clip ?? ""}:${id}:${v}`, viewFor(all, v));
    }
  }

  const outPath = resolve(opts.out);
  mkdirSync(resolve(outPath, ".."), { recursive: true });
  const layout = frameLayout(opts.ids, opts.views, opts.size);
  const frame = { width: layout.width, height: layout.height, rgba: new Uint8Array(layout.width * layout.height * 4) };

  const ff = spawn(ffmpegBin, ffmpegArgs(outPath, layout.width, layout.height, opts.fps), { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  ff.stderr.on("data", (d) => { stderr += d.toString(); });
  const finished = new Promise((res, rej) => {
    ff.on("error", rej);
    ff.on("close", (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}:\n${stderr.trim()}`))));
  });

  let totalFrames = 0;
  for (const seg of timeline) {
    for (let f = 0; f < seg.frames; f++) {
      renderFrame(frame, layout, helpers, scales, cams, seg, f / opts.fps, f / seg.frames, opts);
      if (!ff.stdin.write(Buffer.from(frame.rgba))) {
        await new Promise((r) => ff.stdin.once("drain", r));
      }
      totalFrames++;
    }
  }
  ff.stdin.end();
  await finished;
  const ms = Date.now() - started;
  log(`${totalFrames} frames (${layout.width}x${layout.height} @ ${opts.fps} fps) in ${ms} ms`);
  log(outPath);
  return { outPath, frames: totalFrames, width: layout.width, height: layout.height, ms };
}

if (process.argv[1]?.endsWith("art_video.mjs")) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
