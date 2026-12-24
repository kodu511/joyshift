// Turns the formulas in src/body.js into triangles once, at build time, so that
// the window opens without waiting for them. src/shapes.js reads the result.
import { writeFileSync } from 'node:fs';
import { bodyShape, bumperShape, triggerShape, crossShape } from './src/body.js';
import { SCALE } from './src/shapes.js';

const parts = [bodyShape(), bumperShape(), triggerShape(), crossShape()].flatMap(g => {
  const { position, normal } = g.attributes;
  return [
    new Uint32Array([position.count, g.index.count]),
    Int16Array.from(position.array, v => Math.round(v * SCALE)),
    Int16Array.from(normal.array, v => Math.round(v * 32767)),
    Uint32Array.from(g.index.array),
  ];
});
writeFileSync('dist/shapes.bin', Buffer.concat(parts.map(a => Buffer.from(a.buffer))));
