// Builds the benchmark scenes into dist-bench/ with a relative base so Electron can load them from file://.
// The Vellum scene imports the compiled library from dist/ (what a consumer of the package gets), so
// `npm run build` must run first; `npm run bench` does both.
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(here, 'scenes'),
  base: './',
  logLevel: 'warn',
  build: {
    outDir: path.join(here, '..', 'dist-bench'),
    emptyOutDir: true,
    target: 'es2022',
    // One page per implementation; shared.ts (data + harness) ends up in a small common chunk.
    rolldownOptions: {
      input: {
        vellum: path.join(here, 'scenes', 'vellum.html'),
        dom: path.join(here, 'scenes', 'dom.html'),
      },
    },
  },
});
