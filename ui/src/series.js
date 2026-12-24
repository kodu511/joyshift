// Puts the Xbox Series X|S controller together from a finished model (see models/xbox/).
// Its parts are already in place; this paints them and makes them move and light up.
import * as THREE from 'three';
import { clearMaterial, plasticMaterial, satin } from './materials.js';
import { Spring } from './physics.js';

const middle = geometry => { geometry.computeBoundingBox(); return geometry.boundingBox.getCenter(new THREE.Vector3()); };

/** A picture for a part, drawn in centimeters around its middle. `size` is how wide the picture is. */
function picture(back, size, draw) {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d'); g.fillStyle = back; g.fillRect(0, 0, 512, 512);
  g.translate(256, 256); g.scale(512 / size, 512 / size); g.lineCap = 'round'; g.lineJoin = 'round';
  draw(g);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 16;
  return t;
}
/** Lays a picture onto a part from the front, or from above. */
function project(geometry, size, [x, y], above = false) {
  const p = geometry.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = (p.getX(i) - x) / size + 0.5; uv[i * 2 + 1] = ((above ? -p.getZ(i) : p.getY(i)) - y) / size + 0.5; }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

const lines = (g, ...all) => { g.beginPath(); for (const points of all) points.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); };
const ICONS = {
  view: g => { lines(g, [[-0.15, 0.03], [-0.15, -0.13], [0.06, -0.13], [0.06, -0.09]], [[-0.15, 0.03], [-0.1, 0.03]]); g.strokeRect(-0.06, -0.05, 0.21, 0.17); },
  menu: g => lines(g, [[-0.14, -0.1], [0.14, -0.1]], [[-0.14, 0], [0.14, 0]], [[-0.14, 0.1], [0.14, 0.1]]),
  share: g => lines(g, [[-0.09, -0.05], [-0.17, -0.05], [-0.17, 0.11], [0.17, 0.11], [0.17, -0.05], [0.09, -0.05]], [[0, 0.04], [0, -0.13]], [[-0.05, -0.08], [0, -0.13], [0.05, -0.08]]),
};
/** The cut between the four pieces of the ball. */
const cross = g => {
  for (const s of [-1, 1]) {
    g.beginPath();
    g.moveTo(0, -0.2); g.quadraticCurveTo(0.23 * s, -0.36, 0.38 * s, -0.4); g.lineTo(0.43 * s, -0.45); g.lineTo(0.5 * s, -0.36); g.lineTo(0.4 * s, -0.31);
    g.quadraticCurveTo(0.24 * s, -0.24, 0.095 * s, -0.11);
    g.bezierCurveTo(0.3 * s, 0.1, 0.42 * s, 0.32, 0.43 * s, 0.4); g.lineTo(0.42 * s, 0.52); g.lineTo(0.36 * s, 0.52); g.lineTo(0.385 * s, 0.4);
    g.bezierCurveTo(0.3 * s, 0.2, 0.13 * s, 0.03, 0, -0.02); g.closePath(); g.fill();
  }
};

