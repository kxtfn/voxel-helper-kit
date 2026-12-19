import { configOf, shown } from "./config.mjs";
import { loadHelpers } from "./art_preview.mjs";
import { buildMesh } from "./scene.mjs";
import { encodePNG } from "./png.mjs";
import { writeOrCheck } from "./files.mjs";
import { quaternionKeys } from "./orbit.mjs";

// Reflect Z to face Unity's +Z, reverse winding and flip the texture origin.
export function unityScene(recipe, cfgOrPath, mesh = buildMesh(recipe)) {
  const cfg = configOf(cfgOrPath), scale = cfg.unityUnitsPerStud;
  const satin = cfg.generation?.jobs?.[recipe.id]?.satin === true || undefined;
  const point = ([x, y, z]) => [x * scale, y * scale, -z * scale];
  const { groups, atlas, triangles, maps } = mesh;
  const capsule=recipe.colliders?.capsule;
  const collision=capsule?{capsule:{center:point(capsule.center),height:capsule.height*scale,radius:capsule.radius*scale}}:{};
  function jointBox(name){
    const box=recipe.colliders?.joints?.[name];
    return box?{boxCollider:{center:point(box.center),size:box.size.map(v=>v*scale),trigger:box.trigger}}:{};
  }
  const nodes = groups.map(({ name, parent, translation, pivot, meshes }) => ({
    name, parent: parent ?? "", offset: point(translation),...jointBox(name),
    parts: meshes.map(({ material, faces, opacity }) => {
      const positions = [], uv = [], indices = [];
      for (const f of faces) {
        const first = positions.length / 3;
        f.world.forEach((v, i) => {
          positions.push(...point(v.map((a, j) => a - pivot[j])));
          uv.push(f.uv[i][0], 1 - f.uv[i][1]);
        });
        for (let i = 1; i + 1 < f.world.length; i++) indices.push(first, first + i + 1, first + i);
      }
      return { material: material ?? "base", ...(opacity<1?{opacity}:{}), positions, uv, indices };
    }),
  }));
  function bind(motion, targets) {
    const byName = new Map(targets.map(n => [n.name, n]));
    for (const track of motion) {
      const { group, times, deltas, degrees } = track;
      const node = byName.get(group);
      if (deltas) {
        const offset = nodes.find(n => n.name === group).offset;
        node.times = times;
        node.positions = deltas.flatMap(d => point(d).map((v, k) => v + offset[k]));
      }
      if (degrees || track.quaternions !== undefined) {
        node.rotationTimes = times;
        node.rotations = quaternionKeys(track, ([x,y,z]) => [-x,-y,z]);
      }
    }
  }
  const clips = recipe.clips?.map(({name,loop,motion,events}) => {
    const tracks = [...new Set(motion.map(t => t.group))].map(name => ({name}));
    bind(motion,tracks);
    return { name, loop, tracks, ...(events?.length ? { events } : {}) };
  });
  if (!clips) bind(recipe.motion ?? [],nodes);
  const layers = {};
  if (maps) {
    for (const name of ["orm", "normal", "emission", "mask"])
      layers[name] = encodePNG(atlas.width, atlas.height, maps[name]).toString("base64");
  }
  return { schema: clips ? 2 : 1, satin, clips, ...collision, ...(recipe.combat?{combat:recipe.combat}:{}), id: recipe.id, clipName: recipe.clipName, triangles, nodes, ...layers,
    png: encodePNG(atlas.width, atlas.height, atlas.rgba).toString("base64"),
    ...(recipe.screen===undefined?{}:{lodScreen:recipe.screen}) };
}

export function main(argv, cfgOrPath) {
  const cfg = configOf(cfgOrPath);
  const ids = argv.filter(a => a !== "--check");
  if (!ids.length || ids.some(id => !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(id)))
    throw new Error("Usage: node tools/bb2unity.mjs <id> ... [--check]");
  const files = {};
  for (const [id, { recipe, warnings }] of loadHelpers(ids, cfg)) {
    for (const w of warnings) console.warn(id + ": " + w);
    const path = cfg.paths.export + "/" + id + ".vhkscene";
    const scene = unityScene(recipe, cfg);
    files[path] = JSON.stringify(scene) + "\n";
    console.log(shown(path) + ": " + scene.nodes.length + " joints, " + scene.triangles + " triangles");
  }
  const check = argv.includes("--check");
  const changed = writeOrCheck(files, check);
  if (check && changed.length) throw new Error("Out of date: " + changed.join(", "));
}
if (process.argv[1]?.endsWith("bb2unity.mjs")) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
