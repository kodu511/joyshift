// The 3D controller: its parts, and how they move.
import * as THREE from 'three';
import { SPOT, bodyShape, bumperShape, triggerShape, faceHeight, faceTilt } from './body.js';
import { Spring } from './physics.js';

export const SIGNAL = '#ff6a2b';
const FACE = { a: '#35a862', b: '#e2453c', x: '#2f7de1', y: '#f0b323' };
const PLAYSTATION = { a: '#6f9be8', b: '#e2453c', x: '#e07fb8', y: '#3bb594' };
const REST_TILT = 0.12;

const matte = (color, roughness, extra) => new THREE.MeshPhysicalMaterial({ color, roughness, metalness: 0, ...extra });

/** A round button with a softly rounded edge, standing along z. */
function puck(radius, height, dome = 0.06) {
  const r = 0.1, points = [new THREE.Vector2(0, height + dome)];
  for (let i = 1; i <= 6; i++) { const x = (radius - r) * i / 6; points.push(new THREE.Vector2(x, height + dome * (1 - (x / radius) ** 2))); }
  for (let i = 1; i <= 6; i++) { const a = Math.PI / 2 * (1 - i / 6); points.push(new THREE.Vector2(radius - r + r * Math.cos(a), height - r + r * Math.sin(a))); }
  points.push(new THREE.Vector2(radius, -0.6));
  return new THREE.LatheGeometry(points.reverse(), 48).rotateX(Math.PI / 2);
}

function stickShape() {
  const p = [[0, 1.02], [0.45, 1.05], [0.68, 1.13], [0.8, 1.21], [0.9, 1.23], [0.98, 1.17], [1.0, 1.06], [0.97, 0.94], [0.86, 0.84], [0.6, 0.72], [0.5, 0.5], [0.52, 0.1], [0.75, -0.2], [1.12, -0.45]];
  const curve = new THREE.SplineCurve(p.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.LatheGeometry(curve.getPoints(70).map(v => new THREE.Vector2(Math.max(0, v.x), v.y)).reverse(), 64).rotateX(Math.PI / 2);
}

function crossShape() {
  const w = 0.42, l = 1.12, s = new THREE.Shape();
  [[-w, l], [w, l], [w, w], [l, w], [l, -w], [w, -w], [w, -l], [-w, -l], [-w, -w], [-l, -w], [-l, w], [-w, w]]
    .forEach(([x, y], i) => i ? s.lineTo(x, y) : s.moveTo(x, y));
  return new THREE.ExtrudeGeometry(s, { depth: 0.3, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.08, bevelSegments: 5 });
}

/** Draws a button's symbol into a texture. White, so the material can color it. */
function symbol(draw) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.strokeStyle = g.fillStyle = '#fff'; g.lineWidth = 11; g.lineCap = g.lineJoin = 'round'; g.textAlign = 'center'; g.textBaseline = 'middle';
  draw(g);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const letter = text => g => { g.font = '700 78px "Archivo Variable"'; g.fillText(text, 64, 69); };
const line = (...points) => g => { g.beginPath(); points.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); };
const SHAPES = {
  a: g => { line([38, 38], [90, 90])(g); line([90, 38], [38, 90])(g); },
  b: g => { g.beginPath(); g.arc(64, 64, 31, 0, 7); g.stroke(); },
  x: g => g.strokeRect(37, 37, 54, 54),
  y: line([64, 32], [96, 87], [32, 87], [64, 32]),
};
const NINTENDO = { a: 'B', b: 'A', x: 'Y', y: 'X' };
const ICONS = {
  view: g => { g.lineWidth = 9; g.strokeRect(34, 34, 40, 34); line([90, 54], [94, 54], [94, 92], [52, 92], [52, 88])(g); },
  menu: g => [42, 64, 86].forEach(y => line([34, y], [94, y])(g)),
  home: g => { line([28, 66], [64, 34], [100, 66])(g); line([42, 62], [42, 94], [86, 94], [86, 62])(g); },
};

