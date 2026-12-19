import { renderTriangles } from "./voxel_render.mjs";

// Rigid pieces share an atlas. Transform vertices and normals from box-local space.
export function studioPolygons(mesh, rest, posed) {
  const texture = mesh.maps ? { ...mesh.atlas, rgba: mesh.maps.studio, lit: true } : mesh.atlas;
  return mesh.faces.map(face => {
    const start = rest[face.box].cf, end = posed[face.box].cf;
    const rotate = v => [0,1,2].map(i => end[3+i*3]*v[0]+end[4+i*3]*v[1]+end[5+i*3]*v[2]);
    const p = start === end ? face.world : face.local.map(v => rotate(v).map((x,i) => x+end[i]));
    return { p, n: start === end ? face.n : rotate(face.localN), uv: face.uv, texture, neon: face.mat === "neon",opacity:face.opacity };
  });
}

export function studioFrame(mesh, rest, posed, camera, opts) {
  const polygons=studioPolygons(mesh,rest,posed);
  if (opts.effects) polygons.push(...opts.effects);
  return renderTriangles(polygons, camera, { bloom: true, ...opts });
}
