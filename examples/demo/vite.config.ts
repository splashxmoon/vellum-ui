import { defineConfig } from 'vite';

// Relative base so the built demo loads from file:// inside Electron.
export default defineConfig({ base: './' });
