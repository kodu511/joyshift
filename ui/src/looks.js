// The controllers to choose from. Everything that differs between them is here:
// the outline, where the controls are, and the paint. Sizes are in centimeters.

/*
 * The two shapes. sculpt.mjs turns each into triangles.
 *
 * half      Right half of the outline, from the middle of the top edge to the middle of the arch.
 * bend      How far the grips bend away from the player.
 * shoulder  Height of the notch that the bumpers sit in.
 * trigger   Top edge of the triggers (height, slope, curve) and how round they are.
 * areas     Shader code for the distance to the panel and to the back, both below zero inside.
 */
export const FORMS = {
  xbox: {
  half: [
    [0, 3.8], [1.5, 3.79], [3.0, 3.7], [4.3, 3.38], [5.45, 2.72], [6.35, 1.65], [6.95, 0.2], [7.35, -1.5], [7.6, -3.2],
    [7.5, -4.6], [6.95, -5.55], [6.1, -5.75], [5.3, -5.2], [4.65, -4.2], [3.9, -3.3], [2.9, -2.85], [1.5, -2.72], [0, -2.7],
  ],
  bend: 0.03, shoulder: 3.35, trigger: [3.42, 0.3, 0.12, 0.68],
  spot: {
    leftStick: [-4.4, 1.3], rightStick: [2.3, -0.85], dpad: [-2.3, -0.85], face: [4.4, 1.3],
    view: [-1.15, 1.22], menu: [1.15, 1.22], home: [0, 2.78],
  },
  labels: { bumper: [5.9, 2.35, 0], trigger: [4.7, 3.5, -2.4] },
  cross: -0.02, dish: 1.34, tips: [-5.9, -4.2],
    areas: /* glsl */`
      float panel(vec3 p) { return max(box(vec2(max(abs(p.x) - (p.y - 3.0) * 0.6, 0.0), p.y - 3.5), vec2(1.95, 1.52), 0.45), -0.6 - p.z); }
      float back(vec3 p) {
        float low = max(0.0, -p.y);
        return p.z + 0.03 * low * low - 0.25 + 1.5 * smoothstep(-0.5, 3.0, p.y) + 0.75 * smoothstep(-3.0, -5.4, p.y);
      }`,
  },
  ps5: {
  half: [
    [0, 3.62], [1.6, 3.64], [3.0, 3.62], [4.3, 3.52], [5.4, 3.12], [6.25, 2.3], [6.85, 1.0], [7.3, -0.7], [7.7, -2.6],
    [7.95, -4.5], [7.7, -5.8], [6.95, -6.25], [6.15, -5.75], [5.5, -4.6], [4.75, -3.55], [3.7, -3.02], [2.2, -2.95], [1.0, -2.95], [0, -2.95],
  ],
  bend: 0.028, shoulder: 3.45, trigger: [3.5, 0.24, 0.12, 0.6],
  spot: {
    leftStick: [-2.35, -1.05], rightStick: [2.35, -1.05], dpad: [-4.85, 1.15], face: [4.85, 1.15],
    view: [-3.28, 2.55], menu: [3.28, 2.55], home: [0, -0.62], mute: [0, -1.42],
  },
  labels: { bumper: [5.9, 2.65, 0], trigger: [4.7, 3.55, -2.4] },
  split: true, shapes: true, tips: [-6.3, -4.6],
    areas: /* glsl */`
      // The touchpad, a little narrower at the bottom.
      float panel(vec3 p) { return max(box(vec2(max(abs(p.x) - (p.y - 2.1) * 0.13, 0.0), p.y - 2.2), vec2(2.5, 1.32), 0.34), -p.z); }
      // The black middle: around both sticks, and down over the edge.
      float back(vec3 p) {
        float x = abs(p.x), sticks = length(vec2(x - 2.35, p.y + 1.05)) - 1.66, middle = max(x - 2.35, p.y - 0.62);
        float skirt = max(x - 3.55 - 0.35 * (p.y + 1.6), p.y + 1.6), d = min(sticks, middle), h = max(1.1 - abs(d - skirt), 0.0) / 1.1;
        d = min(d, skirt) - h * h * 0.275; // a smooth join
        float wing = max(abs(panel(p) - 0.07) - 0.07, 1.0 - p.y);
        return max(min(d, wing), -0.9 - p.z);
      }`,
    // Light strips down both sides of the touchpad, in the wave color.
    glow: 'totalEmissiveRadiance += uAccent * smoothstep(0.05, 0.02, abs(rim - 0.075)) * smoothstep(1.02, 1.2, p.y) * smoothstep(3.3, 3.0, p.y) * step(2.0, abs(p.x)) * uOn * 1.5;',
  },
};

