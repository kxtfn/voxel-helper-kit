// Blockbench animations of the mannequins -> clip files your game can load.
//   node tools/bb2anim.mjs          read <anims>/<archetype>.bbmodel, write one file per clip
//   node tools/bb2anim.mjs --check  write nothing; exit 1 if a clip on disk is out of date
//
// Output: paths.clips/<Archetype>/<Clip>.luau (a ModuleScript returning a table) or .json when the config says
// "clipFormat": "json". A clip looks like this:
//   Clip = { Length, Loop, Tracks = { [group] = { Rot?, Pos? } }, Events = { { T, Name } } }
//   Key  = { T, X, Y, Z, Interp = "linear" | "catmullrom" | "step" }
// Rot is in degrees (Blockbench's axes are already ours, nothing is flipped); Pos is in studs, i.e. Blockbench
// units times the mannequin grid. Loop is true only for "loop": "once" and "hold" both stop at the end.
// Blockbench's "bezier" is read as "catmullrom" (a smooth curve through the keys, the handles are ignored).
// The scale channel is ignored on purpose: helpers never stretch.
// Events are effect keyframes (a particle key named by its effect, or a timeline key named by its script), for
// moments like "the gift pops out now".
import { existsSync, readdirSync } from "node:fs";
import { basename, relative } from "node:path";
import { luauModule, writeOrCheck } from "./files.mjs";
import { readBB } from "./bbmodel.mjs";
import { configOf, shown, command } from "./config.mjs";

const INTERP = { linear: "linear", catmullrom: "catmullrom", bezier: "catmullrom", step: "step" };
const EFFECTS = "effects";

// 0.1 * 0.25 and friends leave float noise behind; nine decimals is far below anything you could see
const tidy = (n) => Math.round(n * 1e9) / 1e9;

function readNumber(raw, where) {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim() === "" ? "0" : raw);
  if (!Number.isFinite(n)) throw new Error(`${where}: value ${JSON.stringify(raw)} is not a number (Molang expressions are not supported)`);
  return n;
}

function readKey(kf, scale, where) {
  const p = kf.data_points?.[0] ?? {};
  const interp = INTERP[kf.interpolation ?? "linear"];
  if (!interp) throw new Error(`${where}: unknown interpolation "${kf.interpolation}"`);
  const time = readNumber(kf.time, `${where} time`);
  return {
    T: time,
    X: tidy(readNumber(p.x, `${where} x`) * scale),
    Y: tidy(readNumber(p.y, `${where} y`) * scale),
    Z: tidy(readNumber(p.z, `${where} z`) * scale),
    Interp: interp,
  };
}

function readEvent(kf, where) {
  const p = kf.data_points?.[0] ?? {};
  const name = kf.channel === "particle" ? p.effect : p.script;
  if (typeof name !== "string" || name.trim() === "") throw new Error(`${where}: the event at ${kf.time} has no name`);
  return { T: readNumber(kf.time, `${where} time`), Name: name.trim() };
}

// unit: studs per Blockbench unit, used for positions (the mannequin grid; 0.25 unless you changed it)
export function toClips(bb, unit = 0.25) {
  const channels = { rotation: { track: "Rot", scale: 1 }, position: { track: "Pos", scale: unit } };
  const clips = {};
  for (const anim of bb.animations) {
    const name = String(anim.name ?? "").replace(/^animation\./, "");
    if (!name) throw new Error("an animation has no name");
    if (name in clips) throw new Error(`animation "${name}": defined twice`);
    const tracks = {};
    const events = [];
    for (const [id, animator] of Object.entries(anim.animators ?? {})) {
      if (id === EFFECTS) {
        for (const kf of animator.keyframes ?? []) {
          if (kf.channel === "particle" || kf.channel === "timeline") events.push(readEvent(kf, `animation "${name}" effects`));
        }
        continue;
      }
      const group = bb.groupsByUuid.get(id);
      if (!group) throw new Error(`animation "${name}": animator ${id} is not a group of the model`);
      for (const kf of animator.keyframes ?? []) {
        const ch = channels[kf.channel];
        if (!ch) continue; // scale and anything else
        const key = readKey(kf, ch.scale, `animation "${name}" group "${group}" ${kf.channel}`);
        ((tracks[group] ??= {})[ch.track] ??= []).push(key);
      }
    }
    for (const track of Object.values(tracks)) for (const list of Object.values(track)) list.sort((a, b) => a.T - b.T);
    events.sort((a, b) => a.T - b.T);
    clips[name] = { Length: readNumber(anim.length, `animation "${name}" length`), Loop: anim.loop === "loop", Tracks: tracks, Events: events };
  }
  return clips;
}

// ---- CLI -------------------------------------------------------------------------------------
const header = (source) => [
  `Made by voxel-helper-kit (bb2anim.mjs) from ${source}. Don't edit by hand: change the .bbmodel and run it again.`,
  "Clip: Length (s), Loop, Tracks[group] = { Rot (degrees), Pos (studs) } of keys { T, X, Y, Z, Interp }, Events { T, Name }.",
];

export const folderOf = (archetype) => archetype[0].toUpperCase() + archetype.slice(1);

// Returns { "<path>": text } for every clip of every mannequin; problems go into `errors`.
export function generateClips(cfgOrPath, errors = []) {
  const cfg = configOf(cfgOrPath);
  const files = {};
  const dir = cfg.paths.anims;
  for (const f of existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".bbmodel")).sort() : []) {
    const archetype = basename(f, ".bbmodel");
    try {
      const clips = toClips(readBB(`${dir}/${f}`), cfg.mannequinGrid);
      // Source metadata is part of the output bytes. It must not depend on the caller's cwd.
      const source = relative(cfg.root, `${dir}/${f}`).replaceAll("\\", "/");
      for (const [name, clip] of Object.entries(clips)) {
        const out = `${cfg.paths.clips}/${folderOf(archetype)}/${name}`;
        if (cfg.clipFormat === "json") files[`${out}.json`] = JSON.stringify({ _source: source, ...clip }, null, 1) + "\n";
        else files[`${out}.luau`] = luauModule(header(source), clip);
      }
    } catch (e) {
      errors.push(`${archetype}: ${e.message}`);
    }
  }
  return files;
}

if (process.argv[1]?.endsWith("bb2anim.mjs")) {
  try {
    const check = process.argv.includes("--check");
    const errors = [];
    const files = generateClips(configOf(), errors);
    if (errors.length) throw new Error("Clip errors:\n  " + errors.join("\n  "));
    const differ = writeOrCheck(files, check);
    if (check) {
      if (differ.length) throw new Error(`Stale clips (run ${command("bb2anim")}):\n  ` + differ.map(shown).join("\n  "));
      console.log(`bb2anim --check: ${Object.keys(files).length} clips up to date`);
    } else {
      console.log(differ.length ? `written: ${differ.map(shown).join(", ")}` : `nothing changed (${Object.keys(files).length} clips)`);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
