import { defineConfig } from 'vite';

// Relative base so the build loads from file:// inside Electron. JSX resolves through the
// `@jsxImportSource ../../src` pragma in main.tsx, so no JSX options are needed here.
export default defineConfig({ base: './' });
