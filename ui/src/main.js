// The JoyShift window. Rust sends what the controller does; this shows it.
import * as THREE from 'three';
import { outlineOf } from './body.js';
import { LOOKS } from './looks.js';
import { buildPad } from './pad.js';
import { ground, light, stepLight, studio } from './materials.js';
import { fixedSteps } from './physics.js';
import { loadShapes } from './shapes.js';
import { Slider } from './slider.js';

const $ = id => document.getElementById(id);
const send = message => window.ipc?.postMessage(JSON.stringify(message));
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const body = document.body;

for (const type of ['minimize', 'maximize', 'close']) {
  $(type).addEventListener('click', () => send({ type }));
}
$('drag-area').addEventListener('mousedown', event => {
  if (event.button === 0) send({ type: event.detail === 2 ? 'maximize' : 'drag' });
});

// ---- Words -----------------------------------------------------------------

const ACTIONS = {
  play_pause: 'Play or pause', next_track: 'Next track', previous_track: 'Previous track',
  volume_up: 'Volume up', volume_down: 'Volume down', mute: 'Mute',
  brightness_up: 'Brightness up', brightness_down: 'Brightness down',
  next_window: 'Next window', previous_window: 'Previous window', show_desktop: 'Show desktop',
  mouse_mode: 'Mouse mode',
};
const NAMES = {
  a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', view: 'View', menu: 'Menu', home: 'Home',
  up: 'D-pad up', down: 'D-pad down', left: 'D-pad left', right: 'D-pad right', ls: 'Left stick click', rs: 'Right stick click',
};
const PLAYSTATION = { a: 'Cross', b: 'Circle', x: 'Square', y: 'Triangle', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', view: 'Create or Share', menu: 'Options', home: 'PS', ls: 'L3', rs: 'R3' };
const NINTENDO = { a: 'B', b: 'A', x: 'Y', y: 'X', lb: 'L', rb: 'R', lt: 'ZL', rt: 'ZR', view: 'Minus', menu: 'Plus' };
const LEFT = ['lt', 'lb', 'view', 'ls', 'up', 'left', 'right', 'down'];
const RIGHT = ['rt', 'rb', 'y', 'b', 'x', 'a', 'menu', 'rs'];

const app = { config: null, kind: 'other', connected: false, name: '', shifted: false, editing: false, editingButton: null, actionUntil: 0, paused: false, mouse: false };

const buttonName = b => ({ playstation: PLAYSTATION, nintendo: NINTENDO }[app.kind]?.[b] ?? NAMES[b]);
function describe(action) {
  if (!action || action === 'none') return 'Nothing';
  if (action.startsWith('keys:')) return action.slice(5).split('+').map(k => k.trim().replace(/^./, c => c.toUpperCase())).join(' + ');
  if (action.startsWith('open:')) {
    const target = action.slice(5).trim();
    if (/^explorer(\.exe)?$/i.test(target)) return 'Open File Explorer';
    return 'Open ' + target.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '').replace(/^.*[\\/](?=[^\\/]+\.exe$)/i, '').replace(/\.exe$|:$/i, '');
  }
  return ACTIONS[action] ?? action;
}

// ---- Scene -----------------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ canvas: $('stage'), antialias: true, powerPreference: 'low-power' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.NeutralToneMapping;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(24, 1, 1, 120);
scene.environment = studio(renderer);

// The backdrop: a gray studio wall, with a pool of light behind the controller.
const wall = new THREE.ShaderMaterial({
  depthTest: false, depthWrite: false, toneMapped: false,
  uniforms: { uSize: { value: new THREE.Vector2(1, 1) }, uDim: { value: 0 } },
  vertexShader: 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }',
  fragmentShader: `varying vec2 vAt; uniform vec2 uSize; uniform float uDim;
    void main() {
      vec2 p = (vAt - vec2(0.5, 0.56)) * vec2(uSize.x / uSize.y, 1.15);
      float pool = exp(-dot(p, p) * 2.6), low = smoothstep(0.36, 0.0, vAt.y);
      float rest = mix(0.10, 0.32, pool) - low * 0.035, dark = mix(0.055, 0.155, pool) - low * 0.015;
      float noise = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
      gl_FragColor = vec4(vec3(mix(rest, dark, uDim) + noise / 200.0), 1.0); // the noise hides color bands
    }`,
});
const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), wall);
backdrop.frustumCulled = false; backdrop.renderOrder = -10;
scene.add(backdrop);

