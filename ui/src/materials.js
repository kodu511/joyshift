// Paint and finish. Details too fine for triangles are drawn per pixel:
// the grid of tiny tiles, panel gaps, contact shadows, and light moving through the grid.
import * as THREE from 'three';
import { WELL } from './looks.js';

const WAVES = 8;
export const CELL = 0.135; // one tile of the grid
const texture = (data, w, h, format, filter) => {
  const t = new THREE.DataTexture(data, w, h, format);
  t.magFilter = t.minFilter = filter; t.needsUpdate = true;
  return t;
};

/**
 * A small picture with one pixel for each tile, saying how brightly it is lit.
 * It is worked out here once a frame, which is far less work than doing it
 * again for every pixel on the screen.
 */
class Glow {
  constructor(cell, width, height, left, bottom, { speed, front, trail, fade }) {
    Object.assign(this, { cell, width, height, left, bottom, speed, front, trail, fade, dark: false });
    this.data = new Uint8Array(width * height * 4);
    this.map = { value: texture(this.data, width, height, THREE.RGBAFormat, THREE.NearestFilter) };
  }
  /** `more(x, y, tile)` is extra white light for a tile, or nothing. */
  draw(waves, more) {
    if (!waves.length && !more) {
      if (!this.dark) { this.data.fill(0); this.map.value.needsUpdate = true; this.dark = true; }
      return;
    }
    const { data, width, height, cell } = this;
    const live = waves.map(w => [...w.at, w.age * this.speed, w.strength * Math.exp(-w.age * this.fade) * Math.min(1, (LASTS - w.age) / 0.3), w.tint]);
    for (let j = 0, tile = 0; j < height; j++) for (let i = 0; i < width; i++, tile++) {
      const x = (this.left + i + 0.5) * cell, y = (this.bottom + j + 0.5) * cell, white = more ? more(x, y, tile) : 0;
      let r = white, g = white, b = white, push = 0;
      r *= light.accent.value.r; g *= light.accent.value.g; b *= light.accent.value.b;
      for (const [wx, wy, reach, power, tint] of live) {
        const far = Math.hypot(x - wx, y - wy) - reach; // behind the front the light trails off
        const lit = power * (far > 0 ? Math.exp(-far * far * this.front) : Math.exp(far * this.trail));
        r += tint.r * lit; g += tint.g * lit; b += tint.b * lit; push += lit;
      }
      const o = tile * 4; // stored at half strength, to leave room above 1
      data[o] = Math.min(255, r * 127); data[o + 1] = Math.min(255, g * 127); data[o + 2] = Math.min(255, b * 127); data[o + 3] = Math.min(255, push * 127);
    }
    this.map.value.needsUpdate = true; this.dark = false;
  }
}

const LASTS = 1.3;
const skin = new Glow(CELL, 120, 90, -60, -48, { speed: 15, front: 9, trail: 1.5, fade: 3.2 });
export const ground = new Glow(0.9, 100, 56, -50, -28, { speed: 22, front: 0.6, trail: 0.45, fade: 2.4 });
const noise = Float32Array.from({ length: 120 * 90 }, () => Math.random());

/** Shared by every material that lights up. */
export const light = {
  ring: { value: new THREE.Vector2() }, // glow around the left and right stick
  meter: new THREE.Vector2(), // how far each grip fills with light, one for each motor
  time: { value: 0 },
  on: { value: 0 }, // 1 while a controller is connected
  accent: { value: new THREE.Color('#2cc8c8') }, // the wave color
  grid: true, // whether tiles light up one by one, or the light is soft
};
let waves = [];
/** Sends a ring of light through the grid from a spot on the controller. */
export function wave(at, strength, tint = light.accent.value) {
  waves = [...waves.slice(1 - WAVES), { at, strength, tint: new THREE.Color(tint), age: 0 }];
}

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Moves the light on by a moment. Returns whether any can still be seen. */
export function stepLight(dt) {
  for (const w of waves) w.age += dt;
  waves = waves.filter(w => w.age < LASTS);
  // Each grip fills from its tip: the heavy motor on the left, the light one on the right.
  const { x, y } = light.meter, shown = [x, y].map(level => smooth(0, 0.12, level)), tops = [x, y].map(level => -6.4 + 7.3 * level);
  skin.draw(waves, x + y < 0.004 ? null : (px, py, tile) => {
    const side = px < 0 ? 0 : 1, out = Math.abs(px);
    if (out < 2.2 || !shown[side] || py > tops[side] + 0.5) return 0;
    return (1 - smooth(tops[side] - 1.4, tops[side] + 0.5, py + (light.grid ? noise[tile] : 0.5) * 1.1)) * smooth(2.2, 4.4, out) * shown[side] * (light.grid ? 0.2 + 0.55 * noise[tile] : 0.45);
  });
  ground.draw(waves.map(w => ({ ...w, at: [w.at[0], 0], tint: WHITE })));
  return waves.length > 0;
}
const WHITE = new THREE.Color('#fff');

