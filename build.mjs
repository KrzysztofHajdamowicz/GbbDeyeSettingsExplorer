// Bundles src/ into one self-contained HTML file: dist/deye-settings.html.
// The modules are concatenated in dependency order with their import and
// export keywords stripped, inside one IIFE (no name clashes across files).
// Usage: node build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const ORDER = ['modbus.js', 'codec.js', 'mqtt-ws.js', 'connection.js', 'mqtt-tauri.js', 'gbb-link.js', 'local-link.js', 'demo-link.js', 'i18n.js', 'settings-map.js', 'profiles.js',
  'app.js', 'views/modern.js', 'views/factory.js'];
const strip = (src) => src
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
  .replace(/^export\s+\{[^}]*\};?\s*$/gm, '')
  .replace(/^export\s+(?=(async\s+)?(function|class|const|let))/gm, '');
// app.js calls render() at load; it must run after the views are defined.
const js = ORDER.map((f) => `// ---- ${f}\n` + strip(readFileSync(new URL(`src/${f}`, import.meta.url), 'utf8')).replace(/^render\(\);\s*$/m, '')).join('\n');
const html = readFileSync(new URL('src/index.html', import.meta.url), 'utf8')
  .replace('/*STYLES*/', () => readFileSync(new URL('src/styles.css', import.meta.url), 'utf8'))
  .replace('/*SCRIPT*/', () => `'use strict';\n(() => {\n${js}\nrender();\n})();`);
mkdirSync(new URL('dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('dist/deye-settings.html', import.meta.url), html);
console.log(`dist/deye-settings.html ${(html.length / 1024).toFixed(1)} KiB`);
