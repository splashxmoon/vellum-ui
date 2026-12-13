// End-to-end test of the showcase example (examples/showcase) in real Electron with OS-level input:
// stats, idle frames, spring hover on a gallery tile, the signal-driven spinner, adding a todo,
// triple-click selection + copy, and the virtual grid's last cell.
//   npm run e2e:showcase
import { app, BrowserWindow, clipboard } from 'electron';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enableGpuAcceleration, gpuWindowOptions } from '../../dist/electron/main.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.env.VELLUM_E2E_OUT ?? path.join(here, '../../e2e-results');
fs.mkdirSync(outDir, { recursive: true });
enableGpuAcceleration(app);
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-e2e-showcase-')));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [showcase] ${name}${detail ? ` — ${detail}` : ''}`);
};

async function main() {
  const win = new BrowserWindow(gpuWindowOptions({ width: 1360, height: 860, webPreferences: { backgroundThrottling: false } }));
  const wc = win.webContents;
  const errors = [];
  wc.on('console-message', (e) => {
    const m = e.message ?? '';
    if (e.level === 'error' || /error/i.test(m)) errors.push(m);
    if (e.level === 'error' || e.level === 'warning') console.log('[showcase console]', e.level, m);
  });
  wc.on('render-process-gone', (_e, d) => errors.push(`renderer gone: ${d.reason}`));
  await win.loadFile(path.join(here, '../../dist-showcase/index.html'));
  const js = (code) => wc.executeJavaScript(code);
  const shot = async (name) => fs.writeFileSync(path.join(outDir, `showcase-${name}.png`), (await wc.capturePage()).toPNG());
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1 && !modifiers.includes('meta') && !modifiers.includes('control')) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(25);
  };
  const press = (x, y, clickCount = 1) => {
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount });
  };
  const click = async (x, y) => { wc.sendInputEvent({ type: 'mouseMove', x, y }); press(x, y); await sleep(80); };
  /** Centre of the node named `name` (searched from the root), in window coordinates. */
  const centre = (name) => js(`(() => { const n = app.root.find(${JSON.stringify(name)}); const a = n.abs; return { x: Math.round(a.x + a.width / 2), y: Math.round(a.y + a.height / 2) }; })()`);
  const framesOver = async (ms) => { const f0 = await js('app.stats.frames'); await sleep(ms); return (await js('app.stats.frames')) - f0; };

  // ---- first frame ----
  for (let i = 0; i < 50 && !(await js('!!window.app && app.stats.frames > 0')); i++) await sleep(100);
  await sleep(800); // let the stats readout publish and settle
  const boot = await js(`({ backend: app.backend, instances: app.stats.instances, draws: app.stats.drawCalls, quads: app.root.find('stat-quads').text })`);
  check('renders a first frame', boot.instances > 0, JSON.stringify(boot));
  check('header stats are bound to app.stats', boot.quads !== '–' && Number(boot.quads.replace(/,/g, '')) > 0, `QUADS shows ${boot.quads}`);
  await shot('1-boot');

  // ---- idle ----
  const idle = await framesOver(1000);
  check('idle: no frames while nothing changes (stats readout does not feed itself)', idle === 0, `${idle} frames in 1 s`);

  // ---- gallery hover: spring scale toward 1.06 ----
  const tile = await centre('tile-0');
  wc.sendInputEvent({ type: 'mouseMove', x: tile.x, y: tile.y });
  await sleep(120);
  const mid = await js(`app.root.find('tile-0').computed.scale ?? 1`);
  await sleep(600);
  const hovered = await js(`(() => { const t = app.root.find('tile-0'); return { scale: t.computed.scale, rotate: t.computed.rotate, hovered: t.hovered }; })()`);
  check('hovering a tile springs its scale toward 1.06', mid > 1 && Math.abs(hovered.scale - 1.06) < 0.01 && hovered.hovered, `after 120 ms ${mid.toFixed(3)}, settled ${JSON.stringify(hovered)}`);
  await shot('2-hover');
  wc.sendInputEvent({ type: 'mouseDown', x: tile.x, y: tile.y, button: 'left', clickCount: 1 });
  await sleep(350);
  const pressed = await js(`app.root.find('tile-0').computed.scale`);
  wc.sendInputEvent({ type: 'mouseUp', x: tile.x, y: tile.y, button: 'left', clickCount: 1 });
  check('pressing a tile springs it to 0.97', Math.abs(pressed - 0.97) < 0.01, String(pressed));
  await sleep(50);
  const badge = await js(`app.root.find('badge').computed.backgroundGradient`);
  check('clicking a tile recolours the badge (signal-bound gradient)', badge?.from === '#7c8cff' && badge?.angle === 135, JSON.stringify(badge));
  const off = await centre('selection-info');
  wc.sendInputEvent({ type: 'mouseMove', x: off.x, y: off.y });
  const leftAt = Date.now();
  for (let i = 0; i < 60 && (await js('app.animator.active')); i++) await sleep(50);
  const settleMs = Date.now() - leftAt;
  const rest = await js(`(() => { const t = app.root.find('tile-0'); return { scale: t.computed.scale, rotate: t.computed.rotate, hovered: t.hovered, animating: app.animator.active }; })()`);
  check('leaving the tile springs it back to rest', rest.scale === 1 && rest.rotate === 0 && !rest.hovered && !rest.animating, `${JSON.stringify(rest)} after ${settleMs} ms`);

  // ---- spinner: frames only while the toggle is on ----
  const toggle = await centre('spin-toggle');
  await click(toggle.x, toggle.y);
  const spinning = await framesOver(500);
  const label = await js(`app.root.find('spin-toggle').children[0].text`);
  check('Animate starts a signal-driven rAF loop', spinning > 15 && label === 'Pause', `${spinning} frames in 0.5 s, button says ${label}`);
  const layouts = await js(`new Promise((done) => { let n = 0, laid = 0; const f = () => { n++; if (app.stats.didLayout) laid++; if (n < 30) requestAnimationFrame(f); else done({ frames: n, laid }); }; requestAnimationFrame(f); })`);
  // The only layouts allowed are the header readout's text updates (at most one per 250 ms).
  check('spinning frames are paint-only (layout only for the stats readout)', layouts.laid <= 2, JSON.stringify(layouts));
  await shot('3-spinning');
  await click(toggle.x, toggle.y);
  await sleep(600);
  const stopped = await framesOver(1000);
  check('Pause stops it: back to 0 frames', stopped === 0, `${stopped} frames in 1 s`);

  // ---- todos: type into the textInput, Enter adds ----
  const countText = () => js(`app.root.find('todo-count').text`);
  const before = await countText();
  const input = await js(`(() => { const n = app.root.find('todo-input'); return { x: Math.round(n.abs.x + 30), y: Math.round(n.abs.y + n.abs.height / 2) }; })()`);
  await click(input.x, input.y);
  for (const ch of 'Record the showcase') await key(ch);
  await key('Enter');
  await sleep(200);
  const after = await countText();
  const total = (s) => Number(/of (\d+)/.exec(s)?.[1] ?? 0);
  const rows = await js(`app.root.find('todo-list').children.map((r) => r.children[1].text)`);
  check('typing a todo + Enter adds a row and updates the computed count', total(after) === total(before) + 1 && rows.at(-1) === 'Record the showcase', `${before} -> ${after}`);
  await key('Escape');
  await sleep(100);

  // ---- read me: triple-click selects the paragraph, copy puts it on the clipboard ----
  const para = await js(`(() => { const n = app.root.find('readme'); return { x: Math.round(n.abs.x + 60), y: Math.round(n.abs.y + 8), text: n.text }; })()`);
  wc.sendInputEvent({ type: 'mouseMove', x: para.x, y: para.y });
  for (let i = 1; i <= 3; i++) { press(para.x, para.y, i); await sleep(40); }
  await sleep(150);
  const selected = await js('app.selection.text()');
  check('triple-click selects the whole paragraph', selected.length > 0 && selected === para.text, `${selected.length} chars`);
  check('selection length is mirrored into a signal', (await js(`app.root.find('selection-info').text`)).startsWith(`${selected.length} characters`));
  const saved = await clipboard.readText(); // restored below: this is the real system clipboard
  await clipboard.writeText('');
  wc.copy(); // what Edit > Copy does (injected Cmd+C bypasses menu accelerators on macOS)
  await sleep(200);
  const copied = await clipboard.readText();
  await clipboard.writeText(saved);
  check('copy puts the selection on the clipboard', copied === para.text, JSON.stringify(copied.slice(0, 40)));
  await shot('4-selection');

  // ---- virtual grid: last cell through scrollToCell ----
  await js(`showcase.grid.scrollToCell(99999, 49, 'end')`);
  await sleep(300);
  const last = await js(`(() => {
    const g = showcase.grid, n = g.node, max = n.maxScroll();
    const cell = n.children.find((c) => { const p = g.positionOf(c); return p && p.row === 99999 && p.column === 49; });
    return { scrollX: n.scrollX, scrollY: n.scrollY, max, nodes: n.children.length, text: cell?.children[0].text, painted: !!cell?.painted,
      inside: !!cell && cell.abs.x + cell.abs.width <= n.abs.x + n.abs.width + 0.5 && cell.abs.y + cell.abs.height <= n.abs.y + n.abs.height + 0.5,
      corner: app.root.find('grid-corner').text };
  })()`);
  check('the grid reaches its last cell (AX100000) via scrollToCell', last.text === 'AX100000' && last.painted && last.inside && last.scrollY === last.max.y && last.scrollX === last.max.x, JSON.stringify(last));
  check('the grid stays virtual', last.nodes < 200, `${last.nodes} nodes for 5,000,000 cells`);
  await sleep(400);
  await shot('5-final');

  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  win.destroy();
}

app.whenReady().then(async () => {
  try { await main(); } catch (e) { failures++; console.error('FAIL showcase e2e crashed:', e); }
  console.log(failures ? `\n${failures} showcase check(s) failed` : '\nall showcase e2e checks passed');
  app.exit(failures ? 1 : 0);
});
