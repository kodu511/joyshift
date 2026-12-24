// Puts the page, its styles, the DualSense model and the font next to the bundled script.
import { copyFileSync } from 'node:fs';
copyFileSync('src/index.html', 'dist/index.html');
copyFileSync('src/app.css', 'dist/app.css');
copyFileSync('models/dualsense/dualsense.bin', 'dist/dualsense.bin');
for (const name of ['color', 'normal', 'finish']) copyFileSync(`models/dualsense/${name}.webp`, `dist/dualsense-${name}.webp`);
copyFileSync('node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', 'dist/archivo.woff2');
