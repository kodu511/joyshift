// Paint and finish. Details too fine for triangles are drawn per pixel:
// the grid of tiny tiles, panel gaps, contact shadows, and light moving through the grid.
import * as THREE from 'three';
import { SPOT, WELL, DISH } from './body.js';

const WAVES = 8;
/** Shared by every material that lights up. */
export const light = {
  ring: { value: new THREE.Vector2() }, // glow around the left and right stick
  meter: { value: new THREE.Vector2() }, // how far each grip fills with light, one for each motor
  waves: { value: Array.from({ length: WAVES }, () => new THREE.Vector4(0, 0, 9, 0)) }, // x, y, age, strength
  tints: { value: Array.from({ length: WAVES }, () => new THREE.Color('#fff')) },
};
let next = 0;
/** Sends a ring of light through the grid from a spot on the controller. */
export function wave([x, y], strength, tint = '#ffffff') {
  const i = next++ % WAVES;
  light.waves.value[i].set(x, y, 0, strength); light.tints.value[i].set(tint);
}
/** Moves the waves on. Returns whether any can still be seen. */
export function stepWaves(dt) {
  let seen = false;
  for (const w of light.waves.value) { w.z += dt; if (w.w && w.z < 1.3) seen = true; else w.w = 0; }
  return seen;
}

const SHARED = /* glsl */`
  uniform vec2 uRing, uMeter; uniform vec4 uWaves[${WAVES}]; uniform vec3 uTints[${WAVES}];
  vec3 waves(vec2 at) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < ${WAVES}; i++) {
      vec4 w = uWaves[i];
      if (w.w <= 0.0) continue;
      float far = length(at - w.xy) - w.z * 15.0; // behind the front the light trails off
      float ring = far > 0.0 ? exp(-far * far * 9.0) : exp(far * 1.5);
      sum += uTints[i] * ring * w.w * exp(-w.z * 3.2) * (1.0 - smoothstep(1.0, 1.3, w.z));
    }
    return sum;
  }`;

