// Reads the triangles that sculpt.mjs made from body.js.
import * as THREE from 'three';

export const SCALE = 3200; // positions are stored as whole numbers, this many to one unit

/** For each part: vertex and index counts, positions, normals, triangle corners. */
export async function loadShapes(look) {
  const data = await (await fetch(look.form + '.bin')).arrayBuffer();
  let at = 0;
  const take = (Kind, count) => { const a = new Kind(data, at, count); at += a.byteLength; return a; };
  const read = () => {
    const [vertices, corners] = take(Uint32Array, 2), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(take(Int16Array, vertices * 3), v => v / SCALE), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(take(Int16Array, vertices * 3), 3, true));
    g.setIndex(new THREE.BufferAttribute(take(Uint32Array, corners), 1));
    return g;
  };
  return { body: read(), bumper: read(), trigger: read(), cross: read() };
}

/** The left version of a right-hand part. */
export function mirrored(shape) {
  const g = shape.clone();
  for (const name of ['position', 'normal']) { const a = g.attributes[name].array; for (let i = 0; i < a.length; i += 3) a[i] = -a[i]; }
  const corners = g.index.array;
  for (let i = 0; i < corners.length; i += 3) [corners[i], corners[i + 1]] = [corners[i + 1], corners[i]];
  return g;
}
