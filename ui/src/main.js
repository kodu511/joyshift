// The JoyShift window. Rust sends what the controller does; this shows it.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildPad, SIGNAL } from './pad.js';
import { fixedSteps } from './physics.js';

const $ = id => document.getElementById(id);
const send = message => window.ipc?.postMessage(JSON.stringify(message));
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const body = document.body;

// ---- Words -----------------------------------------------------------------

const ACTIONS = {
  play_pause: 'Play or pause', next_track: 'Next track', previous_track: 'Previous track',
  volume_up: 'Volume up', volume_down: 'Volume down', mute: 'Mute',
  brightness_up: 'Brightness up', brightness_down: 'Brightness down',
  next_window: 'Next window', previous_window: 'Previous window', show_desktop: 'Show desktop',
};
const NAMES = {
  a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', view: 'View', menu: 'Menu', home: 'Home',
  up: 'D-pad up', down: 'D-pad down', left: 'D-pad left', right: 'D-pad right', ls: 'Left stick click', rs: 'Right stick click',
};
const PLAYSTATION = { a: 'Cross', b: 'Circle', x: 'Square', y: 'Triangle', lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', view: 'Create or Share', menu: 'Options', home: 'PS', ls: 'L3', rs: 'R3' };
const NINTENDO = { a: 'B', b: 'A', x: 'Y', y: 'X', lb: 'L', rb: 'R', lt: 'ZL', rt: 'ZR', view: 'Minus', menu: 'Plus' };
const LEFT = ['lt', 'lb', 'view', 'ls', 'up', 'left', 'right', 'down'];
const RIGHT = ['rt', 'rb', 'y', 'b', 'x', 'a', 'menu', 'rs'];

const app = { config: null, kind: 'xbox', connected: false, name: '', shifted: false, editing: false, editingButton: null, actionUntil: 0, paused: false };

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

const renderer = new THREE.WebGLRenderer({ canvas: $('stage'), antialias: true, alpha: true, powerPreference: 'low-power' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(28, 1, 1, 120);
const generator = new THREE.PMREMGenerator(renderer);
scene.environment = generator.fromScene(new RoomEnvironment(), 0.04).texture;

const key = new THREE.DirectionalLight('#ffffff', 2.2);
key.position.set(-7, 15, 13);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.radius = 5;
key.shadow.bias = -0.0006;
key.shadow.normalBias = 0.05;
Object.assign(key.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 50 });
const rim = new THREE.DirectionalLight('#ffffff', 1.2);
rim.position.set(9, 7, -10);
const heat = new THREE.PointLight(SIGNAL, 0, 40, 1.4); // glows under the controller while it rumbles
heat.position.set(0, -6, 2);
scene.add(key, rim, heat);

const FLOOR = -7;
const shade = document.createElement('canvas'); shade.width = shade.height = 256;
{
  const g = shade.getContext('2d'), soft = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (let i = 0; i <= 10; i++) soft.addColorStop(i / 10, `rgba(0,0,0,${(0.5 + 0.5 * Math.cos(Math.PI * i / 10)) ** 1.4})`);
  g.fillStyle = soft; g.fillRect(0, 0, 256, 256);
}
const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(shade), transparent: true, depthWrite: false }));
floor.rotation.x = -Math.PI / 2; floor.position.y = FLOOR;
scene.add(floor);

const pad = buildPad();
scene.add(pad.root);

