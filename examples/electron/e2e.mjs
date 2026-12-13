// End-to-end test of the built demo in real Electron, driven with OS-level input events.
//   npm run e2e        (builds first; runs WebGPU then WebGL2 in hidden windows; exits non-zero on failure)
import { app, BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enableGpuAcceleration, gpuWindowOptions } from '../../dist/electron/main.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.env.VELLUM_E2E_OUT ?? path.join(here, '../../e2e-results');
fs.mkdirSync(outDir, { recursive: true });
enableGpuAcceleration(app);
// Private profile so this can run next to other Electron apps (and other test runs).
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-e2e-')));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (backend, name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [${backend}] ${name}${detail ? ` — ${detail}` : ''}`);
};

// Runs in the page: helpers to find Vellum nodes and read their state.
const PAGE_HELPERS = `
  window.__q = {
    all(pred, n = vellum.root, out = []) { if (pred(n)) out.push(n); for (const c of n.children) this.all(pred, c, out); return out; },
    byText(t) { return this.all((n) => n.kind === 'text' && n.text === t)[0]; },
    center(n) { const a = n.abs; return { x: Math.round(a.x + a.width / 2), y: Math.round(a.y + a.height / 2) }; },
    list() { return this.all((n) => n.computed.overflow === 'scroll')[0]; },
  };
  true;
`;

