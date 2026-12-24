// Turns the formulas in src/body.js into triangles once, at build time, so that
// the window opens without waiting for them. src/shapes.js reads the result.
import { writeFileSync } from 'node:fs';
import { sculpt } from './src/body.js';
import { LOOKS } from './src/looks.js';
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
for (const look of LOOKS) {
  const parts = sculpt(look).shapes().flatMap(pack);
  writeFileSync(`dist/${look.id}.bin`, Buffer.concat(parts.map(a => Buffer.from(a.buffer))));
}
