// Sculpts the controller. The shape is a formula (a signed distance field:
// how far a point is from the surface), turned into triangles at start-up.
import * as THREE from 'three';

export const SPOT = {
  leftStick: [-4.35, 1.95],
  rightStick: [2.3, -0.5],
  dpad: [-2.3, -0.5],
  face: [4.35, 1.95],
  view: [-1.05, 2.0],
  menu: [1.05, 2.0],
  home: [0, 3.05],
};
export const WELL = 1.24;

const len = Math.hypot;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const blend = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k / 4; };
const carve = (a, b, k) => -blend(-a, -b, k);

function ellipsoid(x, y, z, a, b, c) {
  const k0 = len(x / a, y / b, z / c), k1 = len(x / a / a, y / b / b, z / c / c);
  return k1 === 0 ? -Math.min(a, b, c) : k0 * (k0 - 1) / k1;
}
function box(x, y, z, a, b, c, r) {
  const qx = Math.abs(x) - a + r, qy = Math.abs(y) - b + r, qz = Math.abs(z) - c + r;
  return len(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
}
function cone(x, y, z, a, b, ra, rb) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
  return len(x - a[0] - dx * t, y - a[1] - dy * t, z - a[2] - dz * t) - ra - (rb - ra) * t;
}

function shell(px, y, z) {
  const x = Math.abs(px);
  let d = blend(box(x, y - 0.75, z, 4.2, 3.15, 1.25, 0.85), ellipsoid(x - 4.35, y - 1.45, z, 3.15, 2.85, 1.6), 0.9);
  d = blend(d, cone(x, y, z, [5.3, 0.6, -0.15], [6.75, -4.5, -1.0], 1.95, 1.0), 1.3);
  return carve(d, z - 1.42 + 0.011 * (x * x + (y - 1) * (y - 1)), 0.55); // the slightly domed face
}
const well = (x, y, z, [cx, cy], r, floor) => carve(len(x - cx, y - cy) - r, floor - z, 0.18);

function body(x, y, z) {
  let d = shell(x, y, z);
  d = carve(d, -well(x, y, z, SPOT.leftStick, WELL, 0.35), 0.16);
  d = carve(d, -well(x, y, z, SPOT.rightStick, WELL, 0.35), 0.16);
  d = carve(d, -well(x, y, z, SPOT.dpad, 1.42, 1.0), 0.22);
  // A recess that the bumpers sit in.
  return carve(d, -Math.max(bumperZone(Math.abs(x), y, z) - 0.07, -shell(x, y, z) - 0.3), 0.12);
}
const bumperZone = (x, y, z) => box(x - 4.35, y - 4.4, z + 0.1, 2.6, 1.3, 1.2, 0.4);
const bumper = side => (x, y, z) =>
  carve(shell(x, y, z) - 0.07, bumperZone(x * side, y, z), 0.16);
const trigger = side => (x, y, z) => {
  const u = x * side - 4.5;
  const d = ellipsoid(u, y - 2.75, z + 1.45, 1.75, 2.0, 1.35);
  return carve(d, 2.4 - y, 0.4);
};

/** The height of the front face at a point, so parts can sit on it. */
export function faceHeight(x, y) {
  let lo = 0, hi = 3;
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (shell(x, y, m) > 0) hi = m; else lo = m; }
  return lo;
}

/** Surface nets: one vertex per grid cell the surface crosses, joined into quads. */
function mesh(field, min, max, step) {
  const n = min.map((m, i) => Math.ceil((max[i] - m) / step) + 1);
  const [nx, ny, nz] = n, at = (i, j, k) => i + nx * (j + ny * k);
  const value = new Float32Array(nx * ny * nz), index = new Int32Array(nx * ny * nz).fill(-1);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    value[at(i, j, k)] = field(min[0] + i * step, min[1] + j * step, min[2] + k * step);

  const position = [], normal = [], faces = [], e = 0.012;
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let count = 0, sx = 0, sy = 0, sz = 0;
    for (let c = 0; c < 8; c++) for (let axis = 0; axis < 3; axis++) {
      if (c >> axis & 1) continue;
      const a = [c & 1, c >> 1 & 1, c >> 2 & 1], b = a.slice(); b[axis] = 1;
      const va = value[at(i + a[0], j + a[1], k + a[2])], vb = value[at(i + b[0], j + b[1], k + b[2])];
      if (va < 0 === vb < 0) continue;
      const t = va / (va - vb);
      sx += a[0] + (b[0] - a[0]) * t; sy += a[1] + (b[1] - a[1]) * t; sz += a[2] + (b[2] - a[2]) * t; count++;
    }
    if (!count) continue;
    let x = min[0] + (i + sx / count) * step, y = min[1] + (j + sy / count) * step, z = min[2] + (k + sz / count) * step;
    let gx, gy, gz;
    for (let pass = 0; pass < 3; pass++) { // pull the vertex exactly onto the surface
      const d = field(x, y, z);
      gx = field(x + e, y, z) - field(x - e, y, z); gy = field(x, y + e, z) - field(x, y - e, z); gz = field(x, y, z + e) - field(x, y, z - e);
      const g = len(gx, gy, gz) || 1; gx /= g; gy /= g; gz /= g;
      if (pass < 2) { const m = clamp(d, -step / 2, step / 2); x -= gx * m; y -= gy * m; z -= gz * m; }
    }
    index[at(i, j, k)] = position.length / 3;
    position.push(x, y, z); normal.push(gx, gy, gz);
  }
  const quad = (a, b, c, d, flip) => flip ? faces.push(a, c, b, a, d, c) : faces.push(a, b, c, a, c, d);
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const v = value[at(i, j, k)] < 0;
    if (v !== value[at(i + 1, j, k)] < 0) quad(index[at(i, j - 1, k - 1)], index[at(i, j, k - 1)], index[at(i, j, k)], index[at(i, j - 1, k)], !v);
    if (v !== value[at(i, j + 1, k)] < 0) quad(index[at(i - 1, j, k - 1)], index[at(i - 1, j, k)], index[at(i, j, k)], index[at(i, j, k - 1)], !v);
    if (v !== value[at(i, j, k + 1)] < 0) quad(index[at(i - 1, j - 1, k)], index[at(i, j - 1, k)], index[at(i, j, k)], index[at(i - 1, j, k)], !v);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(faces);
  return g;
}

/** Which way the face points at a spot, as a rotation for parts that lie on it. */
export const faceTilt = ([x, y]) => [-0.022 * (y - 1), 0.022 * x, 0];

export const bodyShape = () => mesh(body, [-8.6, -6, -2.6], [8.6, 5, 2], 0.09);
export const bumperShape = side => mesh(bumper(side), side > 0 ? [1.4, 2.6, -1.8] : [-7.6, 2.6, -1.8], side > 0 ? [7.6, 5, 1.8] : [-1.4, 5, 1.8], 0.07);
export const triggerShape = side => mesh(trigger(side), side > 0 ? [2.6, 1.9, -3.2] : [-6.4, 1.9, -3.2], side > 0 ? [6.4, 5.8, 0.5] : [-2.6, 5.8, 0.5], 0.09);
