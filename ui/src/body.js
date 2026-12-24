// Sculpts the controller. An outline is inflated into a solid, then wells and
// recesses are carved out of it. Everything is a formula (a distance field:
// how far a point is from the surface), turned into triangles by sculpt.mjs.
import * as THREE from 'three';

export const SPOT = {
  leftStick: [-4.4, 1.3], rightStick: [2.3, -0.85], dpad: [-2.3, -0.85], face: [4.4, 1.3],
  view: [-1.15, 1.22], menu: [1.15, 1.22], home: [0, 2.78],
};
export const WELL = 1.27;
export const DISH = 1.34;

const len = Math.hypot;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mix = (a, b, t) => a + (b - a) * t;
const blend = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k / 4; };
const carve = (a, b, k) => -blend(-a, -b, k);

// ---- The outline ------------------------------------------------------------

// Right half, from the middle of the top edge round to the middle of the arch.
const HALF = [
  [0, 3.8], [1.5, 3.79], [3.0, 3.7], [4.3, 3.38], [5.45, 2.72], [6.35, 1.65], [6.95, 0.2], [7.35, -1.5], [7.6, -3.2],
  [7.5, -4.6], [6.95, -5.55], [6.1, -5.75], [5.3, -5.2], [4.65, -4.2], [3.9, -3.3], [2.9, -2.85], [1.5, -2.72],
];
const outline = (() => {
  const points = [...HALF, ...HALF.slice(1).reverse().map(([x, y]) => [-x, y])].map(p => new THREE.Vector2(...p));
  points.splice(HALF.length, 0, new THREE.Vector2(0, -2.7));
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(p.x, p.y, 0)), true, 'centripetal');
  return curve.getSpacedPoints(420).slice(0, 420).map(p => [p.x, p.y]);
})();

const G = { x: -9, y: -8, step: 0.15, nx: 121, ny: 90 };
/** Distance inside the outline on a grid. It is exact near the edge and has no ridges further in. */
const inside = (() => {
  const out = new Float32Array(G.nx * G.ny), n = outline.length;
  const ds = len(outline[1][0] - outline[0][0], outline[1][1] - outline[0][1]);
  for (let j = 0; j < G.ny; j++) for (let i = 0; i < G.nx; i++) {
    const x = G.x + i * G.step, y = G.y + j * G.step;
    let near = 1e9, sum = 0, odd = false;
    for (let k = 0; k < n; k++) {
      const [ax, ay] = outline[k], [bx, by] = outline[(k + 1) % n], ex = bx - ax, ey = by - ay;
      const t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey), 0, 1);
      const r2 = (x - ax - ex * t) ** 2 + (y - ay - ey * t) ** 2;
      near = Math.min(near, r2); sum += ds / (r2 * r2 + 1e-9);
      if (ay > y !== by > y && x < ex * (y - ay) / ey + ax) odd = !odd;
    }
    near = Math.sqrt(near);
    const smooth = (2 * sum / Math.PI) ** (-1 / 3), t = clamp((near - 0.3) / 0.5, 0, 1);
    out[j * G.nx + i] = (odd ? 1 : -1) * mix(near, smooth, t * t * (3 - 2 * t));
  }
  return out;
})();
function insideAt(x, y) { // cubic, so highlights run smoothly over the surface
  const u = clamp((x - G.x) / G.step, 1, G.nx - 3.001), v = clamp((y - G.y) / G.step, 1, G.ny - 3.001);
  const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
  const w = t => [(1 - t) ** 3 / 6, (3 * t ** 3 - 6 * t * t + 4) / 6, (-3 * t ** 3 + 3 * t * t + 3 * t + 1) / 6, t ** 3 / 6];
  const wx = w(a), wy = w(b);
  let s = 0;
  for (let q = 0; q < 4; q++) { const row = (j + q - 1) * G.nx + i - 1; s += wy[q] * (wx[0] * inside[row] + wx[1] * inside[row + 1] + wx[2] * inside[row + 2] + wx[3] * inside[row + 3]); }
  return s;
}

// ---- The solid ----------------------------------------------------------------