async function run(backend) {
  const win = new BrowserWindow(gpuWindowOptions({ width: 1280, height: 860, webPreferences: { backgroundThrottling: false } }));
  const wc = win.webContents;
  wc.on('console-message', (e) => { const m = e.message ?? ''; if (/error|warn/i.test(m)) console.log(`[${backend} console]`, m); });
  const page = path.join(here, '../../dist-demo/index.html');
  // Retry once: a concurrent rebuild of dist-demo can make the first load fail.
  await win.loadFile(page, { query: { backend } }).catch(async () => { await sleep(1000); await win.loadFile(page, { query: { backend } }); });
  const js = (code) => wc.executeJavaScript(code);
  const shot = async (name) => fs.writeFileSync(path.join(outDir, `${backend}-${name}.png`), (await wc.capturePage()).toPNG());
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(30);
  };
  const mouse = async (type, x, y, extra = {}) => { wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, ...extra }); await sleep(30); };

  await sleep(800);
  await js(PAGE_HELPERS);
  const ready = await js(`({ backend: vellum.backend, frames: vellum.stats.frames, quads: vellum.stats.instances })`);
  check(backend, 'starts on the requested backend', ready.backend === backend, JSON.stringify(ready));
  check(backend, 'draws the UI', ready.quads > 500, `${ready.quads} quads`);

  // ---- idle costs nothing ----
  const f0 = await js('vellum.stats.frames');
  await sleep(1500);
  const f1 = await js('vellum.stats.frames');
  check(backend, 'idle: no frames rendered while nothing changes', f1 === f0, `${f1 - f0} frames in 1.5 s`);
  await shot('1-initial');

  // ---- keyboard: Tab to the search field and type ----
  for (let i = 0; i < 9; i++) await key('Tab');
  const focus = await js(`({ role: vellum.input.focused?.role, dom: document.activeElement === vellum.textBridge.el })`);
  check(backend, 'Tab reaches the search field', focus.role === 'textbox', JSON.stringify(focus));
  check(backend, 'native text field holds DOM focus (IME/clipboard)', focus.dom);
  for (const ch of 'ff3') await key(ch);
  await sleep(150);
  const filtered = await js(`({ label: __q.all((n) => n.kind === 'text' && n.text.includes('OF 100,000'))[0]?.text, firstRow: __q.all((n) => n.kind === 'text' && n.text.startsWith('gpu-node-') && n.painted)[0]?.text })`);
  check(backend, 'typing filters the 100k list', /^[\d,]+ OF 100,000/.test(filtered.label ?? '') && !filtered.label.startsWith('100,000'), filtered.label);
  check(backend, 'visible rows match the query', (filtered.firstRow ?? '').includes('ff3'), filtered.firstRow);
  await shot('2-filtered');
  for (let i = 0; i < 3; i++) await key('Backspace');
  await sleep(100);
  const cleared = await js(`__q.all((n) => n.kind === 'text' && n.text.includes('OF 100,000'))[0]?.text`);
  check(backend, 'Backspace restores all rows', cleared?.startsWith('100,000'), cleared);
  await key('Escape');
  check(backend, 'Escape blurs', await js('vellum.input.focused === null'));

  // ---- wheel scrolling ----
  const listPos = await js(`(() => { const l = __q.list(); return { ...__q.center(l), right: Math.round(l.abs.x + l.abs.width), top: Math.round(l.abs.y) }; })()`);
  for (let i = 0; i < 5; i++) await mouse('mouseWheel', listPos.x, listPos.y, { deltaX: 0, deltaY: -120 });
  await sleep(100);
  const scrolled = await js('__q.list().scrollY');
  check(backend, 'mouse wheel scrolls the list', scrolled > 0, `scrollY=${scrolled}`);

  // ---- scrollbar drag ----
  const before = await js('__q.list().scrollY');
  const tx = listPos.right - 6;
  const thumbY = await js(`(() => { const l = __q.list(); const m = l.maxScroll().y; const track = l.abs.height; const thumb = Math.max(24, track * l.layout.height / l.contentHeight); return Math.round(l.abs.y + (track - thumb) * l.scrollY / m + thumb / 2); })()`);
  await mouse('mouseDown', tx, thumbY);
  for (let dy = 20; dy <= 200; dy += 20) await mouse('mouseMove', tx, thumbY + dy);
  await mouse('mouseUp', tx, thumbY + 200);
  const dragged = await js('__q.list().scrollY');
  check(backend, 'dragging the scrollbar scrolls far', dragged > before + 10000, `${Math.round(before)} -> ${Math.round(dragged)}`);
  await shot('3-scrolled');

  // ---- click a button: animation runs, then stops and goes idle ----
  const btn = await js(`__q.center(__q.byText('Animate bars').parent)`);
  await mouse('mouseMove', btn.x, btn.y);
  await mouse('mouseDown', btn.x, btn.y);
  await mouse('mouseUp', btn.x, btn.y);
  await sleep(1200);
  const anim = await js(`({ active: vellum.animator.active, fps: vellum.stats.fps, frameMs: vellum.stats.frameMs, didLayout: vellum.stats.didLayout, frames: vellum.stats.frames })`);
  check(backend, 'button click starts the animation', anim.active, JSON.stringify(anim));
  // The demo refreshes its stats text every 500ms, which legitimately needs layout. Freeze those
  // labels while sampling (comparing their text races with rAF ordering), then assert that every
  // animation frame is paint-only.
  const sample = await js(`(async () => {
    const values = __q.byText('FRAMES DRAWN').parent.parent.children.map((card) => card.children[1]);
    for (const v of values) { const t = v.text; Object.defineProperty(v, 'text', { configurable: true, get: () => t, set: () => {} }); }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    let frame = vellum.stats.frames, checked = 0, layouts = 0;
    for (let i = 0; i < 12; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (frame !== vellum.stats.frames) {
        checked++;
        if (vellum.stats.didLayout) layouts++;
      }
      frame = vellum.stats.frames;
    }
    for (const v of values) delete v.text;
    return { checked, layouts };
  })()`);
  check(backend, 'animation-only frames skip layout', sample.checked >= 10 && sample.layouts === 0, JSON.stringify(sample));
  await shot('4-animating');
  const fa = await js('vellum.stats.frames');
  await sleep(1000);
  const fb = await js('vellum.stats.frames');
  check(backend, 'animation renders continuously', fb - fa > 30, `${fb - fa} frames/s`);
  const stopBtn = await js(`__q.center(__q.byText('Stop bars').parent)`);
  await mouse('mouseDown', stopBtn.x, stopBtn.y);
  await mouse('mouseUp', stopBtn.x, stopBtn.y);
  await mouse('mouseMove', 5, 5);
  await sleep(2500);
  const g0 = await js('vellum.stats.frames');
  await sleep(1000);
  const g1 = await js('vellum.stats.frames');
  check(backend, 'back to idle after stopping', g1 === g0, `${g1 - g0} frames in 1 s`);

  // ---- hover a card: spring lift ----
  const card = await js(`__q.center(__q.byText('Glyph atlas').parent.parent)`);
  await mouse('mouseMove', card.x, card.y);
  await sleep(700);
  const lift = await js(`__q.byText('Glyph atlas').parent.parent.style.translateY`);
  check(backend, 'hovering a card lifts it', lift < -3, `translateY=${lift}`);
  await shot('5-hover');

  // ---- context menu (overlay): right-click, arrow + Enter chooses, then it closes ----
  const rot0 = await js(`__q.byText('Glyph atlas').parent.children[0].style.rotate ?? 0`);
  await mouse('mouseDown', card.x, card.y, { button: 'right' });
  await mouse('mouseUp', card.x, card.y, { button: 'right' });
  await sleep(200);
  const menuOpen = await js(`(() => { const m = vellum.root.children.at(-1)?.children[0]; return m?.role === 'menu' ? { items: m.children.filter((c) => c.role === 'menuitem').length, x: Math.round(m.abs.x), y: Math.round(m.abs.y) } : null; })()`);
  check(backend, 'right-click opens a context menu at the pointer', !!menuOpen && menuOpen.items === 3 && Math.abs(menuOpen.x - card.x) <= 2, JSON.stringify(menuOpen));
  await shot('5b-menu');
  await key('Down'); await key('Down'); await key('Return'); // Recolour, Spin: choose Spin
  await sleep(900);
  const after = await js(`({ open: vellum.root.children.at(-1)?.children[0]?.role === 'menu', rot: __q.byText('Glyph atlas').parent.children[0].style.rotate })`);
  check(backend, 'keyboard chooses a menu item and the menu closes', !after.open && Math.abs(after.rot - rot0 - 180) < 1, JSON.stringify({ rot0, ...after }));

  // ---- accessibility mirror ----
  await sleep(400);
  const a11y = await js(`(() => { const r = vellum.a11y.root; return {
    buttons: [...r.querySelectorAll('[role=button]')].map((e) => e.getAttribute('aria-label')),
    textbox: !!r.querySelector('[role=textbox]'),
    tabs: r.querySelectorAll('[role=tab]').length,
    total: r.querySelectorAll('*').length,
  }; })()`);
  check(backend, 'screen readers see the buttons by name', a11y.buttons.includes('Shuffle colours') && a11y.buttons.includes('Animate bars'), JSON.stringify(a11y.buttons));
  check(backend, 'screen readers see the text field and tabs', a11y.textbox && a11y.tabs === 6);
  check(backend, 'mirror stays small (on-screen nodes only)', a11y.total < 400, `${a11y.total} elements for 100k rows`);

  // ---- memory ----
  const mem = await js(`performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1`);
  console.log(`info [${backend}] JS heap ${mem} MB`);

  // Exercise the built library as a second app in the same renderer.
  const grid = await js(`(async () => {
    const { createApp, virtualGrid, hitTest, text } = await import('../dist/index.js');
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:800px;height:480px';
    document.body.appendChild(canvas);
    const app = await createApp(canvas, { backend: vellum.backend });
    let created = 0;
    const grid = virtualGrid({
      rows: 1_000_000, columns: 1000, rowHeight: 24, columnWidth: 100,
      createCell() { created++; return text('', { fontSize: 12, whiteSpace: 'nowrap' }); },
      bindCell(cell, r, c) { cell.text = r + ':' + c; },
    });
    const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
    app.mount(grid.node);
    await tick();
    const times = [];
    for (let i = 1; i <= 120; i++) {
      grid.scrollToCell(i * 300 + 20, i + 20, 'center');
      await tick();
      times.push(app.stats.frameMs);
    }
    times.sort((a, b) => a - b);
    grid.scrollToCell(999999, 999, 'end');
    await tick();
    await tick();
    const hit = hitTest(app.root, 750, 470);
    const last = hit && grid.positionOf(hit);
    const frames = app.stats.frames;
    await new Promise(resolve => setTimeout(resolve, 250));
    const idle = app.stats.frames - frames;
    app.destroy();
    canvas.remove();
    return { created, last, frames, idle, medianMs: times[60], p95Ms: times[113] };
  })()`);
  check(backend, 'billion-cell grid stays bounded and reaches the final cell',
    grid.created <= 253 && grid.last?.row === 999999 && grid.last.column === 999 &&
    grid.frames >= 121 && grid.idle === 0, JSON.stringify(grid));
  win.destroy();
}

// Destroying the first backend's window must not quit before the second suite runs.
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  try {
    for (const backend of (process.env.VELLUM_E2E_BACKENDS ?? 'webgpu,webgl2').split(',')) await run(backend);
  } catch (e) {
    failures++;
    console.error('FAIL e2e crashed:', e);
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nall e2e checks passed');
  console.log(`screenshots: ${outDir}`);
  app.exit(failures ? 1 : 0);
});