export function buildPad() {
  const root = new THREE.Group();
  const shadowed = (geometry, material, parent = root) => {
    const m = new THREE.Mesh(geometry, material); m.castShadow = m.receiveShadow = true; parent.add(m); return m;
  };
  shadowed(bodyShape(), matte('#454546', 0.52, { clearcoat: 0.15, clearcoatRoughness: 0.55 }));

  /** Every input: where its label points, how it moves, and what lights up. */
  const parts = {};
  const add = (name, part) => { parts[name] = { press: new Spring(900, 34), glow: 0, down: false, lit: [], ...part }; };
  const at = ([x, y], lift = 0) => new THREE.Vector3(x, y, faceHeight(x, y) + lift);

  // Face buttons
  const buttonShape = puck(0.56, 0.3);
  const offsets = { a: [0, -1.1], b: [1.1, 0], x: [-1.1, 0], y: [0, 1.1] };
  for (const [name, [dx, dy]] of Object.entries(offsets)) {
    const home = at([SPOT.face[0] + dx, SPOT.face[1] + dy]);
    const g = new THREE.Group(); g.position.copy(home); root.add(g);
    const cap = shadowed(buttonShape, matte('#262627', 0.28, { clearcoat: 0.8, clearcoatRoughness: 0.2 }), g);
    const mark = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 0.78), new THREE.MeshBasicMaterial({ transparent: true, color: '#c9c9c9', toneMapped: false }));
    mark.position.z = 0.375; g.add(mark);
    add(name, { spot: home.clone().add(new THREE.Vector3(0.56, 0, 0.2)), lit: [cap], mark, color: FACE[name], move: v => { g.position.z = home.z - 0.2 * v; } });
  }

  // Small middle buttons
  for (const [name, radius] of [['view', 0.3], ['menu', 0.3], ['home', 0.48]]) {
    const home = at(SPOT[name], -0.04);
    const g = new THREE.Group(); g.position.copy(home); root.add(g);
    const cap = shadowed(puck(radius, 0.13, 0.02), matte(name === 'home' ? '#9a9a9a' : '#262627', 0.35, { clearcoat: 0.4 }), g);
    const mark = new THREE.Mesh(new THREE.PlaneGeometry(radius * 1.35, radius * 1.35),
      new THREE.MeshBasicMaterial({ transparent: true, map: symbol(ICONS[name]), color: name === 'home' ? '#3a3a3a' : '#b5b5b5', toneMapped: false }));
    mark.position.z = 0.16; g.add(mark);
    add(name, { spot: home, lit: [cap], mark, color: SIGNAL, move: v => { g.position.z = home.z - 0.09 * v; } });
  }

  // Sticks
  const stick = stickShape();
  for (const [name, spot] of [['ls', SPOT.leftStick], ['rs', SPOT.rightStick]]) {
    const z = faceHeight(...spot);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.27, 0.055, 16, 80), new THREE.MeshPhysicalMaterial({ color: '#b9b9b9', metalness: 1, roughness: 0.3 }));
    ring.position.set(...spot, z - 0.02); ring.rotation.set(...faceTilt(spot)); root.add(ring);
    const g = new THREE.Group(); g.position.set(...spot, z - 0.35); root.add(g);
    const cap = shadowed(stick, matte('#2b2b2c', 0.72), g);
    const tilt = [new Spring(700, 32), new Spring(700, 32)];
    add(name, {
      spot: new THREE.Vector3(...spot, z + 0.8), lit: [cap], color: SIGNAL, tilt,
      move: v => { g.position.z = z - 0.35 - 0.18 * v; g.rotation.set(-tilt[1].value * 0.42, tilt[0].value * 0.42, 0); },
    });
  }

  // D-pad: one cross that leans toward the pressed side
  {
    const [cx, cy] = SPOT.dpad, z = 1.0;
    const g = new THREE.Group(); g.position.set(cx, cy, z); root.add(g);
    shadowed(crossShape(), matte('#262627', 0.36, { clearcoat: 0.5, clearcoatRoughness: 0.3 }), g);
    const lean = () => g.rotation.set((parts.down.press.value - parts.up.press.value) * 0.13, (parts.right.press.value - parts.left.press.value) * 0.13, 0);
    for (const [name, dx, dy] of [['up', 0, 1], ['down', 0, -1], ['left', -1, 0], ['right', 1, 0]]) {
      const arrow = new THREE.Mesh(new THREE.CircleGeometry(0.2, 3, Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#6d6d6d', toneMapped: false }));
      arrow.position.set(dx * 0.8, dy * 0.8, 0.39); arrow.rotation.z = Math.atan2(-dx, dy); g.add(arrow);
      const lamp = new THREE.PointLight(SIGNAL, 0, 3, 1.5);
      lamp.position.set(dx * 0.95, dy * 0.95, 0.75); g.add(lamp);
      add(name, { spot: new THREE.Vector3(cx + dx * 1.0, cy + dy * 1.0, z + 0.35), lamp, mark: arrow, hot: SIGNAL, color: SIGNAL, move: lean });
    }
  }

  // Bumpers and triggers
  for (const [side, bumper, trigger] of [[-1, 'lb', 'lt'], [1, 'rb', 'rt']]) {
    const b = shadowed(bumperShape(side), matte('#2a2a2b', 0.3, { clearcoat: 0.6, clearcoatRoughness: 0.25 }));
    add(bumper, { spot: new THREE.Vector3(side * 4.6, 4.1, 0.75), lit: [b], color: SIGNAL, move: v => { b.position.set(0, -0.13 * v, -0.05 * v); } });
    const g = new THREE.Group(), pivot = [side * 4.5, 2.6, -1.0]; g.position.set(...pivot); root.add(g);
    const t = shadowed(triggerShape(side), matte('#303031', 0.42), g); t.position.set(-pivot[0], -pivot[1], -pivot[2]);
    add(trigger, { spot: new THREE.Vector3(side * 4.6, 4.7, -1.5), lit: [t], color: SIGNAL, analog: true, move: v => { g.rotation.x = 0.34 * v; } });
  }

  // The whole controller hangs on springs.
  const pose = {
    x: new Spring(70, 7), y: new Spring(70, 7, -7), z: new Spring(90, 8),
    pitch: new Spring(80, 7, 1), yaw: new Spring(80, 7, 0.5), roll: new Spring(80, 7, -0.35),
  };
  const state = { connected: false, sticks: [0, 0, 0, 0], motors: [0, 0], drag: null, turn: null };
  const tmp = new THREE.Color();

  return {
    root, parts, pose, state,

    setKind(kind) {
      for (const name of ['a', 'b', 'x', 'y']) {
        const m = parts[name].mark.material; m.map?.dispose();
        m.map = symbol(kind === 'playstation' ? SHAPES[name] : letter(kind === 'nintendo' ? NINTENDO[name] : name.toUpperCase()));
        m.needsUpdate = true;
        parts[name].color = (kind === 'playstation' ? PLAYSTATION : FACE)[name];
      }
    },

    /** Presses or releases a part. A press also knocks the controller, more so far from its middle. */
    press(name, down) {
      const p = parts[name];
      if (!p || p.down === down) return;
      p.down = down;
      if (!p.analog) p.press.target = down ? 1 : 0;
      const knock = down ? 1 : -0.35;
      pose.z.push(-1.6 * knock);
      pose.pitch.push(-p.spot.y * 0.09 * knock);
      pose.yaw.push(p.spot.x * 0.075 * knock);
    },

    axes([lx, ly, rx, ry, lt, rt]) {
      state.sticks = [lx, ly, rx, ry];
      [parts.ls.tilt[0].target, parts.ls.tilt[1].target, parts.rs.tilt[0].target, parts.rs.tilt[1].target] = [lx, -ly, rx, -ry];
      parts.lt.press.target = lt; parts.rt.press.target = rt;
    },

    step(dt, time, calm) {
      const [lx, ly, rx, ry] = state.sticks, [low, high] = state.motors;
      const here = state.connected, float = here && !calm ? 1 : 0;
      pose.x.target = here ? (lx + rx) * 0.22 : 0;
      pose.y.target = (here ? 0 : -1.7) - (ly + ry) * 0.12 + Math.sin(time * 1.1) * 0.13 * float;
      pose.pitch.target = (here ? 0 : 0.42) + (ly + ry) * 0.09 + Math.sin(time * 0.8) * 0.02 * float;
      pose.yaw.target = (lx + rx) * 0.12 + Math.sin(time * 0.6) * 0.035 * float;
      pose.roll.target = (here ? 0 : -0.16) - (lx + rx) * 0.045;
      if (state.turn) { pose.pitch.target += state.turn[0]; pose.yaw.target += state.turn[1]; }
      if (state.drag) { pose.yaw.target += state.drag[0]; pose.pitch.target += state.drag[1]; }
      // The heavy motor throws the body around slowly, the light one buzzes it.
      const shake = calm ? 0.25 : 1;
      if (low > 0) {
        const s = Math.sin(time * 2 * Math.PI * 17), c = Math.cos(time * 2 * Math.PI * 17);
        pose.x.push(s * low * 1300 * dt * shake); pose.y.push(c * low * 1000 * dt * shake); pose.roll.push(s * low * 130 * dt * shake);
      }
      if (high > 0) {
        const s = Math.sin(time * 2 * Math.PI * 31);
        pose.x.push(s * high * 1100 * dt * shake); pose.yaw.push(s * high * 110 * dt * shake);
      }
      for (const s of Object.values(pose)) s.step(dt);
      for (const p of Object.values(parts)) { p.press.step(dt); p.tilt?.forEach(t => t.step(dt)); }
    },

    draw(dt) {
      root.position.set(pose.x.value, pose.y.value, pose.z.value);
      root.rotation.set(REST_TILT + pose.pitch.value, pose.yaw.value, pose.roll.value);
      for (const [name, p] of Object.entries(parts)) {
        p.move(p.press.value);
        const moved = p.tilt ? Math.min(1, Math.hypot(p.tilt[0].value, p.tilt[1].value)) * 0.55 : 0;
        const want = p.analog ? p.press.value : Math.max(p.down ? 1 : 0, moved);
        p.glow += (want - p.glow) * (1 - Math.exp(-dt * (want > p.glow ? 40 : 7))); // quick on, slow off
        const strength = { ls: 0.2, rs: 0.2, lt: 0.75, rt: 0.75 }[name] ?? 0.9;
        for (const m of p.lit) { m.material.emissive.set(p.color); m.material.emissiveIntensity = p.glow * strength; }
        if (p.lamp) p.lamp.intensity = p.glow * 9;
        if (p.mark) { p.rest ??= p.mark.material.color.clone(); p.mark.material.color.copy(p.rest).lerp(tmp.set(p.hot ?? '#ffffff'), p.glow); }
      }
    },
  };
}
