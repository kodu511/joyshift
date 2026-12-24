// Puts the DualSense together from a finished model (see models/dualsense/).
// Its parts are already in place; this makes them move and light up.
import * as THREE from 'three';
import { clearMaterial, modelMaterial } from './materials.js';
import { Spring } from './physics.js';

const middle = geometry => { geometry.computeBoundingBox(); return geometry.boundingBox.getCenter(new THREE.Vector3()); };

/** Adds the parts to a controller. `kit` comes from buildPad. */
export function dualsense(look, { parts: shapes, maps }, { root, shadowed, add, lead }) {
  const at = Object.fromEntries(Object.entries(shapes).map(([name, g]) => [name, middle(g)]));
  // The grid stays clear of the controls.
  const contacts = [
    ...['a', 'b', 'x', 'y'].map(n => [at[n].x, at[n].y, 0.55, 0]), ...['up', 'down', 'left', 'right'].map(n => [at[n].x, at[n].y, 0.5, 0]),
    ...['view', 'menu'].map(n => [at[n].x, at[n].y + 0.12, 0.42, 0]),
  ];
  const paint = kind => modelMaterial(look, maps, kind, contacts);
  shadowed(shapes.body, paint('shell'));
  shadowed(shapes.touchpad, paint('pad'));

  /** A part that moves around `pivot`. */
  const moving = (names, pivot, kind) => {
    const g = new THREE.Group(); g.position.copy(pivot); root.add(g);
    const meshes = names.map(name => {
      const clear = name.endsWith('-clear'), m = shadowed(shapes[name], clear ? clearMaterial() : paint(kind), g);
      m.position.copy(pivot).negate(); if (clear) m.castShadow = false;
      return m;
    });
    return [g, meshes[0]];
  };
  const above = (name, x = 0, y = 0, z = 0.2) => at[name].clone().add(new THREE.Vector3(x, y, z));

  for (const name of ['a', 'b', 'x', 'y']) {
    const [g, disc] = moving([name, name + '-clear'], at[name], 'key'), rest = g.position.z;
    add(name, { spot: above(name, ...lead[name]), lit: [disc], move: v => { g.position.z = rest - 0.14 * v; } });
  }
  for (const [name, x, y] of [['up', 0, 0.3], ['down', 0, -0.3], ['left', -0.3, 0], ['right', 0.3, 0]]) {
    const [g, face] = moving([name, name + '-clear'], at[name], 'key'), rest = g.position.z;
    add(name, { spot: above(name, x, y, 0.15), lit: [face], move: v => { g.position.z = rest - 0.12 * v; } });
  }
  for (const [name, x] of [['view', -0.15], ['menu', 0.15]]) {
    const [g, cap] = moving([name], at[name], 'plain'), rest = g.position.z;
    add(name, { spot: above(name, x), lit: [cap], move: v => { g.position.z = rest - 0.1 * v; } });
  }
  {
    const [g, mark] = moving(['home'], at.home, 'black'), rest = g.position.z;
    add('home', { spot: above('home'), lit: [mark], move: v => { g.position.z = rest - 0.06 * v; } });
  }
  for (const name of ['ls', 'rs']) {
    const { min, max } = shapes[name].boundingBox, ball = min.z + (max.x - min.x) / 2; // the middle of the ball it turns on
    const [g, cap] = moving([name], new THREE.Vector3(at[name].x, at[name].y, ball), 'black');
    const tilt = [new Spring(520, 11), new Spring(520, 11)];
    add(name, {
      spot: above(name, 0, 0, 1.2), lit: [cap], tilt,
      move: v => { g.position.z = ball - 0.16 * v; g.rotation.set(-tilt[1].value * 0.36, tilt[0].value * 0.36, 0); },
    });
  }
  for (const [side, bumper, trigger] of [[-1, 'lb', 'lt'], [1, 'rb', 'rt']]) {
    const [b, key] = moving([bumper], at[bumper], 'black'), rest = b.position.clone();
    add(bumper, { spot: above(bumper, side * 0.4, 0.3, 0.6), lit: [key], move: v => { b.position.set(rest.x, rest.y - 0.12 * v, rest.z - 0.05 * v); } });
    const { min, max } = shapes[trigger].boundingBox;
    const [t, paddle] = moving([trigger], new THREE.Vector3(at[trigger].x, min.y + (max.y - min.y) * 0.35, max.z), 'black'); // it hangs from its front edge
    add(trigger, { spot: above(trigger, side * 0.2, 0.9, 0.2), lit: [paddle], analog: true, move: v => { t.rotation.x = -0.24 * v; } });
  }
}