const key = new THREE.DirectionalLight('#ffffff', 1.9);
key.position.set(-7, 13, 17);
key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
key.shadow.radius = 2;
key.shadow.bias = -0.0004;
key.shadow.normalBias = 0.04;
Object.assign(key.shadow.camera, { left: -10, right: 10, top: 9, bottom: -9, near: 5, far: 40 });
const rim = new THREE.DirectionalLight('#ffffff', 1.6);
rim.position.set(10, 6, -9);
scene.add(key, rim);

const FLOOR = -7.4;
const shade = document.createElement('canvas'); shade.width = shade.height = 256;
{
  const g = shade.getContext('2d'), soft = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (let i = 0; i <= 10; i++) soft.addColorStop(i / 10, `rgba(0,0,0,${(0.5 + 0.5 * Math.cos(Math.PI * i / 10)) ** 1.4})`);
  g.fillStyle = soft; g.fillRect(0, 0, 256, 256);
}
const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shade), transparent: true, depthWrite: false }));
floor.rotation.x = -Math.PI / 2; floor.position.y = FLOOR;
scene.add(floor);

// Settings that only matter to this window stay with it.
const remember = (name, value) => { try { localStorage.setItem(name, value); } catch { /* it starts fresh next time */ } };
const recall = name => { try { return localStorage.getItem(name); } catch { return null; } };

const built = {};
/** Each look is built when it is first needed. */
const build = look => built[look.id] ??= loadShapes(look).then(shapes => buildPad(look, shapes));
let wanted = LOOKS.find(l => l.id === recall('look')) ?? LOOKS.find(l => l.id === 'dark');
/** The controller on screen, and the one that is on its way out. */
let pad = await build(wanted), leaving = null;
scene.add(pad.root);

function nameLook({ name, credit = '' }) { $('look-name').textContent = name; $('credit').textContent = credit; }

async function changeLook(look) {
  if (look === wanted) return;
  const from = Math.sign(LOOKS.indexOf(look) - LOOKS.indexOf(pad.look));
  wanted = look;
  remember('look', look.id);
  nameLook(look);
  const next = await build(look);
  await renderer.compileAsync(next.root, camera, scene);
  if (wanted !== look || pad === next) return refresh(); // changed again in the meantime
  if (leaving) scene.remove(leaving.root);
  leaving = pad; pad = next;
  pad.setKind(app.kind);
  pad.follow(leaving, from || 1);
  leaving.state.away = -(from || 1); leaving.state.motors = [0, 0]; leaving.state.drag = null;
  scene.add(pad.root);
  writeLabels(); refresh();
}

