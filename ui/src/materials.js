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
  grid: true, // whether tiles light up one by one, or the light is soft
  ring: { value: new THREE.Vector2() }, // glow around the left and right stick
  meter: new THREE.Vector2(), // how far each grip fills with light, one for each motor
  on: { value: 0 }, // 1 while a controller is connected
  accent: { value: new THREE.Color('#2cc8c8') }, // the wave color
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
  uniform vec2 uRing; uniform float uOn; uniform vec3 uAccent; uniform sampler2D uSkin;
  vec4 lightOf(ivec2 tile) { // color, and how far the wave lifts the shell
     return texelFetch(uSkin, clamp(tile + ivec2(60, 48), ivec2(0), ivec2(119, 89)), 0) * 2.0;
  }
  vec4 softLight(vec2 p) { // blended between tiles
    vec2 q = p / ${CELL} - 0.5, f = fract(q); ivec2 i = ivec2(floor(q));
    return mix(mix(lightOf(i), lightOf(i + ivec2(1, 0)), f.x), mix(lightOf(i + ivec2(0, 1)), lightOf(i + ivec2(1, 1)), f.x), f.y);
  }`;

/** Adds per-pixel code to a physical material. `p` is the point on the part, in its own space. */
function detail(material, { declare = '', color = '', finish = '', height = '0.0', glow = '', swell = '', uniforms = {} }) {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uRing: light.ring, uSkin: skin.map, uOn: light.on, uAccent: light.accent }, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\nvarying vec3 vSpot, vSide;\n${swell ? SHARED : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvSpot = position; vSide = normal;${swell || ''}`);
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

const GRID = /* glsl */`
  const float CELL = ${CELL};
  // The grid lies flat on whichever side the surface faces most.
  vec2 flatten(vec3 p) { vec3 n = abs(vSide); return n.z * 1.7 >= max(n.x, n.y) ? p.xy : n.x > n.y ? p.zy : p.xz; }
  float tile(vec3 p, float blur) {
    vec2 g = abs(fract(flatten(p) / CELL) - 0.5), q = max(g - 0.27, 0.0);
    return 1.0 - smoothstep(0.13 - blur, 0.13 + blur, length(q));
  }
  float blurOf(vec3 p) { return clamp(length(fwidth(p)) / CELL * 0.7, 0.05, 0.4); }`;
/** The light that spills out from under a moving stick. */
const halo = ({ leftStick, rightStick }) => `
      vec2 l = p.xy - ${v2(leftStick)}, r = p.xy - ${v2(rightStick)};
      vec2 near = exp(-max(vec2(length(l), length(r)) - ${WELL.toFixed(2)}, 0.0) * 4.0) * step(0.2, p.z);
      totalEmissiveRadiance += uAccent * dot(uRing, near) * 0.3;`;

/** The shell. `contacts` are the controls on it: x, y, radius, and how dark the shadow around them is. */
export function shellMaterial({ shell, areas, paint: { shell: [color, roughness] }, spot }, contacts) {
  return detail(paint({ color, roughness }), {
    swell: 'transformed += normal * min(softLight(position.xy).a, 1.0) * 0.11;', uniforms: { uFace: { value: bake(contacts) } },
    declare: /* glsl */`
      uniform sampler2D uFace; // see bake()
      ${GRID}
      // Worked out once, in the color step: where there is grid, how blurred it is, distance to the panel and the back.
      float open, soft, rim, edge; vec3 lit;
      float gap(float d, float w) { float blur = 0.008 + fwidth(d) * 0.6; return smoothstep(w + blur, w - blur, abs(d)); }
      float box(vec2 p, vec2 size, float r) { vec2 q = abs(p) - size + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
      ${areas}`,
    height: shell.height,
    color: /* glsl */`
      rim = panel(p); edge = back(p);
      vec2 face = p.z > 0.0 ? texture2D(uFace, vec2(p.x + 8.0, p.y + 6.4) / vec2(16.0, 12.8125)).rg : vec2(1.0);
      open = face.x * smoothstep(0.05, 0.14, rim); // the shell stays smooth right around the controls
      soft = blurOf(p);
      vec3 base = diffuseColor.rgb;
      ${shell.color}
      base *= face.y * (1.0 - 0.8 * max(gap(rim, 0.014), gap(edge, 0.024) * step(0.05, rim)));
      lit = lightOf(ivec2(floor(p.xy / CELL))).rgb * 1.2 * tile(p, soft) * open;
      base *= 1.0 - 0.8 * min(max(lit.r, max(lit.g, lit.b)), 1.0); // color only shows when the paint gets darker
      diffuseColor.rgb = base;`,
    finish: shell.finish,
    glow: /* glsl */`
      totalEmissiveRadiance += lit;${halo(spot)}`,
  });
}