// Each strong beat sends a ring across the floor.
const ripples = Array.from({ length: 6 }, () => {
  const m = new THREE.Mesh(new THREE.RingGeometry(0.975, 1, 128), new THREE.MeshBasicMaterial({ color: SIGNAL, transparent: true, opacity: 0, toneMapped: false, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = FLOOR + 0.02; m.userData.age = 9; scene.add(m);
  return m;
});
let nextRipple = 0, lastLow = 0, lastRipple = 0;
function ripple(strength, time) {
  if (time - lastRipple < 0.12) return;
  lastRipple = time;
  const r = ripples[nextRipple++ % ripples.length];
  Object.assign(r.userData, { age: 0, strength });
}

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // Leave room for the labels on both sides.
  const distance = Math.max(33, 33 * 1.55 / camera.aspect);
  camera.position.set(0, 7.5, distance);
  camera.lookAt(0, -0.9, 0);
  camera.updateProjectionMatrix();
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

function placeLabels() {
  for (const names of [LEFT, RIGHT]) {
    const shown = names.filter(n => !labels[n].el.hidden);
    const top = 118, bottom = innerHeight - 128, gap = Math.min(66, (bottom - top) / Math.max(1, shown.length - 1));
    const start = (top + bottom) / 2 - gap * (shown.length - 1) / 2;
    shown.forEach((n, i) => { labels[n].y = start + gap * i; labels[n].el.style.top = labels[n].y + 'px'; });
  }
  for (const l of Object.values(labels)) l.width = l.el.offsetWidth;
}

const point = new THREE.Vector3();
function drawLeads() {
  if (!app.shifted && !app.editing) return;
  for (const [name, l] of Object.entries(labels)) {
    if (l.el.hidden) continue;
    pad.root.localToWorld(point.copy(pad.parts[name].spot)).project(camera);
    const x = (point.x + 1) / 2 * innerWidth, y = (1 - point.y) / 2 * innerHeight;
    const from = l.side === 'left' ? 32 + l.width + 12 : innerWidth - 32 - l.width - 12;
    const elbow = l.side === 'left' ? Math.max(from + 10, 232) : Math.min(from - 10, innerWidth - 232);
    l.path.setAttribute('d', `M${from} ${l.y}H${elbow}L${x.toFixed(1)} ${y.toFixed(1)}`);
    l.dot.setAttribute('cx', x.toFixed(1)); l.dot.setAttribute('cy', y.toFixed(1));
    l.lead.classList.toggle('live', pad.parts[name].glow > 0.3);
    l.lead.style.setProperty('--signal', pad.parts[name].color);
  }
}

// ---- Text and controls -----------------------------------------------------

function writeStatus() {
  $('status').textContent = !app.connected ? 'No controller connected' : app.paused ? `${app.name} (paused)` : app.name;
}
function writeReadout(action) {
  const el = $('readout');
  if (action) { el.className = 'action'; el.textContent = describe(action); app.actionUntil = performance.now() + 1500; return; }
  app.actionUntil = 0; el.className = '';
  const hold = buttonName(app.config?.activate ?? 'view');
  el.textContent = app.editing ? 'Choose a label to change what that button does.'
    : !app.connected ? 'Connect a controller by cable or Bluetooth.'
    : app.paused ? 'Paused. The controller does nothing on this PC.'
    : app.shifted ? 'Press a button.'
    : `Hold ${hold} to control your PC.`;
}
function refresh() {
  body.classList.toggle('shifted', app.shifted);
  body.classList.toggle('editing', app.editing);
  $('edit').textContent = app.editing ? 'Done' : 'Change buttons';
  $('edit').setAttribute('aria-pressed', app.editing);
  $('pause').textContent = app.paused ? 'Resume' : 'Pause';
  $('pause').setAttribute('aria-pressed', app.paused);
  writeStatus();
  if (!app.actionUntil) writeReadout();
}
function writeVibration() {
  const { on, strength } = app.config.vibration;
  $('vibrate').checked = on; $('strength').disabled = !on; $('strength').value = strength;
  $('strength').style.setProperty('--fill', (strength - 5) / 95 * 100 + '%');
  $('percent').textContent = strength + '%';
}
function changeVibration(save) {
  app.config.vibration = { on: $('vibrate').checked, strength: Number($('strength').value) };
  writeVibration();
  send({ type: 'vibration', ...app.config.vibration, save });
}
$('vibrate').addEventListener('change', () => changeVibration(true));
$('strength').addEventListener('input', () => changeVibration(false));
$('strength').addEventListener('change', () => changeVibration(true));
$('pause').addEventListener('click', () => { app.paused = !app.paused; send({ type: 'pause', on: app.paused }); refresh(); });
$('edit').addEventListener('click', () => { app.editing = !app.editing; closeEditor(); app.actionUntil = 0; writeLabels(); refresh(); });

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
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('editor').hidden) closeEditor(); else if (app.editing) $('edit').click(); } });
$('editor').addEventListener('submit', e => {
  e.preventDefault();
  const kind = $('action').value;
  // Rust checks it, saves it and answers with "config" or "rejected".
  send({ type: 'button', button: app.editingButton, action: DETAIL[kind] ? `${kind}:${$('detail').value.trim()}` : kind });
});