const SHARED = /* glsl */`
  uniform vec2 uRing; uniform float uTime, uOn; uniform vec3 uAccent; uniform sampler2D uSkin;
  vec4 lightOf(ivec2 tile) { // color, and how far the wave lifts the shell
     return texelFetch(uSkin, clamp(tile + ivec2(60, 48), ivec2(0), ivec2(119, 89)), 0) * 2.0;
  }
  vec4 softLight(vec2 p) { // blended between tiles
    vec2 q = p / ${CELL} - 0.5, f = fract(q); ivec2 i = ivec2(floor(q));
    return mix(mix(lightOf(i), lightOf(i + ivec2(1, 0)), f.x), mix(lightOf(i + ivec2(0, 1)), lightOf(i + ivec2(1, 1)), f.x), f.y);
  }
  vec3 rainbow(float angle) { return pow(0.5 + 0.5 * cos(angle + uTime * 0.35 + vec3(0.0, -2.1, 2.1)), vec3(1.9)) * vec3(1.0, 0.86, 1.05); }`;

/** Adds per-pixel code to a physical material. `p` is the point on the part, in its own space. */
function detail(material, { declare = '', color = '', finish = '', height = '0.0', glow = '', swell = false, uniforms = {} }) {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uRing: light.ring, uSkin: skin.map, uTime: light.time, uOn: light.on, uAccent: light.accent }, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\nvarying vec3 vSpot, vSide;\n${swell ? SHARED : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvSpot = position; vSide = normal;${swell ? 'transformed += normal * min(softLight(position.xy).a, 1.0) * 0.11;' : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSpot, vSide;\n${SHARED}\n${declare}\nfloat relief(vec3 p) { return ${height}; }`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n{ vec3 p = vSpot; ${color} }`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n{ vec3 p = vSpot; ${finish} }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec3 dx = dFdx(vSpot), dy = dFdy(vSpot), sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
          float h = relief(vSpot);
          vec2 slope = vec2(relief(vSpot + dx) - h, relief(vSpot + dy) - h);
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float area = dot(sx, r1) * faceDirection;
          if (dot(slope, slope) > 0.0) normal = normalize(abs(area) * normal - sign(area) * (slope.x * r1 + slope.y * r2));
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n{ vec3 p = vSpot; ${glow} }`);
  };
  material.customProgramCacheKey = () => declare + color + finish + height + glow + swell;
  return material;
}

const v2 = ([x, y]) => `vec2(${x.toFixed(3)}, ${y.toFixed(3)})`;
const paint = options => new THREE.MeshStandardMaterial({ metalness: 0, ...options });

/** For each spot on the face: how open the grid is there, and how much of the light the controls leave. */
function bake(contacts) {
  const w = 512, h = 410, data = new Uint8Array(w * h * 2);
  for (let j = 0, o = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (i + 0.5) / 32 - 8, y = (j + 0.5) / 32 - 6.4;
    let open = 1, shade = 1;
    for (const [cx, cy, radius, dark = 0.5] of contacts) {
      const d = Math.hypot(x - cx, y - cy) - radius;
      if (d < 0.22) open *= smooth(0.1, 0.22, d);
      if (d < 0.9) shade *= 1 - dark * Math.exp(-Math.max(d, 0) * 7);
    }
    data[o++] = open * 255; data[o++] = shade * 255;
  }
  const t = texture(data, w, h, THREE.RGFormat, THREE.LinearFilter);
  t.unpackAlignment = 1;
  return t;
}

/** The shell. `contacts` are the controls on it: x, y, radius, and how dark the shadow around them is. */
export function shellMaterial({ shell, paint: { shell: [color, roughness] }, spot, grid, rainbow }, contacts) {
  const halo = `
    vec2 l = p.xy - ${v2(spot.leftStick)}, r = p.xy - ${v2(spot.rightStick)};
    vec2 near = exp(-max(vec2(length(l), length(r)) - ${WELL.toFixed(2)}, 0.0) * ${rainbow ? '3.2' : '4.0'}) * step(0.2, p.z);`;
  return detail(paint({ color, roughness }), {
    swell: true, uniforms: { uFace: { value: bake(contacts) } },
    declare: /* glsl */`
      uniform sampler2D uFace; // see bake()
      const float CELL = ${CELL};
      // Worked out once, in the color step: where there is grid, how blurred it is, distance to the panel and the back.
      float open, soft, rim, edge; vec3 lit;
      float gap(float d, float w) { float blur = 0.008 + fwidth(d) * 0.6; return smoothstep(w + blur, w - blur, abs(d)); }
      // The grid lies flat on whichever side the surface faces most.
      vec2 flatten(vec3 p) { vec3 n = abs(vSide); return n.z * 1.7 >= max(n.x, n.y) ? p.xy : n.x > n.y ? p.zy : p.xz; }
      float tile(vec3 p, float blur) {
        vec2 g = abs(fract(flatten(p) / CELL) - 0.5), q = max(g - 0.27, 0.0);
        return 1.0 - smoothstep(0.13 - blur, 0.13 + blur, length(q));
      }
      ${shell.declare}`,
    height: shell.height,
    color: /* glsl */`
      rim = panel(p); edge = back(p);
      vec2 face = p.z > 0.0 ? texture2D(uFace, vec2(p.x + 8.0, p.y + 6.4) / vec2(16.0, 12.8125)).rg : vec2(1.0);
      open = face.x * smoothstep(0.05, 0.14, rim); // the shell stays smooth right around the controls
      soft = clamp(length(fwidth(p)) / CELL * 0.7, 0.05, 0.4);
      vec3 base = diffuseColor.rgb;
      ${shell.color}
      base *= face.y * (1.0 - 0.8 * max(gap(rim, 0.014), gap(edge, 0.024) * step(0.05, rim)));
      ${grid ? 'lit = lightOf(ivec2(floor(p.xy / CELL))).rgb * 1.2 * tile(p, soft) * open;' : `
        lit = softLight(p.xy).rgb;
        base *= 1.0 - 0.8 * min(max(lit.r, max(lit.g, lit.b)), 1.0); // on light paint, color only shows when the paint gets darker`}
      ${rainbow ? `${halo} base *= 1.0 - 0.55 * uOn * (near.x + near.y);` : ''}
      diffuseColor.rgb = base;`,
    finish: shell.finish,
    glow: /* glsl */`
      totalEmissiveRadiance += lit;
      ${halo}
      ${rainbow
        ? 'totalEmissiveRadiance += (rainbow(atan(l.y, l.x)) * near.x * (1.0 + uRing.x) + rainbow(atan(r.y, r.x) + 2.0) * near.y * (1.0 + uRing.y)) * 0.62 * uOn;'
        : 'totalEmissiveRadiance += uAccent * dot(uRing, near) * 0.3;'}
      ${shell.glow ?? ''}`,
  });
}

/** The ring under a stick. It glows as the stick moves, or always, in the colors of the rainbow. */
export const ringMaterial = ({ rainbow, paint: { ring } }, slot, turn) => detail(paint({ color: ring, roughness: 0.3 }), {
  glow: rainbow
    ? `totalEmissiveRadiance += (rainbow(atan(p.y, p.x) + ${turn.toFixed(1)}) * 1.7 + 0.04) * uOn * (1.0 + uRing.${slot});`
    : `totalEmissiveRadiance += uAccent * uRing.${slot} * 0.9;`,
});

/** Rubber stick caps, with a fine diamond grip around the rim. */
export const stickMaterial = color => detail(paint({ color, roughness: 0.62 }), {
  declare: /* glsl */`float rim(vec3 p) { float r = length(p.xy); return smoothstep(0.66, 0.72, r) * smoothstep(0.34, 0.42, p.z); }
    float knurl(vec3 p) { float a = atan(p.y, p.x) * 26.0, h = (length(p.xy) - p.z) * 17.0; return pow(abs(sin(a + h) * sin(a - h)), 0.6); }`,
  height: '0.022 * knurl(p) * rim(p)',
  color: `diffuseColor.rgb *= mix(1.0, 0.62 + 0.5 * knurl(p), rim(p)); diffuseColor.rgb *= mix(0.35, 1.0, smoothstep(-0.05, 0.4, p.z));`,
});

export const satin = ([color, roughness]) => paint({ color, roughness });
export const silver = () => paint({ color: '#d4d7dc', roughness: 0.24, metalness: 1 });

/** A photo studio for reflections: large soft lamps in a dark room. */
export function studio(renderer) {
  const room = new THREE.Scene();
  room.background = new THREE.Color('#2a2a2b');
  const lamp = (w, h, power, x, y, z) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); room.add(m);
  };
  lamp(16, 9, 5.5, -3, 13, 5);
  lamp(4, 15, 4.5, -14, 3, 5);
  lamp(3, 15, 6, 14, 3, -2);
  lamp(12, 5, 1.4, 4, 3, 16);
  lamp(18, 3, 2.2, 0, 7, -14);
  lamp(18, 10, 1.1, 0, -12, 6);
  const maker = new THREE.PMREMGenerator(renderer), map = maker.fromScene(room, 0.02).texture;
  maker.dispose();
  return map;
}
