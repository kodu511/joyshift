// Reads the triangles that sculpt.mjs made from body.js, and the finished models that the scripts in models/ made.
import * as THREE from 'three';

export const SCALE = 3200; // positions are stored as whole numbers, this many to one unit

const DUALSENSE = ['a', 'a-clear', 'b', 'b-clear', 'body', 'down', 'down-clear', 'home', 'lb', 'left', 'left-clear', 'ls', 'lt', 'menu',
  'rb', 'right', 'right-clear', 'rs', 'rt', 'touchpad', 'up', 'up-clear', 'view', 'x', 'x-clear', 'y', 'y-clear'];
const SERIES = ['a', 'a-base', 'a-clear', 'b', 'b-base', 'b-clear', 'bridge', 'dpad', 'front', 'grips', 'home', 'inside', 'lb', 'ls', 'ls-ring', 'lt', 'menu',
  'rb', 'rear', 'rs', 'rs-ring', 'rt', 'share', 'view', 'x', 'x-base', 'x-clear', 'y', 'y-base', 'y-clear'];

const loaded = {};
/** The shapes that a look needs. Looks with the same form share them. */
export const loadShapes = ({ form }) => loaded[form] ??= form === 'dualsense' ? dualsense() : read(form, form === 'series' ? SERIES : ['body', 'bumper', 'trigger', 'cross']);

async function dualsense() {
  const loader = new THREE.TextureLoader();
  const picture = async name => {
    const t = await loader.loadAsync(`dualsense-${name}.webp`);
    t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
    return t;
  };
  const [parts, color, normal, finish] = await Promise.all([read('dualsense', DUALSENSE, true), picture('color'), picture('normal'), picture('finish')]);
  color.colorSpace = THREE.SRGBColorSpace;
  return { parts, maps: { color, normal, finish } };
}

/** For each part: vertex and index counts, positions, normals, places in the picture, triangle corners. */
async function read(file, names, pictures = false) {
  const data = await (await fetch(file + '.bin')).arrayBuffer();
  let at = 0;
  const take = (Kind, count) => { const a = new Kind(data, at, count); at += a.byteLength; return a; };
  const part = () => {
    const [vertices, corners] = take(Uint32Array, 2), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(take(Int16Array, vertices * 3), v => v / SCALE), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(take(Int16Array, vertices * 3), 3, true));
    if (pictures) g.setAttribute('uv', new THREE.BufferAttribute(take(Uint16Array, vertices * 2), 2, true));
    g.setIndex(new THREE.BufferAttribute(take(Uint32Array, corners), 1));
    return g;
  };
  return Object.fromEntries(names.map(name => [name, part()]));
}

/** The left version of a right-hand part. */
export function mirrored(shape) {
  const g = shape.clone();
  for (const name of ['position', 'normal']) { const a = g.attributes[name].array; for (let i = 0; i < a.length; i += 3) a[i] = -a[i]; }
  const corners = g.index.array;
  for (let i = 0; i < corners.length; i += 3) [corners[i], corners[i + 1]] = [corners[i + 1], corners[i]];
  return g;
}
