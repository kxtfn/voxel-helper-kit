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

// A uniform grid alone can miss an extremum on a parent with different key spacing.
// Deduplicate at export precision so adjacent root keys never collapse in Unity or GLB.
export function motionTimes(scene, groups, steps) {
  const duration=scene.motion[0].times.at(-1), relevant=new Set(), stamps=new Map();
  for(const name of groups){
    for(let k=name;k&&!relevant.has(k);k=groupParent(scene,k))relevant.add(k);
  }
  const add=t=>stamps.set(Math.fround(t),t);
  for(let i=0;i<=steps;i++)add(duration*(i/steps));
  for(const t of scene.motion)if(relevant.has(t.group))for(const time of t.times)add(time);
  add(0);add(duration);
  return [...stamps.values()].sort((a,b)=>a-b);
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
  const times = motionTimes(scene,feet,steps);
  const deltas = times.map(t => {
    let extra = 0;
    if (lift) {
      const f = t/duration*lift.length, j = Math.floor(f), u = f-j;
      const a = lift[j%lift.length], b = lift[(j+1)%lift.length];
      extra = (a+(b-a)*u*u*(3-2*u))*scene.grid;
    }
    return [0,base-low(movingBoxes({...scene,restBoxes},t))+extra,0];
  });
  // Rotating soles can dip below the linear root track between two keys.
  if(spec.checkBetweenKeys)protectSoles(scene,restBoxes,low,base,times,deltas);
  scene.motion.push({ group:root, times, deltas, ...(scene.motion[0].holdEnd?{holdEnd:true}:{}) });
}

function protectSoles(scene,restBoxes,low,base,times,deltas){
  const steps=times.length-1,padding=times.map(()=>0);
  for(let i=0;i<steps;i++){
    for(const u of [.25,.5,.75]){
      const time=times[i]+u*(times[i+1]-times[i]);
      const height=low(movingBoxes({...scene,restBoxes},time));
      const missing=base-height-(deltas[i][1]*(1-u)+deltas[i+1][1]*u);
      if(missing>1e-9){
        padding[i]=Math.max(padding[i],missing);
        padding[i+1]=Math.max(padding[i+1],missing);
      }
    }
  }
  if(!scene.motion[0].holdEnd)padding[0]=padding[steps]=Math.max(padding[0],padding[steps]);
  for(let i=0;i<=steps;i++)deltas[i][1]+=padding[i];
}

export function poseTransform(scene, seconds) {
  const offsets = new Map(), rotations = new Map(), transforms = new Map();
  for (const { group, times, deltas, degrees, direction, holdEnd } of scene.motion ?? []) {
    const n=times.length-1, duration=times[n];
    let t=holdEnd?Math.max(0,Math.min(seconds,duration)):seconds%duration;
    if(t<0)t+=duration;
    let i=0, hi=n;
    while(hi-i>1){
      const mid=Math.floor((i+hi)/2);
      if(times[mid]<=t)i=mid;else hi=mid;
    }
    const u=(t-times[i])/(times[hi]-times[i]);
    if (degrees) {
      const angle = degrees[i] + (degrees[hi]-degrees[i])*u;
      rotations.set(group, eulerZYX(...direction.map(v => v*angle)));
    } else offsets.set(group, deltas[i].map((v, k) => v + (deltas[hi][k] - v) * u));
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
