// Paint and finish. Details too fine for triangles are drawn per pixel:
// panel gaps, the silver panel, grip texture, contact shadows and ring light.
import * as THREE from 'three';
import { SPOT, WELL } from './body.js';

/** Shared by every material that shows the ring lights. */
export const light = { time: { value: 0 }, ring: { value: 1 }, push: { value: new THREE.Vector4() } };

const HUES = /* glsl */`
  uniform float uTime, uRing; uniform vec4 uPush;
  vec3 ringColor(float angle) {
    vec3 c = 0.5 + 0.5 * cos(angle + uTime * 0.35 + vec3(0.0, -2.1, 2.1));
    return pow(c, vec3(1.9)) * vec3(1.0, 0.86, 1.05);
  }`;

/** Adds per-pixel code to a physical material. \`p\` is the point on the part, in its own space. */
function detail(material, { declare = '', color = '', finish = '', height = '0.0', glow = '' }) {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { uTime: light.time, uRing: light.ring, uPush: light.push });
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSpot;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSpot = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSpot;\n${HUES}\n${declare}\nfloat relief(vec3 p) { return ${height}; }`)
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
  material.customProgramCacheKey = () => declare + color + finish + height + glow;
  return material;
}

const v2 = ([x, y]) => `vec2(${x.toFixed(3)}, ${y.toFixed(3)})`;
const physical = options => new THREE.MeshPhysicalMaterial({ metalness: 0, ...options });

export function shellMaterial(contacts) {
  const occlusion = contacts.map(([x, y, r, a = 0.55]) => `shade *= 1.0 - ${a.toFixed(2)} * exp(-max(length(p.xy - ${v2([x, y])}) - ${r.toFixed(2)}, 0.0) * 7.0);`).join('\n');
  return detail(physical({ color: '#f1f1ef', roughness: 0.46, clearcoat: 0.12, clearcoatRoughness: 0.5 }), {
    declare: /* glsl */`
      // How much ring light reaches the shell.
      float halo(vec3 p, vec2 at) { return exp(-max(length(p.xy - at) - ${WELL.toFixed(2)}, 0.0) * 3.2); }
      // Below zero on the silver panel.
      float panel(vec3 p) {
        vec2 q = vec2(abs(p.x) - 1.85 - (p.y - 3.0) * 0.55, abs(p.y - 3.65) - 1.3);
        float d = length(max(q + 0.3, 0.0)) + min(max(q.x, q.y) + 0.3, 0.0) - 0.3;
        return max(d, -0.35 - p.z);
      }
      // Below zero on the gray back and grips.
      float back(vec3 p) {
        float low = max(0.0, -p.y), bend = -0.022 * low * low;
        return p.z - bend - 0.3 + 1.5 * smoothstep(-0.5, 3.0, p.y) + 0.9 * smoothstep(-3.2, -6.4, p.y);
      }
      float weave(vec3 p) {
        float side = p.z * 1.0 + p.x * 0.35, k = 32.0;
        float fine = 1.0 - smoothstep(0.35, 1.1, length(fwidth(p)) * k * 0.5);
        return pow(abs(sin(k * 0.5 * (p.y + side)) * sin(k * 0.5 * (p.y - side))), 0.7) * fine;
      }
      float gap(float d, float w) { float soft = 0.008 + fwidth(d) * 0.6; return smoothstep(w + soft, w - soft, abs(d)); }
`,
    height: `-0.02 * gap(panel(p), 0.02) + 0.02 * weave(p) * smoothstep(-0.06, -0.12, back(p)) * smoothstep(2.6, 1.6, p.y)`,
    color: /* glsl */`
      float metal = smoothstep(0.0, -0.02, panel(p)), gray = smoothstep(0.01, -0.01, back(p));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.47, 0.475, 0.49) * (0.6 + 0.55 * weave(p)), gray);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.80, 0.84), metal);
      float shade = 1.0;
      if (p.z > 0.2) { ${occlusion} }
      shade *= 1.0 - 0.8 * max(gap(panel(p), 0.014), gap(back(p), 0.024) * step(0.05, panel(p)));
      diffuseColor.rgb *= shade * (1.0 - 0.55 * uRing * step(0.2, p.z) * (halo(p, ${v2(SPOT.leftStick)}) + halo(p, ${v2(SPOT.rightStick)})));`,
    finish: /* glsl */`
      float metal = smoothstep(0.0, -0.02, panel(p));
      metalnessFactor = mix(metalnessFactor, 0.95, metal);
      roughnessFactor = mix(roughnessFactor, 0.36, metal);
      roughnessFactor = mix(roughnessFactor, 0.78, smoothstep(0.01, -0.01, back(p)));`,
    glow: /* glsl */`
      // Light from the rings falls on the shell around them.
      vec2 l = p.xy - ${v2(SPOT.leftStick)}, r = p.xy - ${v2(SPOT.rightStick)};
      float face = step(0.2, p.z);
      vec3 spill = ringColor(atan(l.y, l.x)) * halo(p, ${v2(SPOT.leftStick)}) * (1.0 + uPush.z)
        + ringColor(atan(r.y, r.x) + 2.0) * halo(p, ${v2(SPOT.rightStick)}) * (1.0 + uPush.w);
      totalEmissiveRadiance += spill * face * 0.62 * uRing;`,
  });
}

/** The light ring under a stick. */
export function ringMaterial(offset, slot) {
  return detail(physical({ color: '#4a4a4c', roughness: 0.35 }), {
    glow: `float a = atan(p.y, p.x); totalEmissiveRadiance += (ringColor(a + ${offset.toFixed(1)}) * 1.7 + 0.04) * uRing * (1.0 + uPush.${slot});`,
  });
}

/** Rubber stick caps, with a fine diamond grip around the rim. */
export const stickMaterial = () => detail(physical({ color: '#a3a5a9', roughness: 0.6 }), {
  declare: /* glsl */`float rim(vec3 p) { float r = length(p.xy); return smoothstep(0.66, 0.72, r) * smoothstep(0.34, 0.42, p.z); }
    float knurl(vec3 p) { float a = atan(p.y, p.x) * 26.0, h = (length(p.xy) - p.z) * 17.0; return pow(abs(sin(a + h) * sin(a - h)), 0.6); }`,
  height: '0.022 * knurl(p) * rim(p)',
  color: `diffuseColor.rgb *= mix(1.0, 0.62 + 0.5 * knurl(p), rim(p)); diffuseColor.rgb *= mix(0.35, 1.0, smoothstep(-0.05, 0.4, p.z));`,
});

export const gray = (color = '#a0a2a6', roughness = 0.42) => physical({ color, roughness, clearcoat: 0.25, clearcoatRoughness: 0.35 });
export const black = () => physical({ color: '#17181a', roughness: 0.3, clearcoat: 0.5, clearcoatRoughness: 0.25 });
export const silver = () => physical({ color: '#d4d7dc', roughness: 0.24, metalness: 1 });
export const orange = () => physical({ color: '#ee7a22', roughness: 0.38, clearcoat: 0.6, clearcoatRoughness: 0.25 });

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
