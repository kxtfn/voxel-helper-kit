import { groupParent, groupPivot, mulCF, translation, eulerZYX, IDENTITY } from "./pose.mjs";

// Each hinge uses one local axis. Placement rotations are already baked into the mesh.
export function jointKeys(spec, groups, matrix, fail) {
  const { seconds, joints, smooth = false } = spec ?? {};
  if (typeof smooth !== "boolean") fail("pose smooth must be boolean");
  if (!Number.isFinite(seconds) || seconds <= 0 || !joints || !Object.keys(joints).length)
    fail("pose needs positive seconds and joints");
  return Object.entries(joints).map(([group, spec]) => {
    const { axis, angles } = spec ?? {};
    if (!Object.hasOwn(groups, group) || !["x","y","z"].includes(axis) ||
        !Array.isArray(angles) || angles.length < 2 || !angles.every(a => Number.isFinite(a) && Math.abs(a) <= 180))
      fail(group + ": expected an existing joint, axis x/y/z and at least two angles in [-180,180]");
    const direction = [0,1,2].map(i => matrix[3+3*i+"xyz".indexOf(axis)]);
    const times = [], degrees = [];
    // Monotone cubic tangents preserve extrema without stopping at every key.
    const tangent = angles.map((a,i) => {
      const l = a - angles[(i+angles.length-1)%angles.length];
      const r = angles[(i+1)%angles.length] - a;
      return smooth && l*r > 0 ? 2*l*r/(l+r) : 0;
    });
    for (let i=0; i<angles.length; i++) {
      const start = angles[i], delta = angles[(i+1)%angles.length] - start;
      for (let j=0; j<12; j++) {
        const t = j/12;
        times.push(seconds * ((i+t)/angles.length));
        degrees.push(start + delta*t*t*(3-2*t) +
          t*(1-t)*((1-t)*tangent[i]-t*tangent[(i+1)%angles.length]));
      }
    }
    times.push(seconds);
    degrees.push(angles[0]);
    return { group, times, direction, degrees };
  });
}

export function quaternionKeys({ direction, degrees }, convertAxis) {
  const axis = convertAxis(direction);
  return degrees.flatMap(d => {
    const a = d * Math.PI / 360;
    return [...axis.map(x => x * Math.sin(a)), Math.cos(a)];
  });
}

// A loop is sampled once, in the kit's axes. Both export paths consume the same keys.
export function orbitKeys(spec, grid, fail) {
  const { radius, seconds, phase = 0, bob = 0, turns = 1 } = spec ?? {};
  if (![radius, seconds, phase, bob].every(Number.isFinite) || radius < 0 || seconds <= 0 ||
      !Number.isSafeInteger(turns) || Math.abs(turns) > 16)
    fail("orbit needs nonnegative radius, positive seconds, numeric phase/bob and integral turns (-16..16)");
  const steps = 64 * Math.max(1, Math.abs(turns));
  const times = [], path = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, a = 2 * Math.PI * (phase / 360 + turns * t);
    times.push(t * seconds);
    path.push(i === steps ? path[0] :
      [radius * Math.cos(a), bob * Math.sin(2*a + 2*Math.PI*t), radius * Math.sin(a)].map(v => v * grid));
  }
  return { times, path };
}

// Correct root height from the lowest corner of the posed foot boxes.
export function groundTrack(scene, spec, fail) {
  const { root, feet, lift } = spec;
  const underRoot = group => {
    for (let k = group; k; k = groupParent(scene,k)) if (k === root) return true;
    return false;
  };
  if (!Object.hasOwn(scene.groups,root) || groupParent(scene,root) ||
      scene.motion.some(t => t.group === root && t.deltas) ||
      !Array.isArray(feet) || !feet.length || feet.some(g => !underRoot(g) ||
        !scene.restBoxes.some(b => b.group === g)) ||
      (lift !== undefined && (!Array.isArray(lift) || lift.length < 2 ||
        !lift.every(v => Number.isFinite(v) && v >= 0))))
    fail(root + ": expected a free root, descendant feet and nonnegative lift keys");
  const restBoxes = scene.restBoxes.filter(b => feet.includes(b.group));
  const low = boxes => Math.min(...boxes.map(({cf,size}) =>
    cf[1] - size.reduce((d,v,k) => d + v*Math.abs(cf[6+k])/2,0)));
  const base = low(restBoxes);
  const duration = scene.motion[0].times.at(-1);
  const steps = Math.max((lift?.length ?? 0)*12,...scene.motion.map(t => t.times.length-1));
  const times = Array.from({length:steps+1},(_,i) => duration*(i/steps));
  const deltas = times.map((t,i) => {
    let extra = 0;
    if (lift) {
      const f = i/steps*lift.length, j = Math.floor(f), u = f-j;
      const a = lift[j%lift.length], b = lift[(j+1)%lift.length];
      extra = (a+(b-a)*u*u*(3-2*u))*scene.grid;
    }
    return [0,base-low(movingBoxes({...scene,restBoxes},t))+extra,0];
  });
  scene.motion.push({ group:root, times, deltas });
}

export function poseTransform(scene, seconds) {
  const offsets = new Map(), rotations = new Map(), transforms = new Map();
  for (const { group, times, deltas, degrees, direction } of scene.motion ?? []) {
    const n = times.length - 1, frame = (seconds % times[n]) / times[n] * n;
    const i = Math.min(n - 1, Math.floor(frame));
    if (degrees) {
      const angle = degrees[i] + (degrees[i+1]-degrees[i])*(frame-i);
      rotations.set(group, eulerZYX(...direction.map(v => v*angle)));
    } else offsets.set(group, deltas[i].map((v, k) => v + (deltas[i+1][k] - v) * (frame - i)));
  }
  function world(key) {
    if (!key) return IDENTITY;
    if (transforms.has(key)) return transforms.get(key);
    const p = groupPivot(scene.groups[key], scene.grid);
    const shift = offsets.get(key) ?? [0,0,0];
    const start = translation(...p.map((v,i) => v+shift[i]));
    const basis = rotations.get(key) ?? IDENTITY;
    const local = mulCF(start, mulCF(basis, translation(...p.map(v => -v))));
    const transform = mulCF(world(groupParent(scene,key)),local);
    transforms.set(key,transform);
    return transform;
  }
  return world;
}

export function movingBoxes(scene, seconds) {
  const world = poseTransform(scene, seconds);
  return scene.restBoxes.map(box => ({ ...box, cf: mulCF(world(box.group),box.cf) }));
}