/** The grips bend away from the player. Also used by the paint, in materials.js. */
export const middle = y => -0.03 * Math.max(0, -y) ** 2;

function shell(x, y, z) {
  const depth = z - middle(y), edge = 1 - Math.min(insideAt(x, y) / 2.15, 1);
  const thick = depth > 0 ? 1.62 - 0.0085 * x * x - 0.007 * y * y : 1.95;
  return (len(depth / thick, edge) - 1) * 1.6;
}
const disc = (x, y, z, [cx, cy], r, floor, k) => carve(len(x - cx, y - cy) - r, floor - z, k);
function slab(x, y, z, a, b, c, r) {
  const qx = Math.abs(x) - a + r, qy = Math.abs(y) - b + r, qz = Math.abs(z) - c + r;
  return len(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
}

/** The face without its holes, so parts can sit on it. */
export function faceHeight(x, y) {
  let lo = 0, hi = 3;
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (shell(x, y, m) > 0) hi = m; else lo = m; }
  return lo;
}
/** The way the face points at a spot, as a rotation for parts that lie on it. */
export function faceTilt([x, y], reach = 1) {
  const dx = (faceHeight(x + reach, y) - faceHeight(x - reach, y)) / reach / 2, dy = (faceHeight(x, y + reach) - faceHeight(x, y - reach)) / reach / 2;
  return [Math.atan(dy), -Math.atan(dx), 0];
}

const heights = Object.fromEntries(Object.entries(SPOT).map(([k, s]) => [k, faceHeight(...s)]));
// The black shoulder keys sit behind the white front, from the panel to the corners.
const shoulder = (x, y, z) => slab(x - 4.95, y - 3.35, z + 0.6, 2.05, 1.45, 0.72, 0.18);

function body(x, y, z) {
  let d = shell(x, y, z);
  if (z > 0) {
    d = carve(d, -disc(x, y, z, SPOT.leftStick, WELL, heights.leftStick - 0.62, 0.1), 0.13);
    d = carve(d, -disc(x, y, z, SPOT.rightStick, WELL, heights.rightStick - 0.62, 0.1), 0.13);
    // The D-pad stands in a shallow round dish.
    d = carve(d, 5.4 - len(x - SPOT.dpad[0], y - SPOT.dpad[1], z - heights.dpad - 5.23), 0.1);
  }
  return carve(d, -Math.max(shoulder(Math.abs(x), y, z) - 0.05, -shell(x, y, z) - 0.55), 0.13);
}
const bumper = (x, y, z) => carve(shell(x, y, z) - 0.1, shoulder(x, y, z), 0.12);
const trigger = (x, y, z) => {
  // A wide paddle that follows the slope of the corner, flat in front.
  const u = x - 4.9, back = z + 1.75, top = 3.42 - 0.3 * u - 0.12 * u * u + 0.05 * back * back;
  const d = slab(u, y - top + 1.2, back, 1.65, 1.2, 1.15, 0.68);
  return carve(d, z + 1.36, 0.3);
};
const cross = (x, y, z) => {
  const arm = 1.2, wide = 0.43, r = 0.13, rise = 0.17 * Math.min(1.44, x * x + y * y);
  let d = blend(slab(x, y, z, arm, wide, 0.42, r), slab(x, y, z, wide, arm, 0.42, r), 0.12);
  d = carve(d, z - 0.24 - rise * 0.75, 0.1); // the arms rise toward their tips
  return carve(d, 0.62 - len(x, y, z - 0.78), 0.08);
};

// ---- Triangles ------------------------------------------------------------------

