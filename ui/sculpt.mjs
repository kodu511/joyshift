// Turns the formulas in src/body.js into triangles once, at build time, so that
// the window opens without waiting for them. src/shapes.js reads the result.
import { writeFileSync } from 'node:fs';
import { sculpt } from './src/body.js';
import { FORMS } from './src/looks.js';
import { SCALE } from './src/shapes.js';

const pack = g => {
  const { position, normal } = g.attributes;
  return [
    new Uint32Array([position.count, g.index.count]),
    Int16Array.from(position.array, v => Math.round(v * SCALE)),
    Int16Array.from(normal.array, v => Math.round(v * 32767)),
    Uint32Array.from(g.index.array),
  ];
};
for (const [name, form] of Object.entries(FORMS)) {
  const parts = sculpt(form).shapes().flatMap(pack);
  writeFileSync(`dist/${name}.bin`, Buffer.concat(parts.map(a => Buffer.from(a.buffer))));
}
