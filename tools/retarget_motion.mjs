import { configOf } from "./config.mjs";
import { applyEvents } from "./events.mjs";
import { eulerQuaternion } from "./orbit.mjs";

const label = value => typeof value === "string" && value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const xyz = key => [key.X,key.Y,key.Z];
const finite = value => Number.isFinite(value) && Number.isFinite(Math.fround(value));
const near = (a,b) => a.every((v,i) => Math.abs(v-b[i]) <= 1e-6);
const align = (a,b) => a && a.reduce((sum,v,i) => sum + v*b[i],0) < 0 ? b.map(v => -v) : b;

function exportTrack(group,track,length,loop,fail) {
  const { Rot, Pos } = track ?? {};
  const reject = why => fail(group + ": " + why);
  if (!label(group) || !Array.isArray(Rot) || Rot.length < 2 ||
      Rot[0]?.T !== 0 || Rot.at(-1)?.T !== length ||
      (Pos !== undefined && (!Array.isArray(Pos) || Pos.length !== Rot.length)))
    reject("expected baked rotation and optional matching position keys spanning the clip");

  // Both engines use Float32 timestamps. Keep one complete pose per stamp,
  // always preserving the exact first and last samples.
  const indices = new Map();
  for (const [i,key] of Rot.entries()) {
    const time = key?.T;
    if (!finite(time) || (i && time <= Rot[i-1].T) || !xyz(key).every(finite))
      reject("invalid rotation key " + i);
    if (Pos && (Pos[i]?.T !== time || !xyz(Pos[i]).every(finite)))
      reject("invalid or misaligned position key " + i);
    const stamp = Math.fround(time);
    if (!i || stamp !== 0) indices.set(stamp,i);
  }
  const times = [], quaternions = [], deltas = [];
  for (const i of indices.values()) {
    times.push(Rot[i].T);
    quaternions.push(align(quaternions.at(-1),eulerQuaternion(xyz(Rot[i]))));
    if (Pos) deltas.push(xyz(Pos[i]));
  }
  if (loop && (!near(quaternions[0],align(quaternions[0],quaternions.at(-1))) ||
      (Pos && !near(deltas[0],deltas.at(-1))))) reject("loop seam differs from the initial pose");
  return { group, times, quaternions, ...(Pos && {deltas}), ...(!loop && {holdEnd:true}) };
}

export function exportMotion(name,clip,cfgOrPath) {
  configOf(cfgOrPath);
  if (!label(name)) throw Error("retarget: expected a clip name");
  const fail = why => { throw Error(name + ": " + why); };
  const { Length, Loop, Tracks, Events = [] } = clip ?? {};
  if (!finite(Length) || Math.fround(Length) <= 0 || typeof Loop !== "boolean" ||
      !Tracks || typeof Tracks !== "object" || Array.isArray(Tracks) || !Object.keys(Tracks).length)
    fail("expected a positive Float32 Length, Loop and nonempty Tracks");
  if (!Array.isArray(Events)) fail("expected an Events array");
  const motion = Object.entries(Tracks).map(([group,track]) => exportTrack(group,track,Length,Loop,fail));
  const result = { name, loop:Loop, events:[], motion };
  applyEvents({clips:[result]},Events.map((event,i) => {
    const time = event?.T;
    if (!Number.isFinite(time) || time < 0 || time > Length) fail("invalid event time at index " + i);
    return { clip:name, name:event.Name, percent:time/Length*100 };
  }),fail);
  return result;
}