// The floor is a grid of dots. Beats roll across it as waves.
const dots = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, toneMapped: false,
  uniforms: { uGround: ground.map, uDim: wall.uniforms.uDim, uLevel: { value: 0 }, uAccent: light.accent },
  vertexShader: 'varying vec2 vAt; void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `varying vec2 vAt; uniform sampler2D uGround; uniform float uDim, uLevel; uniform vec3 uAccent;
    vec3 shown(vec3 c) { return pow(c, vec3(1.0 / 2.2)); } // this material writes screen colors directly
    void main() {
      vec2 cell = floor(vAt / 0.9) + 0.5, at = cell * 0.9;
      float wave = texelFetch(uGround, clamp(ivec2(cell - 0.5) + ivec2(50, 28), ivec2(0), ivec2(99, 55)), 0).r * 2.0;
      vec2 d = (vAt - at) / 0.9, soft = fwidth(vAt) / 0.9;
      float size = 0.07 + 0.16 * min(wave, 1.0);
      vec2 edge = 1.0 - smoothstep(vec2(size) - soft * 0.5, vec2(size) + soft * 0.5, abs(d));
      float away = exp(-dot(vAt * vec2(0.055, 0.085), vAt * vec2(0.055, 0.085)));
      float spread = min(1.0, size * 2.0 / max(soft.x, soft.y)); // dots smaller than a pixel fade
      gl_FragColor = vec4(mix(vec3(1.0), shown(uAccent), min(1.0, wave * 2.5 + uLevel * 0.6)), smoothstep(-7.0, -0.5, vAt.y) * edge.x * edge.y * spread * away * min(1.0, 0.13 + wave * 0.9 + uLevel * 0.25));
    }`,
});
const field = new THREE.Mesh(new THREE.PlaneGeometry(90, 50), dots);
field.rotation.x = -Math.PI / 2; field.position.y = FLOOR + 0.02;
scene.add(field);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // Leave room for the labels on both sides.
  const distance = Math.max(37, 37 * 1.6 / camera.aspect);
  camera.position.set(0, 7, distance);
  camera.lookAt(0, -1.7, 0);
  camera.updateProjectionMatrix();
  wall.uniforms.uSize.value.set(w, h);
  wake();
  $('leads').setAttribute('viewBox', `0 0 ${w} ${h}`);
  placeLabels();
}

// ---- Labels ----------------------------------------------------------------

const labels = {};
for (const [side, names] of [['left', LEFT], ['right', RIGHT]]) for (const name of names) {
  const el = document.createElement('button');
  el.type = 'button'; el.className = side;
  el.append(document.createElement('b'), document.createElement('span'));
  el.addEventListener('click', () => openEditor(name));
  $('labels').append(el);
  const lead = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'), dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  dot.setAttribute('r', 2.5); lead.append(path, dot); $('leads').append(lead);
  labels[name] = { el, lead, path, dot, side, y: 0 };
}

const isShown = name => app.editing || name === app.config?.activate || !['', 'none', undefined].includes(app.config?.buttons[name]);

function writeLabels() {
  if (!app.config) return;
  for (const [name, l] of Object.entries(labels)) {
    const holds = name === app.config.activate, action = app.config.buttons[name];
    l.el.firstChild.textContent = buttonName(name);
    l.el.lastChild.textContent = holds ? 'Hold to take control' : describe(action);
    l.el.lastChild.title = l.el.lastChild.textContent;
    l.el.classList.toggle('none', !holds && describe(action) === 'Nothing');
    l.el.disabled = holds;
    l.el.tabIndex = app.editing ? 0 : -1;
    l.el.hidden = !isShown(name);
    l.lead.style.display = l.el.hidden ? 'none' : '';
  }
  placeLabels();
}

const point = new THREE.Vector3(), front = new THREE.Object3D();
front.rotation.x = 0.05;
/** Where a part appears on screen, for the controller itself or for one that faces the viewer. */
function onScreen(name, from = pad.root) {
  from.updateMatrixWorld();
  from.localToWorld(point.copy(pad.parts[name].spot)).project(camera);
  return [(point.x + 1) / 2 * innerWidth, (1 - point.y) / 2 * innerHeight];
}
const elbowOf = side => side === 'left' ? 232 : innerWidth - 232;

function placeLabels() {
  for (const names of [LEFT, RIGHT]) {
    const shown = names.filter(n => !labels[n].el.hidden), ends = Object.fromEntries(shown.map(n => [n, onScreen(n, front)]));
    const top = names === RIGHT ? 158 : 118, bottom = innerHeight - 150, gap = Math.min(66, (bottom - top) / Math.max(1, shown.length - 1));
    const start = (top + bottom) / 2 - gap * (shown.length - 1) / 2, y = i => start + gap * i;
    const length = (n, i) => Math.hypot(ends[n][0] - elbowOf(labels[n].side), ends[n][1] - y(i));
    // Swap pairs while that makes the lines shorter. The shortest set never crosses.
    for (let better = true; better;) {
      better = false;
      for (let a = 0; a < shown.length; a++) for (let b = a + 1; b < shown.length; b++) {
        if (length(shown[a], b) + length(shown[b], a) < length(shown[a], a) + length(shown[b], b) - 0.01) { [shown[a], shown[b]] = [shown[b], shown[a]]; better = true; }
      }
    }
    shown.forEach((n, i) => { labels[n].y = y(i); labels[n].el.style.top = y(i) + 'px'; $('labels').append(labels[n].el); });
  }
  for (const l of Object.values(labels)) l.width = l.el.offsetWidth;
}

function drawLeads() {
  if (!app.shifted && !app.editing) return;
  for (const [name, l] of Object.entries(labels)) {
    if (l.el.hidden) continue;
    const [x, y] = onScreen(name);
    const from = l.side === 'left' ? 32 + l.width + 12 : innerWidth - 32 - l.width - 12;
    const elbow = l.side === 'left' ? Math.max(from + 10, elbowOf('left')) : Math.min(from - 10, elbowOf('right'));
    l.path.setAttribute('d', `M${from} ${l.y}H${elbow}L${x.toFixed(1)} ${y.toFixed(1)}`);
    l.dot.setAttribute('cx', x.toFixed(1)); l.dot.setAttribute('cy', y.toFixed(1));
    l.lead.classList.toggle('live', pad.parts[name].glow > 0.3);
    l.lead.style.setProperty('--signal', pad.parts[name].color ?? 'var(--accent)');
  }
}

// ---- Text and controls -----------------------------------------------------

function writeStatus() {
  $('status').textContent = !app.connected ? 'No controller connected' : app.paused ? `${app.name} (paused)` : app.name;
}
function writeReadout(action) {
  const el = $('readout');
  if (action) { el.className = 'action'; el.textContent = action === 'mouse_mode' ? `Mouse mode ${app.mouse ? 'on' : 'off'}` : describe(action); app.actionUntil = performance.now() + 1500; return; }
  app.actionUntil = 0; el.className = '';
  const hold = buttonName(app.config?.activate ?? 'view');
  el.textContent = app.editing ? 'Choose a label to change what that button does.'
    : !app.connected ? 'Connect a controller by cable or Bluetooth.'
    : app.paused ? 'Paused. The controller does nothing on this PC.'
    : app.shifted ? 'Press a button.'
    : app.mouse ? `Sticks move, ${buttonName('lb')} and ${buttonName('rb')} click. Hold a trigger to scroll.`
    : `Hold ${hold} to control your PC.`;
}
/** The button that switches mouse mode. */
function mouseButton() {
  const found = Object.entries(app.config?.buttons ?? {}).find(([, action]) => action === 'mouse_mode');
  return found ? buttonName(found[0]).replace(/^(?=[A-Z][a-z])./, c => c.toLowerCase()) : 'a button you choose';
}
function refresh() {
  wake();
  pad.state.straight = app.shifted || app.editing;
  body.classList.toggle('shifted', app.shifted);
  body.classList.toggle('editing', app.editing);
  body.classList.toggle('mousing', app.mouse);
  $('mouse-how').textContent = `Turn it on or off with ${buttonName(app.config?.activate ?? 'view')} + ${mouseButton()}. Sticks move, ${buttonName('lb')} and ${buttonName('rb')} click. Hold a trigger to scroll.`;
  $('readout').hidden = !$('mouse-panel').hidden; // the panel covers it
  $('edit').textContent = app.editing ? 'Done' : 'Change buttons';
  $('edit').setAttribute('aria-pressed', app.editing);
  $('pause').textContent = app.paused ? 'Resume' : 'Pause';
  $('pause').setAttribute('aria-pressed', app.paused);
  writeStatus();
  if (!app.actionUntil) writeReadout();
}
const soundModes = document.querySelectorAll(".sound-mode button");
function writeVibration() {
  const { on, strength, mode } = app.config.vibration;
  for (const button of soundModes) {
    button.setAttribute("aria-pressed", button.dataset.mode === mode);
  }
  $('vibrate').checked = on; $('strength').disabled = !on; $('strength').value = strength;
  $('strength').style.setProperty('--fill', (strength - 5) / 95 * 100 + '%');
  $('percent').textContent = strength + '%';
}
const PERCENTS = { 'speed': 'speed', 'speed-right': 'speed_right', 'haptics': 'haptics' };
function writeMouse() {
  const mouse = app.config.mouse;
  for (const [id, field] of Object.entries(PERCENTS)) {
    $(id).value = mouse[field];
    $(id).style.setProperty('--fill', mouse[field] + '%');
    $(id).nextElementSibling.textContent = mouse[field] + '%';
  }
  $('split').checked = mouse.split;
  $('speed-right-row').hidden = !mouse.split;
  $('speed-name').textContent = mouse.split ? 'Left stick' : 'Pointer speed';
}
function changeMouse(save) {
  app.config.mouse = { split: $('split').checked, ...Object.fromEntries(Object.entries(PERCENTS).map(([id, field]) => [field, Number($(id).value)])) };
  writeMouse();
  send({ type: 'mousesettings', mouse: app.config.mouse, save });
}
for (const id of Object.keys(PERCENTS)) {
  $(id).addEventListener('input', () => changeMouse(false));
  $(id).addEventListener('change', () => changeMouse(true));
}
$('split').addEventListener('change', () => changeMouse(true));
/** Stays open until it is closed, so that the speed can be tried while changing it. */
function openMouse(open) { $('mouse-panel').hidden = !open; $('mouse-tab').setAttribute('aria-expanded', open); refresh(); }
$('mouse-tab').addEventListener('click', () => { closeEditor(); openMouse($('mouse-panel').hidden); });
function changeVibration(save) {
  app.config.vibration.on = $('vibrate').checked;
  app.config.vibration.strength = Number($('strength').value);
  writeVibration();
  send({ type: 'vibration', ...app.config.vibration, save });
}
for (const button of soundModes) {
  button.addEventListener("click", () => {
    app.config.vibration.mode = button.dataset.mode;
    changeVibration(true);
  });
}
$('vibrate').addEventListener('change', () => changeVibration(true));
$('strength').addEventListener('input', () => changeVibration(false));
$('strength').addEventListener('change', () => changeVibration(true));
$('pause').addEventListener('click', () => { app.paused = !app.paused; send({ type: 'pause', on: app.paused }); refresh(); });
$('mouse').addEventListener('change', () => send({ type: 'mouse', on: $('mouse').checked })); // Rust answers with "mouse"
$('edit').addEventListener('click', () => { app.editing = !app.editing; closeEditor(); openMouse(false); app.actionUntil = 0; writeLabels(); refresh(); });

// ---- Look and wave color ---------------------------------------------------

// Green, teal, cyan, light blue: bright enough for the dark window, and close enough to suit each other.
const COLORS = ['#3fdc8b', '#2ed3ae', '#33cbd6', '#4bb8f5', '#7aa8ff'].map(c => c.match(/\w\w/g).map(v => parseInt(v, 16)));
function colorAt(place) {
  const at = place * (COLORS.length - 1), i = Math.min(COLORS.length - 2, Math.floor(at));
  return `rgb(${COLORS[i].map((v, k) => Math.round(v + (COLORS[i + 1][k] - v) * (at - i))).join(', ')})`;
}
function changeColor(place, done) {
  const color = colorAt(place);
  light.accent.value.set(color);
  document.documentElement.style.setProperty('--accent', color);
  if (done) remember('color', place);
}
const COLOR_WORDS = ['Green', 'Teal', 'Cyan', 'Light blue', 'Blue'];

$('looks').append(...LOOKS.map(look => {
  const { leftStick: l, rightStick: r, dpad: d } = look.spot, svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const hole = ([x, y], size) => `M${x - size} ${-y}a${size} ${size} 0 1 0 ${2 * size} 0a${size} ${size} 0 1 0 ${-2 * size} 0z`;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '-8.6 -4.6 17.2 12'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('d', 'M' + outlineOf(look).filter((_, i) => i % 5 === 0).map(([x, y]) => `${x.toFixed(2)} ${(-y).toFixed(2)}`).join('L') + 'z' + hole(l, 1.25) + hole(r, 1.25)
    + `M${d[0] - 0.35} ${-d[1] - 1.1}h.7v.75h.75v.7h-.75v.75h-.7v-.75h-.75v-.7h.75z`);
  svg.style.setProperty('--paint', look.paint.shell[0]);
  svg.append(path);
  return svg;
}));
nameLook(wanted);
const looks = new Slider($('looks'), { stops: LOOKS.length, value: LOOKS.indexOf(wanted), calm, text: i => LOOKS[i].name, change: i => changeLook(LOOKS[i]) });

// Each kind of controller has a default look. `config.json` keeps them.
const defaults = [...document.querySelectorAll('#default-looks select')];
/** Switches to the default look for the controller that is connected. */
function useDefault() {
  const look = LOOKS.find(l => l.id === app.config?.looks?.[app.kind in app.config.looks ? app.kind : 'other']);
  if (!look) return;
  looks.set(LOOKS.indexOf(look)); changeLook(look);
}
function openDefaults(open) { $('default-looks').hidden = !open; $('defaults').setAttribute('aria-expanded', open); }
for (const select of defaults) {
  select.append(...LOOKS.map(l => new Option(l.name, l.id)));
  select.addEventListener('change', () => {
    app.config.looks = Object.fromEntries(defaults.map(s => [s.dataset.kind, s.value]));
    send({ type: 'looks', looks: app.config.looks });
    if (app.connected && select.dataset.kind === (app.kind in app.config.looks ? app.kind : 'other')) useDefault();
  });
}
$('defaults').addEventListener('click', () => openDefaults($('default-looks').hidden));
addEventListener('pointerdown', e => { if (!e.target.closest('#default-looks, #defaults')) openDefaults(false); });

const savedColor = Number(recall('color') ?? 0.42);
new Slider($('color'), {
  value: savedColor >= 0 && savedColor <= 1 ? savedColor : 0.42, calm, text: v => COLOR_WORDS[Math.round(v * 4)],
  change(place, done) {
    changeColor(place, done);
    // Show the color where it will be used, but not faster than the eye can follow.
    if (done || performance.now() - (this.shown ?? 0) > 260) { this.shown = performance.now(); pad.show(); }
    wake();
  },
});
changeColor(savedColor >= 0 && savedColor <= 1 ? savedColor : 0.42, false);

// ---- Changing a button -----------------------------------------------------

const DETAIL = {
  open: ['Program, file or web address', 'spotify: or https://example.com'],
  keys: ['Keys, joined with +', 'ctrl+shift+esc'],
};
$('action').append(...[['none', 'Nothing'], ...Object.entries(ACTIONS), ['open', 'Open something'], ['keys', 'Press a keyboard shortcut']].map(([v, t]) => new Option(t, v)));

function showDetail() {
  const d = DETAIL[$('action').value];
  $('detail-row').hidden = !d;
  if (d) { $('detail-name').textContent = d[0]; $('detail').placeholder = d[1]; }
}
function openEditor(name) {
  const current = app.config.buttons[name] || 'none', kind = /^(open|keys):/.exec(current)?.[1];
  app.editingButton = name;
  $('editor-title').textContent = `${buttonName(app.config.activate)} + ${buttonName(name)}`;
  $('action').value = kind ?? current;
  $('detail').value = kind ? current.slice(5).trim() : '';
  $('editor-error').textContent = '';
  showDetail();
  const e = $('editor'), l = labels[name]; e.hidden = false;
  e.style.left = l.side === 'left' ? '32px' : ''; e.style.right = l.side === 'right' ? '32px' : '';
  e.style.top = Math.max(20, Math.min(l.y - 24, innerHeight - e.offsetHeight - 90)) + 'px';
  $('action').focus();
}
function closeEditor() {
  if (app.editingButton) labels[app.editingButton].el.focus({ focusVisible: false });
  $('editor').hidden = true; app.editingButton = null;
}
$('action').addEventListener('change', () => { showDetail(); if (DETAIL[$('action').value]) { $('detail').value = ''; $('detail').focus(); } });
$('cancel').addEventListener('click', closeEditor);
addEventListener('contextmenu', e => e.preventDefault());
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('default-looks').hidden) { openDefaults(false); $('defaults').focus(); } else if (!$('mouse-panel').hidden) { openMouse(false); $('mouse-tab').focus(); } else if (!$('editor').hidden) closeEditor(); else if (app.editing) $('edit').click(); } });
$('editor').addEventListener('submit', e => {
  e.preventDefault();
  const kind = $('action').value;
  // Rust checks it, saves it and answers with "config" or "rejected".
  send({ type: 'button', button: app.editingButton, action: DETAIL[kind] ? `${kind}:${$('detail').value.trim()}` : kind });
});

// ---- Messages from Rust ----------------------------------------------------

const ORDER = ['a', 'b', 'x', 'y', 'lb', 'rb', 'up', 'down', 'left', 'right', 'view', 'menu', 'home', 'ls', 'rs'];
let rise = 0, lastBeat = -1, lastTick = -1;
const receive = {
  frame({ maximized }) {
    body.classList.toggle('maximized', maximized);
    $('maximize').title = maximized ? 'Restore' : 'Maximize';
    $('maximize').setAttribute('aria-label', $('maximize').title);
  },
  config(m) { app.config = m.config; app.paused = m.paused; writeVibration(); writeMouse(); for (const s of defaults) s.value = m.config.looks[s.dataset.kind]; writeLabels(); closeEditor(); refresh(); },
  rejected(m) { $('editor-error').textContent = m.error; },
  pad(m) {
    Object.assign(app, { connected: m.connected, name: m.name, kind: m.kind });
    pad.state.connected = m.connected; pad.setKind(m.kind);
    if (!m.connected) { receive.input({ buttons: 0, axes: [0, 0, 0, 0, 0, 0] }); receive.motors({ low: 0, high: 0 }); pad.state.turn = null; app.shifted = false; }
    writeLabels(); refresh();
    // Only when it has just connected, so that opening the window again keeps the look you picked.
    if (m.connected && String(m.since) !== recall('since')) { remember('since', m.since); useDefault(); }
  },
  input(m) {
    ORDER.forEach((name, i) => pad.press(name, (m.buttons >> i & 1) === 1));
    pad.press('lt', m.axes[4] > 0.5); pad.press('rt', m.axes[5] > 0.5);
    pad.axes(m.axes);
  },
  shift(m) { app.shifted = m.on; app.actionUntil = 0; writeLabels(); refresh(); },
  mouse(m) { app.mouse = $('mouse').checked = m.on; refresh(); },
  action(m) { writeReadout(m.action); },
  motors(m) {
    // The motors rise steeply at the start of a beat, then fade.
    // Beats are found as if at full strength, so that a gentle setting still shows them.
    const full = 100 / Math.max(10, app.config?.vibration.strength ?? 100), low = pad.state.motors[0] * full, high = pad.state.motors[1] * full;
    const size = (0.55 + 0.45 / full) * (calm.matches ? 0.3 : 1), nowLow = Math.min(1, m.low * full), nowHigh = Math.min(1, m.high * full);
    if (nowLow > low + 0.12) { rise += nowLow - low; if (rise > 0.18 && clock - lastBeat > 0.09) { pad.beat(nowLow * size); lastBeat = clock; } } else rise = 0;
    if (nowHigh > high + 0.15 && clock - lastTick > 0.06 && clock - lastBeat > 0.05) { pad.tick(nowHigh * size); lastTick = clock; }
    pad.state.motors = [m.low, m.high];
  },
  turn(m) { pad.state.turn = m.angles; },
};
window.joyshift = message => { receive[message.type]?.(message); wake(); };

// ---- Turning it by hand ----------------------------------------------------

let grab = null;
$('stage').addEventListener('pointerdown', e => { grab = [e.clientX, e.clientY]; $('stage').setPointerCapture(e.pointerId); });
$('stage').addEventListener('pointermove', e => {
  if (!grab) return;
  wake();
  pad.state.drag = [(e.clientX - grab[0]) * 0.008, THREE.MathUtils.clamp((e.clientY - grab[1]) * 0.006, -1.3, 1.1)];
});
for (const type of ['pointerup', 'pointercancel']) $('stage').addEventListener(type, () => { grab = pad.state.drag = null; wake(); });

// ---- Frames ----------------------------------------------------------------

// Drawing costs battery. It runs at 60 frames a second while something happens,
// slows down while the controller only floats, and stops when nobody touches it.
const LIVELY = 1000 / 60, FLOATING = 1000 / 30, FLOAT_FOR = 20000;
let clock = 0, before = 0, due = 0, ready = false, dim = 0, float = 0, touched = 0, drawing = false;
function wake() {
  touched = performance.now();
  if (!drawing && ready) { drawing = true; before = touched; due = 0; requestAnimationFrame(frame); }
}
const run = fixedSteps(dt => { clock += dt; pad.step(dt, clock, float); leaving?.step(dt, clock, 0); });

function frame(now) {
  if (now < due - 2) return requestAnimationFrame(frame);
  const dt = Math.min(Math.max(now - before, 0) / 1000, 0.1); before = now;
  const idle = now - touched, resting = idle > FLOAT_FOR;
  float += ((pad.state.connected && !resting && !calm.matches ? 1 : 0) - float) * (1 - Math.exp(-dt * 1.5));
  if (float < 0.002 && (resting || calm.matches)) float = 0;
  run(dt);
  pad.draw(dt); pad.glow(dt);
  if (leaving) {
    leaving.draw(dt);
    if (Math.abs(leaving.pose.x.value) > 20) { scene.remove(leaving.root); leaving = null; }
  }

  const [low, high] = pad.state.motors;
  dots.uniforms.uLevel.value += (low - dots.uniforms.uLevel.value) * (1 - Math.exp(-dt * 14));
  const rippling = stepLight(dt);
  const wantDim = app.shifted ? 1 : 0;
  dim += (wantDim - dim) * (1 - Math.exp(-dt * 9));
  wall.uniforms.uDim.value = dim;
  key.intensity = 1.75 - 0.65 * dim; rim.intensity = 1.6 + 1.6 * dim;
  scene.environmentIntensity = 0.6 - 0.08 * dim;
  // The shadow tightens as the controller sinks and slides with it.
  const lift = pad.pose.y.value;
  floor.scale.set(22 + lift * 1.2, 7 + lift * 0.5, 1);
  floor.position.x = pad.pose.x.value;
  floor.material.opacity = THREE.MathUtils.clamp(0.62 - lift * 0.07 + 0.1 * dim - Math.abs(pad.pose.x.value) * 0.03, 0, 1);
  if (app.actionUntil && now > app.actionUntil) writeReadout();
  renderer.render(scene, camera);
  drawLeads();

  const settled = Math.abs(dim - wantDim) < 0.003 && !rippling && !leaving && !app.actionUntil;
  // Wait a moment first: right after waking, nothing has had time to start moving.
  if (settled && idle > 1000 && float === 0 && pad.still()) { drawing = false; return; }
  due = now + (settled && idle > 1500 ? FLOATING : LIVELY);
  requestAnimationFrame(frame);
}

document.fonts.load('700 78px "Archivo Variable"').finally(() => {
  pad.setKind(app.kind);
  resize(); addEventListener('resize', resize);
  refresh();
  send({ type: 'ready' });
  // The graphics chip needs a moment to prepare. Start moving only then, so that the entrance is seen.
  renderer.compileAsync(scene, camera).then(() => { ready = true; wake(); });
});