/** How the parts of the DualSense are colored in the greyscale look. `tint` is the light or dark of the picture. */
const GREY = {
  shell: 'base = mix(base, vec3(0.215, 0.22, 0.23) * tint * mix(1.0, mix(0.42, 1.06, tile(p, soft)), open), white);',
  pad: 'base = mix(base, vec3(0.085, 0.087, 0.093) * tint, white);',
  plain: 'base = vec3(0.03, 0.031, 0.034) * (0.4 + tint);',
  key: 'base = mix(vec3(0.85), vec3(0.022, 0.023, 0.026), smoothstep(0.25, 0.7, tint));', // white symbols on black
};
/** The DualSense's plastic. Its color, roughness and small dents come from pictures. `kind` is what the part is. */
export function modelMaterial({ spot, grid }, maps, kind, contacts) {
  const face = kind === 'shell' || kind === 'pad', tiled = grid && kind === 'shell';
  baked.dualsense ??= bake(contacts);
  return detail(paint({ color: '#ffffff', roughness: 1, map: maps.color, normalMap: maps.normal, normalScale: new THREE.Vector2(0.4, 0.4), roughnessMap: maps.finish }), {
    // Beats lift the shell toward the player, as one piece, so that no gaps open.
    swell: face && 'transformed.z += min(softLight(position.xy).a, 1.0) * 0.05 * smoothstep(-0.5, 0.5, position.z);',
    uniforms: { uFace: { value: baked.dualsense } },
    declare: `uniform sampler2D uFace; float open, soft, tint; vec3 lit;\n${GRID}`,
    height: tiled ? 'tile(p, 0.07) * 0.018 * open * (1.0 - smoothstep(0.18, 0.4, soft))' : '0.0',
    color: /* glsl */`
      vec3 base = texture2D(map, vMapUv).rgb; tint = base.g; float white = smoothstep(0.05, 0.16, tint);
      soft = blurOf(p); open = white * (p.z > 0.0 ? texture2D(uFace, vec2(p.x + 8.0, p.y + 6.4) / vec2(16.0, 12.8125)).r : 1.0);
      base = base * vec3(0.79, 0.81, 0.85) + vec3(0.010, 0.011, 0.0135); // the black parts are a very dark blue-grey
      ${grid ? GREY[kind] ?? '' : ''}
      ${!face ? 'lit = vec3(0.0);' : tiled ? 'lit = lightOf(ivec2(floor(p.xy / CELL))).rgb * 1.2 * tile(p, soft);' : `lit = softLight(p.xy).rgb${grid ? ' * 0.5' : ''};`}
      base *= 1.0 - 0.8 * min(max(lit.r, max(lit.g, lit.b)), 1.0);
      diffuseColor.rgb = base * diffuse;`,
    finish: tiled ? 'roughnessFactor = max(roughnessFactor, 0.5);' : '',
    // A lit button turns its color, and its symbol white.
    glow: kind === 'key' ? 'vec3 e = totalEmissiveRadiance; totalEmissiveRadiance = mix(vec3(max(e.r, max(e.g, e.b)) * 1.8), e, smoothstep(0.25, 0.7, tint));' : `totalEmissiveRadiance += lit;${face ? `
      totalEmissiveRadiance += uAccent * smoothstep(0.15, 0.7, texture2D(roughnessMap, vRoughnessMapUv).r) * uOn * 1.5; // the light strip${halo(spot)}` : ''}`,
  });
}
const baked = {}; // the spots around the controls, one picture for each model

