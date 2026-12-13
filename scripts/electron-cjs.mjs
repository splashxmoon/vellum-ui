// Emit a CommonJS copy of the main-process helpers (dist/electron/main.cjs + .d.cts) so Electron
// apps whose main process uses require() can load `vellum-ui/electron` on any Electron version.
// The helpers have no imports, so turning `export function` into assignments is all it takes.
import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../dist/electron/', import.meta.url);
const src = readFileSync(new URL('main.js', dir), 'utf8').replace(/\n\/\/# sourceMappingURL=.*$/, '\n');
const names = [...src.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]);
if (!names.length || /^import /m.test(src)) throw new Error('electron-cjs: unexpected shape of dist/electron/main.js');
const body = src.replace(/^export (async )?function /gm, (_, a) => `${a ?? ''}function `);
writeFileSync(new URL('main.cjs', dir), `'use strict';\n${body}module.exports = { ${names.join(', ')} };\n`);
writeFileSync(new URL('main.d.cts', dir), readFileSync(new URL('main.d.ts', dir), 'utf8').replace(/\n\/\/# sourceMappingURL=.*$/, '\n'));
console.log(`electron-cjs: wrote main.cjs (${names.join(', ')})`);
