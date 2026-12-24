// The 3D controller: its parts, and how they move.
import * as THREE from 'three';
import { SPOT, WELL, faceHeight, faceTilt } from './body.js';
import { black, gray, light, orange, ringMaterial, shellMaterial, silver, stickMaterial } from './materials.js';
import { Spring } from './physics.js';
import { mirrored } from './shapes.js';

export const SIGNAL = '#ff7a2f';
const FACE = { a: '#25c46a', b: '#ff3f38', x: '#2f86ff', y: '#ffb514' };
const PLAYSTATION = { a: '#5f97ff', b: '#ff4a48', x: '#f070bd', y: '#2cc7a0' };
const BUTTON = 0.55;
/** Where a label's line leaves each face button, so that it misses the other buttons. */
const LEAD = { a: [0.4, -0.38], b: [0.55, 0], x: [-0.12, -0.54], y: [0.4, 0.38] };

/** Spins a profile of [radius, height] points around z. */
function turned(points, detail = 96) {
  return new THREE.LatheGeometry(points.map(([r, h]) => new THREE.Vector2(Math.max(r, 0), h)), detail).rotateX(Math.PI / 2);
}
function smoothTurned(points, steps, detail) {
  const curve = new THREE.CatmullRomCurve3(points.map(([r, h]) => new THREE.Vector3(r, h, 0)), false, 'centripetal');
  return turned(curve.getPoints(steps).map(p => [p.x, p.y]), detail);
}

/** A domed button. */
function dome(radius, height, bulge) {
  const points = [[radius, -0.5]], edge = 0.12;
  for (let i = 0; i <= 8; i++) { const a = Math.PI / 2 * i / 8; points.push([radius - edge + edge * Math.cos(a), height - edge + edge * Math.sin(a)]); }
  for (let i = 1; i <= 10; i++) { const r = (radius - edge) * (1 - i / 10); points.push([r, height + bulge * (1 - (r / (radius - edge)) ** 2)]); }
  return turned(points, 72);
}

/** A small pill-shaped button. */
function pill(width, height, rise) {
  const s = new THREE.Shape(), r = height / 2, x = width / 2 - r;
  s.absarc(x, 0, r, -Math.PI / 2, Math.PI / 2); s.absarc(-x, 0, r, Math.PI / 2, Math.PI * 1.5);
  return new THREE.ExtrudeGeometry(s, { depth: 0.4 + rise, bevelSize: 0.05, bevelThickness: 0.05, bevelOffset: -0.05, bevelSegments: 5, curveSegments: 24 }).translate(0, 0, -0.45);
}

/** Draws a button's symbol into a texture. White, so the material can color it. */
function symbol(draw) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); g.scale(2, 2);
  g.strokeStyle = g.fillStyle = '#fff'; g.lineWidth = 9; g.lineCap = g.lineJoin = 'round'; g.textAlign = 'center'; g.textBaseline = 'middle';
  draw(g);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 16;
  return t;
}
const letter = (text, size = 84) => g => { g.font = `560 ${size}px "Archivo Variable"`; g.fillText(text, 64, 64 + size * 0.06); };
const line = (...points) => g => { g.beginPath(); points.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); };
const SHAPES = {
  a: g => { line([38, 38], [90, 90])(g); line([90, 38], [38, 90])(g); },
  b: g => { g.beginPath(); g.arc(64, 64, 31, 0, 7); g.stroke(); },
  x: g => g.strokeRect(37, 37, 54, 54),
  y: line([64, 32], [96, 87], [32, 87], [64, 32]),
};
const NINTENDO = { a: 'B', b: 'A', x: 'Y', y: 'X' };
const ICONS = {
  view: g => { g.lineWidth = 9; line([36, 74], [36, 38], [76, 38])(g); g.strokeRect(52, 54, 42, 36); },
  menu: g => { g.lineWidth = 11; [40, 64, 88].forEach(y => line([32, y], [96, y])(g)); },
  // JoyShift's own mark: two chevrons shifting up.
  home: g => { g.lineWidth = 13; line([32, 66], [64, 36], [96, 66])(g); line([32, 96], [64, 66], [96, 96])(g); },
};

