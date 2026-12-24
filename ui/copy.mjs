// Puts the page, its styles and the font next to the bundled script.
import { copyFileSync } from 'node:fs';
copyFileSync('src/index.html', 'dist/index.html');
copyFileSync('src/app.css', 'dist/app.css');
copyFileSync('node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', 'dist/archivo.woff2');
