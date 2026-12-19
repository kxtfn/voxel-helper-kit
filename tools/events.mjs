// Resolve markers only after the editor has applied timing changes.
export function applyEvents(scene, events = [], fail = message => { throw Error(message); }) {
  if (!Array.isArray(events)) fail("events: expected an array");
  if (!events.length) return;
  const list = scene.clips ?? (scene.motion?.length
    ? [{ name: scene.clipName ?? "Orbit", motion: scene.motion, loop: true }] : []);
  const clips = new Map(list.map(clip => [clip.name, clip]));
  const pending = new Map();
  for (const [index, event] of events.entries()) {
    const { clip, name, percent } = event ?? {};
    const target = clips.get(clip);
    const reject = why => fail(`events[${index}] / ${clip}: ${why}`);
    if (!target) reject("unknown clip");
    if (typeof name !== "string" || !name.trim() || /[\x00-\x1f\x7f]/.test(name))
      reject("expected a nonempty single-line event name");
    if (!Number.isFinite(percent) || percent < 0 || percent > 100)
      reject("percent must be in [0,100]");
    const duration = target.motion?.[0]?.times?.at(-1);
    if (!Number.isFinite(duration) || duration <= 0) reject("missing clip duration");
    const time = duration * (percent / 100);
    // Both engines store key times as floats. A loop's end is also its start.
    if (target.loop && (Math.fround(percent) === 100 || Math.fround(time) >= Math.fround(duration)))
      reject("use 0% instead of the loop endpoint");
    if (!pending.has(target)) pending.set(target, { markers: [], seen: new Set() });
    const { markers, seen } = pending.get(target);
    const label = name.trim();
    const key = Math.fround(time) + ":" + label;
    if (seen.has(key)) reject("duplicate event " + label);
    seen.add(key);
    markers.push({ name: label, percent, time });
  }
  for (const [clip, { markers }] of pending) {
    clip.events = markers.sort((a,b) => a.time - b.time || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  scene.clips ??= list;
}