export function buildPad(shapes) {
  const root = new THREE.Group();
  const shadowed = (geometry, material, parent = root) => {
    const m = new THREE.Mesh(geometry, material); m.castShadow = m.receiveShadow = true; parent.add(m); return m;
  };
  const offsets = { a: [0, -1.08], b: [1.08, 0], x: [-1.08, 0], y: [0, 1.08] };
  shadowed(shapes.body, shellMaterial([
    ...Object.values(offsets).map(([x, y]) => [SPOT.face[0] + x, SPOT.face[1] + y, BUTTON]),
    [...SPOT.view, 0.27, 0.45], [...SPOT.menu, 0.27, 0.45], [...SPOT.turbo, 0.2, 0.4], [...SPOT.macro, 0.2, 0.4], [...SPOT.home, 0.5, 0.5],
    [...SPOT.dpad, 1.02, 0.4],
  ]));

  /** Every input: where its label points, how it moves, and what lights up. */
  const parts = {};
  const add = (name, part) => { parts[name] = { press: new Spring(900, 34), glow: 0, down: false, lit: [], ...part }; };
  /** A holder on the face that lies flat against its curve. */
  const seat = (spot, lift = 0, lean = 1) => {
    const g = new THREE.Group(), [x, y] = spot, tilt = faceTilt(spot, 0.5).map(a => a * lean);
    g.position.set(x, y, faceHeight(x, y) + lift); g.rotation.set(...tilt); root.add(g);
    return g;
  };
  const mark = (parent, size, z, color, draw) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ transparent: true, color, map: draw && symbol(draw), toneMapped: false, depthWrite: false }));
    m.position.z = z; parent.add(m);
    return m;
  };

  // Face buttons
  const buttonShape = dome(BUTTON, 0.3, 0.07);
  for (const [name, [dx, dy]] of Object.entries(offsets)) {
    const at = seat([SPOT.face[0] + dx, SPOT.face[1] + dy], 0, 0.6), g = new THREE.Group(); at.add(g);
    const cap = shadowed(buttonShape, gray(), g);
    add(name, { spot: at.position.clone().add(new THREE.Vector3(...LEAD[name], 0.2)), lit: [cap], mark: mark(g, 0.86, 0.385, '#f4f4f4'), color: FACE[name], move: v => { g.position.z = -0.2 * v; } });
  }

  // Small middle buttons. The last two are only for show: Windows cannot see them.
  for (const [name, w, h, size, draw] of [['view', 0.6, 0.5, 0.36, ICONS.view], ['menu', 0.6, 0.5, 0.34, ICONS.menu], ['turbo', 0.74, 0.38, 0.4, SHAPES.b], ['macro', 0.74, 0.38, 0.38, line([32, 94], [32, 36], [64, 72], [96, 36], [96, 94])]]) {
    const at = seat(SPOT[name]), g = new THREE.Group(); at.add(g);
    const cap = shadowed(pill(w, h, 0.1), gray('#cfd0d1', 0.45), g);
    const icon = mark(g, size * (name === 'turbo' ? 0.8 : 1), 0.106, '#55575b', draw);
    if (name === 'view' || name === 'menu') add(name, { spot: at.position.clone().add(new THREE.Vector3(name === 'view' ? -0.3 : 0.3, 0, 0.1)), lit: [cap], mark: icon, color: SIGNAL, move: v => { g.position.z = -0.07 * v; } });
  }

  // The orange button on the silver panel
  {
    const at = seat(SPOT.home), g = new THREE.Group(); at.add(g);
    const rim = shadowed(new THREE.TorusGeometry(0.56, 0.045, 16, 72), silver(), at); rim.position.z = 0.02;
    const cap = shadowed(dome(0.52, 0.12, 0.035), orange(), g);
    add('home', { spot: at.position.clone(), lit: [cap], mark: mark(g, 0.62, 0.165, '#a8480c', ICONS.home), hot: '#ffffff', color: SIGNAL, move: v => { g.position.z = -0.09 * v; } });
  }

  // Sticks, each in a ring of light
  const cap = smoothTurned([[1.02, -0.5], [0.8, -0.32], [0.62, -0.1], [0.58, 0.14], [0.66, 0.28], [0.84, 0.35], [0.94, 0.44], [0.96, 0.6], [0.9, 0.73], [0.79, 0.77], [0.71, 0.73], [0.62, 0.66], [0.32, 0.6], [0, 0.585]], 120, 160);
  const ring = turned([[0.78, -0.5], [0.9, -0.42], [1.16, -0.1], [1.235, -0.02], [WELL + 0.02, -0.035]], 128);
  for (const [name, spot, offset, slot] of [['ls', SPOT.leftStick, 0, 'z'], ['rs', SPOT.rightStick, 2, 'w']]) {
    const at = seat(spot, 0, 0.6);
    shadowed(ring, ringMaterial(offset, slot), at).castShadow = false;
    const g = new THREE.Group(); g.position.z = -0.2; at.add(g);
    const top = shadowed(cap, stickMaterial(), g);
    const tilt = [new Spring(700, 32), new Spring(700, 32)];
    add(name, {
      spot: at.position.clone().add(new THREE.Vector3(0, 0, 0.6)), lit: [top], color: SIGNAL, tilt,
      move: v => { g.position.z = -0.2 - 0.18 * v; g.rotation.set(-tilt[1].value * 0.4, tilt[0].value * 0.4, 0); },
    });
  }

  // D-pad: one cross that leans toward the pressed side, with a hollow in its middle
  {
    const at = seat(SPOT.dpad, 0.04), g = new THREE.Group(); at.add(g);
    shadowed(shapes.cross, gray('#c3c4c7', 0.36), g);
    const lean = () => g.rotation.set((parts.down.press.value - parts.up.press.value) * 0.12, (parts.right.press.value - parts.left.press.value) * 0.12, 0);
    for (const [name, dx, dy] of [['up', 0, 1], ['down', 0, -1], ['left', -1, 0], ['right', 1, 0]]) {
      const arrow = new THREE.Mesh(new THREE.CircleGeometry(0.13, 3, Math.PI / 2), new THREE.MeshBasicMaterial({ color: SIGNAL, transparent: true, opacity: 0, toneMapped: false, depthWrite: false }));
      arrow.position.set(dx * 0.86, dy * 0.86, 0.46); arrow.rotation.z = Math.atan2(-dx, dy); g.add(arrow);
      const lamp = new THREE.PointLight(SIGNAL, 0, 2.2, 1.6);
      lamp.position.set(dx * 0.95, dy * 0.95, 0.85); g.add(lamp);
      add(name, { spot: at.position.clone().add(new THREE.Vector3(dx * 1.05, dy * 1.05, 0.25)), lamp, arrow, color: SIGNAL, move: lean });
    }
  }

  // Bumpers and triggers
  for (const [side, bumper, trigger] of [[-1, 'lb', 'lt'], [1, 'rb', 'rt']]) {
    const sided = shape => side > 0 ? shape : mirrored(shape), b = shadowed(sided(shapes.bumper), black()); b.receiveShadow = false;
    add(bumper, { spot: new THREE.Vector3(side * 6.1, 3.0, 0), lit: [b], color: SIGNAL, move: v => { b.position.set(0, -0.11 * v, -0.04 * v); } });
    const g = new THREE.Group(), pivot = [side * 5, 2.4, -1.4]; g.position.set(...pivot); root.add(g);
    const t = shadowed(sided(shapes.trigger), black(), g); t.receiveShadow = false; t.position.set(-pivot[0], -pivot[1], -pivot[2]);
    add(trigger, { spot: new THREE.Vector3(side * 4.9, 3.75, -2.6), lit: [t], color: SIGNAL, analog: true, move: v => { g.rotation.x = 0.3 * v; } });
  }

  // The whole controller hangs on springs.
  const pose = {
    x: new Spring(70, 7), y: new Spring(70, 7, -6), z: new Spring(90, 8),
    pitch: new Spring(70, 7, 0.9), yaw: new Spring(60, 7.5, 1.6), roll: new Spring(70, 7, -0.3),
  };
  const state = { connected: false, straight: false, sticks: [0, 0, 0, 0], motors: [0, 0], drag: null, turn: null };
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
      pose.z.push(-1.5 * knock);
      pose.pitch.push(-p.spot.y * 0.08 * knock);
      pose.yaw.push(p.spot.x * 0.065 * knock);
    },

    axes([lx, ly, rx, ry, lt, rt]) {
      state.sticks = [lx, ly, rx, ry];
      [parts.ls.tilt[0].target, parts.ls.tilt[1].target, parts.rs.tilt[0].target, parts.rs.tilt[1].target] = [lx, -ly, rx, -ry];
      parts.lt.press.target = lt; parts.rt.press.target = rt;
    },

    step(dt, time, float) {
      const [lx, ly, rx, ry] = state.sticks, [low, high] = state.motors, here = state.connected;
      // At rest it stands at an angle, like in a photo. It turns to face you when the labels need it.
      const [pitch, yaw, roll] = !here ? [-0.2, 0.42, 0.06] : state.straight ? [0.05, 0, 0] : [-0.34, -0.5, -0.02];
      pose.x.target = (lx + rx) * 0.2;
      pose.y.target = (here ? 0 : -1.5) - (ly + ry) * 0.1 + Math.sin(time * 1.1) * 0.12 * float;
      pose.pitch.target = pitch + (ly + ry) * 0.08 + Math.sin(time * 0.8) * 0.02 * float;
      pose.yaw.target = yaw + (lx + rx) * 0.11 + Math.sin(time * 0.6) * 0.04 * float;
      pose.roll.target = roll - (lx + rx) * 0.04;
      if (state.turn) { pose.pitch.target += state.turn[0]; pose.yaw.target += state.turn[1]; }
      if (state.drag) { pose.yaw.target += state.drag[0]; pose.pitch.target += state.drag[1]; }
      // The heavy motor throws the body around slowly, the light one buzzes it.
      const shake = float > 0 ? 1 : 0.25;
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
      root.rotation.set(pose.pitch.value, pose.yaw.value, pose.roll.value);
      for (const [name, p] of Object.entries(parts)) {
        p.move(p.press.value);
        const want = p.analog ? p.press.value : p.down ? 1 : 0;
        p.glow += (want - p.glow) * (1 - Math.exp(-dt * (want > p.glow ? 40 : 7))); // quick on, slow off
        const strength = { ls: 0.35, rs: 0.35, view: 0.7, menu: 0.7 }[name] ?? 0.85;
        for (const m of p.lit) { m.material.emissive.set(p.color); m.material.emissiveIntensity = p.glow * strength;
          m.userData.paint ??= m.material.color.clone(); m.material.color.copy(m.userData.paint).multiplyScalar(1 - 0.8 * p.glow); // darker paint keeps the light's color pure
        }
        if (p.lamp) { p.lamp.intensity = p.glow * 3.5; p.arrow.material.opacity = p.glow; }
        if (p.mark) { p.rest ??= p.mark.material.color.clone(); p.mark.material.color.copy(p.rest).lerp(tmp.set('#ffffff'), p.glow); }
      }
      // A ring brightens as its stick moves, and both follow the beat.
      const reach = t => Math.min(1, Math.hypot(t[0].value, t[1].value));
      light.push.value.set(0, 0, reach(parts.ls.tilt) * 0.9, reach(parts.rs.tilt) * 0.9);
    },

    /** True once nothing visible is moving. */
    still() {
      const quiet = s => Math.abs(s.speed) < 0.002 && Math.abs(s.target - s.value) < 0.0006;
      return !state.motors[0] && !state.motors[1] && !state.drag && Object.values(pose).every(quiet)
        && Object.values(parts).every(p => quiet(p.press) && Math.abs(p.glow - (p.analog ? p.press.value : +p.down)) < 0.004 && (p.tilt ?? []).every(quiet));
    },
  };
}