/** Surface nets: one vertex per grid cell the surface crosses, joined into quads. */
function mesh(field, min, max, step) {
  const BLOCK = 6;
  const [nx, ny, nz] = min.map((m, i) => Math.ceil((max[i] - m) / step / BLOCK) * BLOCK + 1), at = (i, j, k) => i + nx * (j + ny * k);
  const value = new Float32Array(nx * ny * nz).fill(NaN), index = new Int32Array(nx * ny * nz).fill(-1);
  const sample = (i, j, k) => { const a = at(i, j, k); return Number.isNaN(value[a]) ? value[a] = field(min[0] + i * step, min[1] + j * step, min[2] + k * step) : value[a]; };
  const position = [], normal = [], faces = [], active = [], e = 0.02, reach = BLOCK * step * 1.6;
  // Look closely only at blocks that the surface can pass through.
  for (let k = 0; k < nz - 1; k += BLOCK) for (let j = 0; j < ny - 1; j += BLOCK) for (let i = 0; i < nx - 1; i += BLOCK)
    if (Math.abs(field(min[0] + (i + BLOCK / 2) * step, min[1] + (j + BLOCK / 2) * step, min[2] + (k + BLOCK / 2) * step)) < reach)
      for (let c = 0; c < BLOCK ** 3; c++) active.push([i + c % BLOCK, j + Math.floor(c / BLOCK) % BLOCK, k + Math.floor(c / BLOCK / BLOCK)]);

  const v = new Float32Array(8);
  for (const [i, j, k] of active) {
    let below = 0;
    for (let c = 0; c < 8; c++) { v[c] = sample(i + (c & 1), j + (c >> 1 & 1), k + (c >> 2)); below += v[c] < 0; }
    if (below === 0 || below === 8) continue;
    let count = 0, sx = 0, sy = 0, sz = 0;
    for (let c = 0; c < 8; c++) for (let axis = 0; axis < 3; axis++) {
      if (c >> axis & 1) continue;
      const o = c | 1 << axis, va = v[c], vb = v[o];
      if (va < 0 === vb < 0) continue;
      const t = va / (va - vb);
      sx += (c & 1) + (axis === 0 ? t : 0); sy += (c >> 1 & 1) + (axis === 1 ? t : 0); sz += (c >> 2) + (axis === 2 ? t : 0); count++;
    }
    let x = min[0] + (i + sx / count) * step, y = min[1] + (j + sy / count) * step, z = min[2] + (k + sz / count) * step, gx, gy, gz;
    for (let pass = 0; pass < 3; pass++) { // pull the vertex onto the surface
      const d = field(x, y, z);
      gx = field(x + e, y, z) - field(x - e, y, z); gy = field(x, y + e, z) - field(x, y - e, z); gz = field(x, y, z + e) - field(x, y, z - e);
      const g = len(gx, gy, gz) || 1; gx /= g; gy /= g; gz /= g;
      if (pass < 2) { const m = clamp(d * 2 * e / g, -step * 0.6, step * 0.6); x -= gx * m; y -= gy * m; z -= gz * m; }
    }
    index[at(i, j, k)] = position.length / 3;
    position.push(x, y, z); normal.push(gx, gy, gz);
  }
  const quad = (a, b, c, d, flip) => { if (a >= 0 && b >= 0 && c >= 0 && d >= 0) flip ? faces.push(a, c, b, a, d, c) : faces.push(a, b, c, a, c, d); };
  for (const [i, j, k] of active) {
    if (!i || !j || !k) continue;
    const s = sample(i, j, k) < 0;
    if (s !== sample(i + 1, j, k) < 0) quad(index[at(i, j - 1, k - 1)], index[at(i, j, k - 1)], index[at(i, j, k)], index[at(i, j - 1, k)], !s);
    if (s !== sample(i, j + 1, k) < 0) quad(index[at(i - 1, j, k - 1)], index[at(i - 1, j, k)], index[at(i, j, k)], index[at(i, j, k - 1)], !s);
    if (s !== sample(i, j, k + 1) < 0) quad(index[at(i - 1, j - 1, k)], index[at(i, j - 1, k)], index[at(i, j, k)], index[at(i - 1, j, k)], !s);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(faces);
  return g;
}

export const bodyShape = () => mesh(body, [-8.4, -7.4, -4.6], [8.4, 4.7, 2], 0.08);
// Right-hand versions. The left ones are mirrored.
export const bumperShape = () => mesh(bumper, [2.6, 1.4, -1.8], [7.6, 4.6, 0.6], 0.05);
export const triggerShape = () => mesh(trigger, [3.0, 0.6, -3.2], [6.8, 4.4, -1.1], 0.045);
export const crossShape = () => mesh(cross, [-1.4, -1.4, -0.6], [1.4, 1.4, 0.6], 0.035);