/** Tiny tiles cut into the shell. `where` is code for how deep they are, from 0 to 1. */
const tiles = where => ({
  height: `tile(p, 0.07) * 0.018 * open * ${where} * (1.0 - smoothstep(0.18, 0.4, soft)) - 0.02 * smoothstep(0.035, 0.005, abs(panel(p)))`,
  color: `base *= mix(1.0, mix(0.42, 1.06, tile(p, soft)), open * ${where});`,
});

/** The Xbox One shape: grid all over, a dark back and a glossy black top panel. */
const xbox = (id, name, color, back) => ({
  ...FORMS.xbox, id, name, form: 'xbox', grid: true,
  paint: {
    shell: [color, 0.5], button: ['#26272a', 0.3], buttonMark: '#f4f4f4', small: ['#2a2b2e', 0.4], smallMark: '#c9cacc',
    home: ['#c9cbcf', 0.36], homeMark: '#3a3b3e', stick: '#2b2c2f', cross: ['#4a4b50', 0.32], bumper: ['#121315', 0.17], trigger: ['#121315', 0.17], ring: '#1b1c1e',
  },
  shell: {
    height: tiles('1.0').height,
    color: /* glsl */`
      base = mix(base, vec3(${back}), smoothstep(0.01, -0.01, edge));
      ${tiles('1.0').color}
      base = mix(base, vec3(0.045), smoothstep(1.36, 1.32, length(p.xy - vec2(-2.3, -0.85))) * step(0.0, p.z));
      base = mix(base, vec3(0.012), smoothstep(0.0, -0.02, rim));`,
    finish: 'roughnessFactor = mix(mix(roughnessFactor, 0.7, smoothstep(0.01, -0.01, edge)), 0.18, smoothstep(0.0, -0.02, rim));',
  },
});

/** The PS5 shape, with a black middle. `pad` is the color of the touchpad, and `cut` the shell's surface. */
const ps5 = (id, name, paint, pad, cut) => ({
  ...FORMS.ps5, id, name, form: 'ps5', paint,
  shell: {
    height: cut.height,
    color: /* glsl */`
      ${cut.color}
      base = mix(base, vec3(0.012, 0.0125, 0.014), smoothstep(0.012, -0.012, edge));
      base = mix(base, vec3(${pad}), smoothstep(0.0, -0.02, rim));`,
    finish: 'roughnessFactor = mix(mix(roughnessFactor, 0.34, smoothstep(0.01, -0.01, edge)), 0.6, smoothstep(0.0, -0.02, rim));',
  },
});

/** Parts without a color light up in the wave color. Each paint is a color and how rough it is. */
export const LOOKS = [
  xbox('light', 'Light grid', '#8b8d91', '0.055, 0.056, 0.06'),
  xbox('dark', 'Dark grid', '#626468', '0.035, 0.036, 0.039'),
  ps5('ps5', 'PS5 white', {
    shell: ['#eeeff1', 0.5], button: ['#dfe1e4', 0.26], buttonMark: '#74777d', small: ['#d3d5d8', 0.4], smallMark: '#6a6d72',
    home: ['#2c2d31', 0.36], homeMark: '#a9acb2', stick: '#26272a', cross: ['#dfe1e4', 0.3], bumper: ['#d5d7da', 0.36], trigger: ['#1b1c1f', 0.3], ring: '#101113',
  }, '0.80, 0.805, 0.82', { height: '-0.02 * smoothstep(0.035, 0.005, abs(panel(p)))', color: '' }),
  { ...ps5('ps5-grid', 'PS5 grid', {
    shell: ['#7d7f83', 0.5], button: ['#2b2c30', 0.28], buttonMark: '#e6e7ea', small: ['#2a2b2e', 0.4], smallMark: '#c9cacc',
    home: ['#2c2d31', 0.36], homeMark: '#a9acb2', stick: '#26272a', cross: ['#2f3034', 0.3], bumper: ['#3a3b3f', 0.3], trigger: ['#121315', 0.2], ring: '#101113',
  }, '0.10, 0.102, 0.108', tiles('smoothstep(0.0, 0.05, edge)')), grid: true },
];

export const WELL = 1.27; // radius of the hollow under a stick
