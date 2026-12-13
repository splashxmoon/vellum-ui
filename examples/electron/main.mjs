// Electron entry for the Vellum demo.
//   npm run electron            -> builds the library + demo, then opens it
//   VELLUM_DEV_URL=http://localhost:5199 electron examples/electron/main.mjs   -> live-reload against `npm run dev`
//   npm run showcase            -> same, with --app=showcase: loads dist-showcase instead of dist-demo
import { app, BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { enableGpuAcceleration, gpuWindowOptions, logGpuStatus, showWhenReady } from '../../dist/electron/main.js';

const here = path.dirname(fileURLToPath(import.meta.url));

enableGpuAcceleration(app);
logGpuStatus(app);

// VELLUM_SMOKE=1: load in a hidden window, print what the renderer reports, and quit (for CI).
const smoke = process.env.VELLUM_SMOKE === '1';
// --app=showcase opens the showcase build (examples/showcase); the default is the demo.
const appName = process.argv.find((a) => a.startsWith('--app='))?.split('=')[1] ?? 'demo';

function createWindow() {
  const win = new BrowserWindow(gpuWindowOptions({
    title: `Vellum ${appName}`, width: 1360, height: 860,
    webPreferences: smoke ? { backgroundThrottling: false } : {},
  }));
  if (smoke) runSmokeTest(win);
  else showWhenReady(win);
  // Pass --backend=webgl2 to force the fallback renderer.
  const backend = process.argv.find((a) => a.startsWith('--backend='))?.split('=')[1];
  const query = backend ? { backend } : {};
  const devUrl = process.env.VELLUM_DEV_URL;
  if (devUrl) win.loadURL(backend ? `${devUrl}?backend=${backend}` : devUrl);
  else win.loadFile(path.join(here, `../../dist-${appName}/index.html`), { query });
}

function runSmokeTest(win) {
  win.webContents.on('console-message', (e) => console.log('[renderer]', e.message ?? e));
  win.webContents.once('did-finish-load', async () => {
    await new Promise((r) => setTimeout(r, 1500));
    const report = await win.webContents.executeJavaScript(
      `(() => { const a = window.vellum; return a ? { backend: a.backend, ...a.stats } : { error: document.body.innerText }; })()`,
    );
    console.log('[vellum smoke]', JSON.stringify(report));
    app.exit(report.error ? 1 : 0);
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