// ---- Messages from Rust ----------------------------------------------------

const ORDER = ['a', 'b', 'x', 'y', 'lb', 'rb', 'up', 'down', 'left', 'right', 'view', 'menu', 'home', 'ls', 'rs'];
const receive = {
  config(m) { app.config = m.config; app.paused = m.paused; writeVibration(); writeLabels(); closeEditor(); refresh(); },
  rejected(m) { $('editor-error').textContent = m.error; },
  pad(m) {
    Object.assign(app, { connected: m.connected, name: m.name, kind: m.kind });
    pad.state.connected = m.connected; pad.setKind(m.kind);
    if (!m.connected) { receive.input({ buttons: 0, axes: [0, 0, 0, 0, 0, 0] }); receive.motors({ low: 0, high: 0 }); pad.state.turn = null; app.shifted = false; }
    writeLabels(); refresh();
  },
  input(m) {
    ORDER.forEach((name, i) => pad.press(name, (m.buttons >> i & 1) === 1));
    pad.press('lt', m.axes[4] > 0.5); pad.press('rt', m.axes[5] > 0.5);
    pad.axes(m.axes);
  },
  shift(m) { app.shifted = m.on; app.actionUntil = 0; writeLabels(); refresh(); },
  action(m) { writeReadout(m.action); },
  motors(m) { pad.state.motors = [m.low, m.high]; },
  turn(m) { pad.state.turn = m.angles; },
};
window.joyshift = message => receive[message.type]?.(message);

// ---- Turning it by hand ----------------------------------------------------

let grab = null;
$('stage').addEventListener('pointerdown', e => { grab = [e.clientX, e.clientY]; $('stage').setPointerCapture(e.pointerId); });
$('stage').addEventListener('pointermove', e => {
  if (grab) pad.state.drag = [(e.clientX - grab[0]) * 0.008, THREE.MathUtils.clamp((e.clientY - grab[1]) * 0.006, -1.3, 1.1)];
});
for (const type of ['pointerup', 'pointercancel']) $('stage').addEventListener(type, () => { grab = pad.state.drag = null; });

// ---- Frames ----------------------------------------------------------------

let clock = 0, before = performance.now(), dim = 0;
const run = fixedSteps(dt => { clock += dt; pad.step(dt, clock, calm.matches); });
function frame(now) {
  const dt = Math.min((now - before) / 1000, 0.1); before = now;
  run(dt);
  pad.draw(dt);
  const [low, high] = pad.state.motors;
  if (low > 0.45 && low > lastLow + 0.15) ripple(low, clock);
  lastLow = low;
  for (const r of ripples) {
    const u = r.userData; u.age += dt;
    r.scale.setScalar(2.5 + u.age * 17);
    r.material.opacity = Math.max(0, 1 - u.age / 0.9) * 0.75 * (u.strength ?? 0);
  }
  heat.intensity += (Math.max(low, high * 0.6) * 120 - heat.intensity) * (1 - Math.exp(-dt * 18));
  dim += ((app.shifted ? 1 : 0) - dim) * (1 - Math.exp(-dt * 9));
  key.intensity = 2.2 - 1.3 * dim; rim.intensity = 1.2 + 2.6 * dim;
  scene.environmentIntensity = 0.75 - 0.4 * dim;
  // The shadow tightens as the controller sinks and slides with it.
  const lift = pad.pose.y.value;
  floor.scale.set(21 + lift * 1.2, 9 + lift * 0.6, 1);
  floor.position.x = pad.pose.x.value;
  floor.material.opacity = THREE.MathUtils.clamp(0.5 - lift * 0.07 + 0.2 * dim, 0, 1);
  if (app.actionUntil && now > app.actionUntil) writeReadout();
  renderer.render(scene, camera);
  drawLeads();
  requestAnimationFrame(frame);
}

document.fonts.load('700 78px "Archivo Variable"').finally(() => {
  pad.setKind('xbox');
  resize(); addEventListener('resize', resize);
  refresh();
  requestAnimationFrame(frame);
  send({ type: 'ready' });
});