/** The Xbox Series X|S controller's plastic. All of its texture is drawn here. `kind` is what the part is. */
export function plasticMaterial({ grid, spot, paint: colors }, kind, contacts) {
  const front = kind === 'front', slot = kind.startsWith('ring-') && kind.slice(5), tiled = grid && front, m = { value: new THREE.Vector3() };
  const [color, roughness] = colors[slot ? 'ring' : front ? 'shell' : kind === 'grips' || kind === 'rear' ? 'back' : kind];
  if (front) baked.series ??= bake(contacts);
  const material = detail(paint({ color, roughness }), {
    // Beats lift the whole face toward the player, as one piece.
    swell: front && 'transformed.z += min(softLight(position.xy).a, 1.0) * 0.05 * smoothstep(-0.9, 0.0, position.z);',
    uniforms: { uSpot: m, ...front && { uFace: { value: baked.series } } },
    declare: /* glsl */`
      uniform sampler2D uFace; uniform vec3 uSpot; float open, soft; vec3 lit;
      ${GRID}
      float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
      float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
      // Detail that would be finer than a pixel fades out.
      float fine(vec3 p, float size) { return 1.0 - smoothstep(0.25, 0.6, length(fwidth(p)) / size); }
      // The fine grain of the front, and the raised dots where your hands go.
      float grain(vec3 p) { return noise(flatten(p) * 26.0) * fine(p, 0.04); }
      float dots(vec3 p, float size) { vec2 g = flatten(p) / size; g.x += 0.5 * mod(floor(g.y), 2.0); return smoothstep(0.42, 0.2, length(fract(g) - 0.5)) * fine(p, size); }
      float box(vec2 p, vec2 size, float r) { vec2 q = abs(p) - size + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
      float door(vec3 p) { return smoothstep(0.035, 0.012, abs(box(p.xy - vec2(0.0, 0.45), vec2(2.35, 2.1), 0.35))) * step(p.z, -1.7); }
      // The dots of the triggers and bumpers cover the part that fingers touch.
      float touch(vec3 p) { return ${kind === 'trigger' ? 'smoothstep(0.62, 0.56, abs(abs(p.x) - 4.35)) * smoothstep(-2.2, -2.3, p.z)' : 'smoothstep(2.75, 2.85, abs(p.x)) * smoothstep(5.0, 4.9, abs(p.x))'}; }
      // The diamond grip around the edge of a stick.
      float rim(vec3 p) { float r = length(p.xy - uSpot.xy); return smoothstep(0.68, 0.73, r) * smoothstep(-0.42, -0.34, p.z - uSpot.z); }
      float knurl(vec3 p) { vec2 q = p.xy - uSpot.xy; float a = atan(q.y, q.x) * 34.0, h = (length(q) * 1.2 - p.z) * 34.0; return pow(abs(sin(a + h) * sin(a - h)), 0.6); }`,
    height: tiled ? 'tile(p, 0.07) * 0.018 * open * (1.0 - smoothstep(0.18, 0.4, soft))'
      : front ? 'grain(p) * 0.0035' : kind === 'grips' ? 'dots(p, 0.075) * 0.012' : kind === 'rear' ? '-0.03 * door(p) + grain(p) * 0.003'
      : kind === 'stick' ? '0.016 * knurl(p) * rim(p)' : kind === 'trigger' || kind === 'bumper' ? 'dots(p, 0.085) * 0.012 * touch(p)' : '0.0',
    color: `${front ? `
      vec2 face = p.z > -1.0 ? texture2D(uFace, vec2(p.x + 8.0, p.y + 6.4) / vec2(16.0, 12.8125)).rg : vec2(1.0);
      soft = blurOf(p); open = face.r; diffuseColor.rgb *= face.g;
      ${tiled ? 'diffuseColor.rgb *= mix(1.0, mix(0.42, 1.06, tile(p, soft)), open); lit = lightOf(ivec2(floor(p.xy / CELL))).rgb * 1.2 * tile(p, soft) * open;' : 'lit = softLight(p.xy).rgb * 0.55;'}
      diffuseColor.rgb *= 1.0 - 0.8 * min(max(lit.r, max(lit.g, lit.b)), 1.0);` : ''}
      ${kind === 'rear' ? 'diffuseColor.rgb *= 1.0 - 0.8 * door(p);' : kind === 'stick' ? 'diffuseColor.rgb *= mix(1.0, 0.66 + 0.45 * knurl(p), rim(p)) * mix(0.4, 1.0, smoothstep(-0.7, -0.3, p.z - uSpot.z));' : ''}`,
    glow: slot ? `totalEmissiveRadiance += uAccent * uRing.${slot} * 0.9;` : front ? `totalEmissiveRadiance += lit;${halo(spot)}` : '',
  });
  material.userData.spot = m;
  return material;
}

/** The clear plastic over the buttons: you see it in its edges and reflections. */
export function clearMaterial() {
  const m = paint({ color: '#e9eef5', roughness: 0.1, transparent: true, depthWrite: false });
  m.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      float side = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 1.6);
      diffuseColor.a = clamp(0.1 + 0.5 * side + dot(reflectedLight.directSpecular + reflectedLight.indirectSpecular, vec3(0.5)), 0.0, 1.0);
      outgoingLight *= mix(1.0, 0.62, smoothstep(0.35, 0.9, side));
      #include <opaque_fragment>`);
  };
  return m;
}

/** The ring under a stick. It glows as the stick moves. */
export const ringMaterial = ({ paint: { ring } }, slot) => detail(paint({ color: ring, roughness: 0.3 }), {
  glow: `totalEmissiveRadiance += uAccent * uRing.${slot} * 0.9;`,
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
