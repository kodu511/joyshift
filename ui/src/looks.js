// The controllers to choose from. Everything that differs between them is here:
// the outline, where the controls are, and the paint. Sizes are in centimeters.

/*
 * The shapes. sculpt.mjs turns each into triangles.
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
};

/** The Xbox One shape: grid all over, a dark back and a glossy black top panel. */
const xbox = (id, name, color, back) => ({
  ...FORMS.xbox, id, name, form: 'xbox', grid: true,
  paint: {
    shell: [color, 0.5], button: ['#26272a', 0.3], buttonMark: '#f4f4f4', small: ['#2a2b2e', 0.4], smallMark: '#c9cacc',
    home: ['#c9cbcf', 0.36], homeMark: '#3a3b3e', stick: '#2b2c2f', cross: ['#4a4b50', 0.32], bumper: ['#121315', 0.17], trigger: ['#121315', 0.17], ring: '#1b1c1e',
  },
  shell: {
    // Tiny tiles cut into the shell.
    height: 'tile(p, 0.07) * 0.018 * open * (1.0 - smoothstep(0.18, 0.4, soft)) - 0.02 * smoothstep(0.035, 0.005, abs(panel(p)))',
    color: /* glsl */`
      base = mix(base, vec3(${back}), smoothstep(0.01, -0.01, edge));
      base *= mix(1.0, mix(0.42, 1.06, tile(p, soft)), open);
      base = mix(base, vec3(0.045), smoothstep(1.36, 1.32, length(p.xy - vec2(-2.3, -0.85))) * step(0.0, p.z));
      base = mix(base, vec3(0.012), smoothstep(0.0, -0.02, rim));`,
    finish: 'roughnessFactor = mix(mix(roughnessFactor, 0.7, smoothstep(0.01, -0.01, edge)), 0.18, smoothstep(0.0, -0.02, rim));',
  },
});

/** The real thing, from a finished model. It sits in models/dualsense/, and dualsense.js puts it together. */
const dualsense = (id, name, color, grid) => ({
  id, name, grid, form: 'dualsense', credit: 'Model by Chizuko V, CC BY 4.0',
  half: [
    [0, 3.5], [1.4, 3.45], [2.6, 3.37], [3.63, 3.65], [4.55, 3.55], [5.6, 3.23], [6, 2.66], [6.44, 1.92], [6.99, 0.28], [7.35, -1.53],
    [7.44, -3.61], [7.32, -4.73], [6.9, -5.76], [5.78, -6.15], [5.03, -5.7], [4.28, -4.13], [3.63, -3.1], [2.8, -2.72], [1.4, -2.7], [0, -2.7],
  ],
  spot: { leftStick: [-2.28, -1.15], rightStick: [2.28, -1.15], dpad: [-4.63, 0.83] },
  tips: [-6.2, -4.7],
  paint: { shell: [color] }, // for the icon
});

/** The Xbox Series X|S controller, from a finished model in models/xbox/. series.js puts it together. */
const series = (id, name, grid, paint) => ({
  id, name, grid, form: 'series', credit: 'Model based on Rusfort, CC BY 4.0',
  half: FORMS.xbox.half,
  spot: { leftStick: [-4.05, 1.23], rightStick: [2.03, -1.3], dpad: [-2.07, -1.48] },
  tips: [-6.1, -4.5],
  paint: { small: ['#141517', 0.42], smallMark: '#b9babd', stick: ['#252526', 0.58], ring: ['#101113', 0.22], button: ['#0b0b0d', 0.3], inside: ['#0a0a0b', 0.35], ...paint },
});

/** Parts without a color light up in the wave color. Each paint is a color and how rough it is. */
export const LOOKS = [
  xbox('light', 'Light grid', '#8b8d91', '0.055, 0.056, 0.06'),
  xbox('dark', 'Dark grid', '#626468', '0.035, 0.036, 0.039'),
  dualsense('dualsense', 'DualSense', '#eeeff1', false),
  dualsense('dualsense-grid', 'DualSense grid', '#7d7f83', true),
  series('series', 'Xbox', false, {
    shell: ['#424244', 0.52], back: ['#313133', 0.6], bridge: ['#29292a', 0.42], bumper: ['#2b2b2c', 0.42], trigger: ['#2b2b2c', 0.46], dpad: ['#2f2f30', 0.34],
    letters: { a: '#6cc24a', b: '#e2493f', x: '#3f9be0', y: '#f2c51d' }, home: '#f3f4f5', homeMark: '#232427',
  }),
  series('series-grid', 'Xbox grid', true, {
    shell: ['#6d6f73', 0.5], back: ['#37383b', 0.6], bridge: ['#1c1d1f', 0.35], bumper: ['#1c1d1f', 0.35], trigger: ['#1c1d1f', 0.42], dpad: ['#4c4c4e', 0.3],
    letters: { a: '#e9eaec', b: '#e9eaec', x: '#e9eaec', y: '#e9eaec' }, home: '#c9cbcf', homeMark: '#2e2f32',
  }),
];

export const WELL = 1.27; // radius of the hollow under a stick