/** Adds per-pixel code to a physical material. \`p\` is the point on the part, in its own space. */
function detail(material, { declare = '', color = '', finish = '', height = '0.0', glow = '', swell = false }) {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uRing: light.ring, uMeter: light.meter, uWaves: light.waves, uTints: light.tints });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\nvarying vec3 vSpot, vSide;\n${swell ? SHARED : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvSpot = position; vSide = normal;${swell ? 'transformed += normal * min(dot(waves(position.xy), vec3(0.33)), 1.0) * 0.11;' : ''}`);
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
const physical = options => new THREE.MeshPhysicalMaterial({ metalness: 0, ...options });

/** The shell. \`contacts\` are the controls on it: x, y, radius, and how dark the shadow around them is. */
export function shellMaterial(contacts) {
  const each = code => contacts.map(([x, y, r, a = 0.5]) => code(`(length(p.xy - ${v2([x, y])}) - ${r.toFixed(2)})`, a.toFixed(2))).join('\n');
  return detail(physical({ color: '#8b8d91', roughness: 0.5, clearcoat: 0.15, clearcoatRoughness: 0.45 }), {
    swell: true,
    declare: /* glsl */`
      const float CELL = 0.135;
      float open; // 1 where there is grid; worked out once for each pixel, in the color step
      // Below zero on the glossy panel at the top.
      float panel(vec3 p) {
        vec2 q = vec2(abs(p.x) - 1.95 - (p.y - 3.0) * 0.6, abs(p.y - 3.5) - 1.52);
        float d = length(max(q + 0.45, 0.0)) + min(max(q.x, q.y) + 0.45, 0.0) - 0.45;
        return max(d, -0.6 - p.z);
      }
      // Below zero on the darker back and grips.
      float back(vec3 p) {
        float low = max(0.0, -p.y), bend = -0.03 * low * low;
        return p.z - bend - 0.25 + 1.5 * smoothstep(-0.5, 3.0, p.y) + 0.75 * smoothstep(-3.0, -5.4, p.y);
      }
      float gap(float d, float w) { float soft = 0.008 + fwidth(d) * 0.6; return smoothstep(w + soft, w - soft, abs(d)); }
      float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      // The shell stays smooth right around the controls.
      float plain(vec3 p) {
        float near = p.z > 0.0 ? 1.0 : 0.0, clear = 1.0;
        ${each(d => `clear *= smoothstep(0.10, 0.22, ${d});`)}
        return mix(1.0, clear, near) * smoothstep(0.05, 0.14, panel(p));
      }
      // The grid lies flat on whichever side the surface faces most.
      vec2 flatten(vec3 p) { vec3 n = abs(vSide); return n.z * 1.7 >= max(n.x, n.y) ? p.xy : n.x > n.y ? p.zy : p.xz; }
      float tile(vec3 p, float soft) {
        vec2 g = abs(fract(flatten(p) / CELL) - 0.5), q = max(g - 0.27, 0.0);
        return 1.0 - smoothstep(0.13 - soft, 0.13 + soft, length(q));
      }`,
    height: `tile(p, 0.07) * 0.018 * open * (1.0 - smoothstep(0.25, 0.6, length(fwidth(vSpot)) / CELL)) - 0.02 * gap(panel(p), 0.02)`,
    color: /* glsl */`
      open = plain(p);
      float gloss = smoothstep(0.0, -0.02, panel(p)), dark = smoothstep(0.01, -0.01, back(p));
      float soft = clamp(length(fwidth(p)) / CELL * 0.7, 0.05, 0.4);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.055, 0.056, 0.06), dark);
      diffuseColor.rgb *= mix(1.0, mix(0.42, 1.06, tile(p, soft)), open);
      float dish = smoothstep(${(DISH + 0.02).toFixed(2)}, ${(DISH - 0.02).toFixed(2)}, length(p.xy - ${v2(SPOT.dpad)})) * step(0.0, p.z);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045), dish);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), gloss);
      float shade = 1.0;
      if (p.z > 0.2) { ${each((d, a) => `shade *= 1.0 - ${a} * exp(-max(${d}, 0.0) * 7.0);`)} }
      shade *= 1.0 - 0.8 * max(gap(panel(p), 0.014), gap(back(p), 0.024) * step(0.05, panel(p)));
      diffuseColor.rgb *= shade;`,
    finish: /* glsl */`
      float gloss = smoothstep(0.0, -0.02, panel(p));
      roughnessFactor = mix(roughnessFactor, 0.7, smoothstep(0.01, -0.01, back(p)));
      roughnessFactor = mix(roughnessFactor, 0.2, gloss);`,
    glow: /* glsl */`
      // Whole tiles light up, so the waves move through the grid step by step.
      float soft = clamp(length(fwidth(p)) / CELL * 0.7, 0.05, 0.4);
      vec2 home = p.xy, id = floor(flatten(p) / CELL);
      if (abs(vSide.z) * 1.7 >= max(abs(vSide.x), abs(vSide.y))) home = (id + 0.5) * CELL;
      float lit = tile(p, soft) * open, noise = grain(id);
      vec3 color = waves(home) * 1.3;
      // Each grip fills from its tip: the heavy motor on the left, the light one on the right.
      float level = p.x < 0.0 ? uMeter.x : uMeter.y, top = mix(-6.4, 0.9, level);
      float fill = smoothstep(top + 0.5, top - 1.4, home.y + noise * 1.1) * smoothstep(2.2, 4.4, abs(home.x)) * smoothstep(0.0, 0.12, level);
      color += vec3(fill * (0.35 + 0.65 * noise) * 0.9);
      totalEmissiveRadiance += color * lit;
      vec2 l = p.xy - ${v2(SPOT.leftStick)}, r = p.xy - ${v2(SPOT.rightStick)};
      totalEmissiveRadiance += vec3(uRing.x * exp(-max(length(l) - ${WELL.toFixed(2)}, 0.0) * 4.0) + uRing.y * exp(-max(length(r) - ${WELL.toFixed(2)}, 0.0) * 4.0)) * 0.22 * step(0.2, p.z);`,
  });
}

/** The ring under a stick. It glows as the stick moves. */
export const ringMaterial = slot => detail(physical({ color: '#1b1c1e', roughness: 0.28, clearcoat: 0.6, clearcoatRoughness: 0.2 }), {
  glow: `totalEmissiveRadiance += vec3(uRing.${slot}) * 0.9;`,
});

/** Rubber stick caps, with a fine diamond grip around the rim. */
export const stickMaterial = () => detail(physical({ color: '#2b2c2f', roughness: 0.62 }), {
  declare: /* glsl */`float rim(vec3 p) { float r = length(p.xy); return smoothstep(0.66, 0.72, r) * smoothstep(0.34, 0.42, p.z); }
    float knurl(vec3 p) { float a = atan(p.y, p.x) * 26.0, h = (length(p.xy) - p.z) * 17.0; return pow(abs(sin(a + h) * sin(a - h)), 0.6); }`,
  height: '0.022 * knurl(p) * rim(p)',
  color: `diffuseColor.rgb *= mix(1.0, 0.62 + 0.5 * knurl(p), rim(p)); diffuseColor.rgb *= mix(0.35, 1.0, smoothstep(-0.05, 0.4, p.z));`,
});

export const satin = (color = '#26272a', roughness = 0.34) => physical({ color, roughness, clearcoat: 0.5, clearcoatRoughness: 0.25 });
export const black = () => physical({ color: '#121315', roughness: 0.22, clearcoat: 0.7, clearcoatRoughness: 0.15 });
export const silver = () => physical({ color: '#d4d7dc', roughness: 0.24, metalness: 1 });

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