/** Adds the parts to a controller. `kit` comes from buildPad. */
export function series(look, shapes, { root, shadowed, add, parts, lead }) {
  const { paint } = look, at = Object.fromEntries(Object.entries(shapes).map(([name, g]) => [name, middle(g)]));
  // The grid stays clear of the controls.
  const contacts = [
    ...['a', 'b', 'x', 'y'].map(n => [at[n + '-base'].x, at[n + '-base'].y, 0.57, 0.35]), ...['view', 'menu'].map(n => [at[n].x, at[n].y, 0.37, 0.35]),
    [at.share.x - 0.18, at.share.y, 0.26, 0.2], [at.share.x + 0.18, at.share.y, 0.26, 0.2], [at.home.x, at.home.y, 0.55, 0.25],
    [at.dpad.x, at.dpad.y, 1.32, 0.3], [at['ls-ring'].x, at['ls-ring'].y, 1.02, 0.3], [at['rs-ring'].x, at['rs-ring'].y, 1.02, 0.3],
  ];
  const plastic = kind => plasticMaterial(look, kind, contacts);
  for (const name of ['front', 'grips', 'rear', 'bridge']) shadowed(shapes[name], plastic(name));
  shadowed(shapes.inside, satin(paint.inside));

  /** A part that moves around `pivot`, made of [shape, material] pairs. */
  const moving = (pivot, ...pairs) => {
    const g = new THREE.Group(); g.position.copy(pivot); root.add(g);
    return [g, ...pairs.map(([name, material]) => { const m = shadowed(shapes[name], material, g); m.position.copy(pivot).negate(); return m; })];
  };
  const above = (name, x = 0, y = 0, z = 0.2) => at[name].clone().add(new THREE.Vector3(x, y, z));

  for (const name of ['a', 'b', 'x', 'y']) {
    const [g, base, letter, cap] = moving(at[name], [name + '-base', satin(paint.button)], [name, new THREE.MeshBasicMaterial({ color: paint.letters[name], toneMapped: false })], [name + '-clear', clearMaterial()]);
    letter.castShadow = cap.castShadow = false;
    const rest = g.position.z;
    add(name, { spot: above(name + '-base', ...lead[name]), lit: [base], mark: letter, move: v => { g.position.z = rest - 0.16 * v; } });
  }
  for (const [name, x] of [['view', -0.2], ['menu', 0.2], ['share', 0]]) {
    project(shapes[name], 1, [at[name].x, at[name].y]);
    const map = picture(paint.small[0], 1, g => { g.strokeStyle = paint.smallMark; g.lineWidth = 0.028; ICONS[name](g); });
    const material = satin(['#ffffff', paint.small[1]]); material.map = map;
    const [g, cap] = moving(at[name], [name, material]), rest = g.position.z;
    if (name !== 'share') add(name, { spot: above(name, x), lit: [cap], move: v => { g.position.z = rest - 0.09 * v; } });
  }
  {
    project(shapes.home, 1.08, [at.home.x, at.home.y]);
    const material = satin(['#ffffff', 0.32]);
    material.map = picture(paint.home, 1.08, g => { g.fillStyle = paint.homeMark; g.scale(1.03, 1.03); cross(g); });
    const [g, cap] = moving(at.home, ['home', material]), rest = g.position.z;
    add('home', { spot: above('home'), lit: [cap], move: v => { g.position.z = rest - 0.07 * v; } });
  }
  for (const [name, slot] of [['ls', 'x'], ['rs', 'y']]) {
    shadowed(shapes[name + '-ring'], plastic('ring-' + slot)).castShadow = false;
    const { min } = shapes[name].boundingBox, ball = min.z - 0.1;
    const [g, cap] = moving(new THREE.Vector3(at[name].x, at[name].y, ball), [name, plastic('stick')]);
    cap.material.userData.spot.value.set(at[name].x, at[name].y, shapes[name].boundingBox.max.z);
    const tilt = [new Spring(520, 11), new Spring(520, 11)];
    add(name, {
      spot: above(name, 0, 0, 0.5), lit: [cap], tilt,
      move: v => { g.position.z = ball - 0.13 * v; g.rotation.set(-tilt[1].value * 0.34, tilt[0].value * 0.34, 0); },
    });
  }
  { // The D-pad leans toward the pressed side.
    const [g] = moving(new THREE.Vector3(at.dpad.x, at.dpad.y, 0), ['dpad', satin(paint.dpad)]);
    const lean = () => g.rotation.set((parts.down.press.value - parts.up.press.value) * 0.09, (parts.right.press.value - parts.left.press.value) * 0.09, 0);
    for (const [name, dx, dy] of [['up', 0, 1], ['down', 0, -1], ['left', -1, 0], ['right', 1, 0]]) {
      // A light over the pressed arm.
      const arrow = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.62), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, toneMapped: false, depthWrite: false }));
      arrow.position.set(dx * 0.79, dy * 0.79, 0.335); arrow.rotation.order = 'ZXY'; arrow.rotation.z = Math.atan2(-dx, dy); arrow.rotation.x = 0.21; g.add(arrow);
      add(name, { spot: new THREE.Vector3(at.dpad.x + dx * 0.95, at.dpad.y + dy * 0.95, 0.4), arrow, move: lean });
    }
  }
  for (const [side, bumper, trigger] of [[-1, 'lb', 'lt'], [1, 'rb', 'rt']]) {
    const [b, key] = moving(at[bumper], [bumper, plastic('bumper')]), rest = b.position.clone(); key.receiveShadow = false;
    add(bumper, { spot: above(bumper, side * 0.7, 0.2, 0.5), lit: [key], move: v => { b.position.set(rest.x, rest.y - 0.11 * v, rest.z - 0.04 * v); } });
    const { max } = shapes[trigger].boundingBox;
    const [t, paddle] = moving(new THREE.Vector3(at[trigger].x, 2.8, max.z), [trigger, plastic('trigger')]); paddle.receiveShadow = false;
    add(trigger, { spot: above(trigger, side * 0.2, 0.9, 0.2), lit: [paddle], analog: true, move: v => { t.rotation.x = -0.24 * v; } });
  }
}
