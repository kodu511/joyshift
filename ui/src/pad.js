// The 3D controller: its parts, and how they move.
import * as THREE from 'three';
import { SPOT, WELL, DISH, faceHeight, faceTilt } from './body.js';
import { black, light, ringMaterial, satin, shellMaterial, silver, stickMaterial, wave } from './materials.js';
import { Spring } from './physics.js';
import { mirrored } from './shapes.js';

export const SIGNAL = '#ffffff'; // the letter buttons are the only ones with a color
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
    [...SPOT.view, 0.27, 0.45], [...SPOT.menu, 0.27, 0.45], [...SPOT.dpad, DISH, 0.3], [...SPOT.leftStick, WELL, 0.3], [...SPOT.rightStick, WELL, 0.3],
  ]));

  /** Every input: where its label points, how it moves, and what lights up. */
  const parts = {};
  const add = (name, part) => { parts[name] = { press: new Spring(1100, 21), glow: 0, down: false, lit: [], ...part }; };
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
    const cap = shadowed(buttonShape, satin(), g);
    add(name, { spot: at.position.clone().add(new THREE.Vector3(...LEAD[name], 0.2)), lit: [cap], mark: mark(g, 0.86, 0.385, '#f4f4f4'), color: FACE[name], move: v => { g.position.z = -0.2 * v; } });
  }

  // Small middle buttons
  for (const [name, w, h, size, draw] of [['view', 0.6, 0.5, 0.36, ICONS.view], ['menu', 0.6, 0.5, 0.34, ICONS.menu]]) {
    const at = seat(SPOT[name]), g = new THREE.Group(); at.add(g);
    const cap = shadowed(pill(w, h, 0.1), satin('#2a2b2e', 0.4), g);
    const icon = mark(g, size, 0.106, '#c9cacc', draw);
    add(name, { spot: at.position.clone().add(new THREE.Vector3(name === 'view' ? -0.3 : 0.3, 0, 0.1)), lit: [cap], mark: icon, color: SIGNAL, move: v => { g.position.z = -0.07 * v; } });
  }

  // The round button on the glossy panel
  {
    const at = seat(SPOT.home), g = new THREE.Group(); at.add(g);
    const rim = shadowed(new THREE.TorusGeometry(0.56, 0.045, 16, 72), silver(), at); rim.position.z = 0.02;
    const cap = shadowed(dome(0.52, 0.12, 0.035), satin('#c9cbcf', 0.36), g);
    add('home', { spot: at.position.clone(), lit: [cap], mark: mark(g, 0.62, 0.165, '#3a3b3e', ICONS.home), color: SIGNAL, move: v => { g.position.z = -0.09 * v; } });
  }

  // Sticks, each in a ring that can glow
  const cap = smoothTurned([[1.02, -0.5], [0.8, -0.32], [0.62, -0.1], [0.58, 0.14], [0.66, 0.28], [0.84, 0.35], [0.94, 0.44], [0.96, 0.6], [0.9, 0.73], [0.79, 0.77], [0.71, 0.73], [0.62, 0.66], [0.32, 0.6], [0, 0.585]], 120, 160);
  const ring = turned([[0.78, -0.5], [0.9, -0.42], [1.16, -0.1], [1.235, -0.02], [WELL + 0.02, -0.035]], 128);
  for (const [name, spot, slot] of [['ls', SPOT.leftStick, 'x'], ['rs', SPOT.rightStick, 'y']]) {
    const at = seat(spot, 0, 0.6);
    shadowed(ring, ringMaterial(slot), at).castShadow = false;
    const g = new THREE.Group(); g.position.z = -0.2; at.add(g);
    const top = shadowed(cap, stickMaterial(), g);
    const tilt = [new Spring(520, 11), new Spring(520, 11)];
    add(name, {
      spot: at.position.clone().add(new THREE.Vector3(0, 0, 0.6)), lit: [top], color: SIGNAL, tilt,
      move: v => { g.position.z = -0.2 - 0.18 * v; g.rotation.set(-tilt[1].value * 0.4, tilt[0].value * 0.4, 0); },
    });
  }

  // D-pad: one cross that leans toward the pressed side, with a hollow in its middle
  {
    const at = seat(SPOT.dpad, -0.02), g = new THREE.Group(); at.add(g);
    shadowed(shapes.cross, satin('#4a4b50', 0.32), g);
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
    add(bumper, { spot: new THREE.Vector3(side * 5.9, 2.35, 0), lit: [b], color: SIGNAL, move: v => { b.position.set(0, -0.11 * v, -0.04 * v); } });
    const g = new THREE.Group(), pivot = [side * 5, 2.4, -1.4]; g.position.set(...pivot); root.add(g);
    const t = shadowed(sided(shapes.trigger), black(), g); t.receiveShadow = false; t.position.set(-pivot[0], -pivot[1], -pivot[2]);
    add(trigger, { spot: new THREE.Vector3(side * 4.7, 3.5, -2.4), lit: [t], color: SIGNAL, analog: true, move: v => { g.rotation.x = 0.3 * v; } });
  }

  // The whole controller hangs on springs.
  const pose = {
    x: new Spring(90, 4.6), y: new Spring(95, 4.6, -6), z: new Spring(110, 5.5),
    pitch: new Spring(95, 4.8, 0.4), yaw: new Spring(80, 4.8, 0.7), roll: new Spring(90, 4.8, -0.3),
    squash: new Spring(240, 7), // above zero it is flatter and wider
  };
  const state = { connected: false, straight: false, sticks: [0, 0, 0, 0], motors: [0, 0], drag: null, turn: null };
  const tmp = new THREE.Color();
  let side = 1;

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
      pose.z.push(-5 * knock);
      pose.pitch.push(-p.spot.y * 0.24 * knock);
      pose.yaw.push(p.spot.x * 0.2 * knock);
      pose.squash.push(0.5 * knock);
      if (down) wave([p.spot.x, p.spot.y], 0.8, p.color);
    },

    /** A beat, from 0 to 1. It throws the controller up and sends light out of both grips. */
    beat(strength) {
      side = -side;
      pose.y.push(10 * strength); pose.z.push(4 * strength);
      pose.roll.push(side * 0.75 * strength); pose.pitch.push(-0.9 * strength);
      pose.squash.push(-1.6 * strength);
      wave([-5.9, -4.2], strength); wave([5.9, -4.2], strength);
    },
    /** A short tick of the light motor, for snares and cymbals. */
    tick(strength) { pose.yaw.push(side * 0.5 * strength); wave([0, 2], 0.45 * strength); },

    axes([lx, ly, rx, ry, lt, rt]) {
      state.sticks = [lx, ly, rx, ry];
      [parts.ls.tilt[0].target, parts.ls.tilt[1].target, parts.rs.tilt[0].target, parts.rs.tilt[1].target] = [lx, -ly, rx, -ry];
      parts.lt.press.target = lt; parts.rt.press.target = rt;
    },

    step(dt, time, float) {
      const [lx, ly, rx, ry] = state.sticks, [low, high] = state.motors, here = state.connected;
      // At rest it stands at an angle, like in a photo. It turns to face you when the labels need it.
      const [pitch, yaw, roll] = !here ? [-0.2, 0.42, 0.06] : state.straight ? [0.05, 0, 0] : [-0.26, -0.36, -0.03];
      pose.x.target = (lx + rx) * 0.45;
      pose.y.target = (here ? 0 : -1.5) - (ly + ry) * 0.25 + Math.sin(time * 1.1) * 0.12 * float;
      pose.pitch.target = pitch + (ly + ry) * 0.13 + Math.sin(time * 0.8) * 0.02 * float;
      pose.yaw.target = yaw + (lx + rx) * 0.17 + Math.sin(time * 0.6) * 0.04 * float;
      pose.roll.target = roll - (lx + rx) * 0.07;
      if (state.turn) { pose.pitch.target += state.turn[0]; pose.yaw.target += state.turn[1]; }
      if (state.drag) { pose.yaw.target += state.drag[0]; pose.pitch.target += state.drag[1]; }
      // The heavy motor throws the body around slowly, the light one buzzes it.
      const shake = float > 0 ? 1 : 0.25;
      if (low > 0) {
        const s = Math.sin(time * 2 * Math.PI * 17), c = Math.cos(time * 2 * Math.PI * 17);
        pose.x.push(s * low * 900 * dt * shake); pose.y.push(c * low * 700 * dt * shake); pose.roll.push(s * low * 100 * dt * shake);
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
      const flat = THREE.MathUtils.clamp(pose.squash.value, -0.12, 0.12);
      root.scale.set(1 + flat * 0.6, 1 - flat, 1 + flat * 0.6);
      root.rotation.set(pose.pitch.value, pose.yaw.value, pose.roll.value);
      for (const [name, p] of Object.entries(parts)) {
        p.move(p.press.value);
        const want = p.analog ? p.press.value : p.down ? 1 : 0;
        p.glow += (want - p.glow) * (1 - Math.exp(-dt * (want > p.glow ? 40 : 7))); // quick on, slow off
        const strength = { a: 0.9, b: 0.9, x: 0.9, y: 0.9 }[name] ?? 0.38;
        for (const m of p.lit) { m.material.emissive.set(p.color); m.material.emissiveIntensity = p.glow * strength;
          m.userData.paint ??= m.material.color.clone(); m.material.color.copy(m.userData.paint).multiplyScalar(1 - 0.8 * p.glow); // darker paint keeps the light's color pure
        }
        if (p.lamp) { p.lamp.intensity = p.glow * 3.5; p.arrow.material.opacity = p.glow; }
        if (p.mark) { p.rest ??= p.mark.material.color.clone(); p.mark.material.color.copy(p.rest).lerp(tmp.set('#ffffff'), p.glow); }
      }
      const reach = t => Math.min(1, Math.hypot(t[0].value, t[1].value));
      // A ring glows as its stick moves. The grips show what each motor does.
      light.ring.value.set(reach(parts.ls.tilt), reach(parts.rs.tilt));
      const m = light.meter.value, follow = (now, want) => now + (want - now) * (1 - Math.exp(-dt * (want > now ? 45 : 9)));
      m.set(follow(m.x, state.motors[0]), follow(m.y, state.motors[1]));
    },

    /** True once nothing visible is moving. */
    still() {
      const quiet = s => Math.abs(s.speed) < 0.002 && Math.abs(s.target - s.value) < 0.0006;
      return !state.motors[0] && !state.motors[1] && light.meter.value.length() < 0.004 && !state.drag && Object.values(pose).every(quiet)
        && Object.values(parts).every(p => quiet(p.press) && Math.abs(p.glow - (p.analog ? p.press.value : +p.down)) < 0.004 && (p.tilt ?? []).every(quiet));
    },
  };
}
