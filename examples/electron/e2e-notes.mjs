// End-to-end test of the notes example (examples/notes) in real Electron with OS-level input:
// keyboard shortcuts, multi-line editing and caret navigation in textArea, caret-follow scrolling.
//   npm run e2e:notes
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
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-e2e-notes-')));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [notes] ${name}${detail ? ` — ${detail}` : ''}`);
};
const MOD = process.platform === 'darwin' ? 'meta' : 'control';

async function main() {
  const win = new BrowserWindow(gpuWindowOptions({ width: 1280, height: 860, webPreferences: { backgroundThrottling: false } }));
  const wc = win.webContents;
  wc.on('console-message', (e) => { const m = e.message ?? ''; if (/error|warn/i.test(m)) console.log('[notes console]', m); });
  await win.loadFile(path.join(here, '../../dist-notes/index.html'));
  const js = (code) => wc.executeJavaScript(code);
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode.length === 1 && !modifiers.includes('meta') && !modifiers.includes('control')) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await sleep(25);
  };
  const typeText = async (s) => { for (const ch of s) await key(ch === '\n' ? 'Enter' : ch); };
  const click = async (x, y) => {
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    await sleep(60);
  };

  await sleep(900);
  await js(`window.__q = {
    all(pred, n = notes.root, out = []) { if (pred(n)) out.push(n); for (const c of n.children) this.all(pred, c, out); return out; },
    meta() { return this.all((n) => n.kind === 'text' && / OF [\\d,]+$/.test(n.text))[0]?.text ?? ''; },
    body() { return this.all((n) => n.role === 'textbox' && n.label === 'Note body')[0]; },
    sel() { const el = notes.textBridge.el; return [el.selectionStart, el.selectionEnd]; },
  }; true`);
  const boot = await js(`({ backend: notes.backend, quads: notes.stats.instances })`);
  check('renders', boot.quads > 300, JSON.stringify(boot));

  // ---- Cmd/Ctrl+N through keymap() ----
  const before = await js('__q.meta()');
  await key('n', [MOD]);
  await sleep(200);
  const after = await js('__q.meta()');
  const count = (s) => Number((/OF ([\d,]+)$/.exec(s)?.[1] ?? '0').replace(/,/g, ''));
  check('Mod+N creates a note (keymap)', count(after) === count(before) + 1, `${before} -> ${after}`);
  const focusAfterNew = await js(`({ role: notes.input.focused?.role, label: notes.input.focused?.label, sel: __q.sel(), v: notes.textBridge.el.value })`);
  check('new note focuses the title with its text selected (selectOnFocus)', focusAfterNew.label === 'Note title' && focusAfterNew.sel[1] - focusAfterNew.sel[0] === focusAfterNew.v.length, JSON.stringify(focusAfterNew));

  // ---- textArea: click in, type many lines ----
  const body = await js(`(() => { const b = __q.body(); return { x: Math.round(b.abs.x + 40), y: Math.round(b.abs.y + 30), h: b.abs.height }; })()`);
  await click(body.x, body.y);
  check('clicking the body focuses the textArea with a native <textarea>', await js(`notes.input.focused === __q.body() && document.activeElement?.tagName === 'TEXTAREA'`));
  await key('a', [MOD]); // select all, natively
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i} of the note body`);
  await typeText(lines.join('\n'));
  await sleep(250);
  const typed = await js(`notes.textBridge.el.value`);
  check('typing with Enter produces multi-line text', typed === lines.join('\n'), `${typed.split('\n').length} lines`);
  const follow = await js(`(() => { const b = __q.body(); const caret = b.children[0].children[2]; return { scrollY: b.scrollY, caretTop: caret.abs.y, caretBottom: caret.abs.y + caret.abs.height, top: b.abs.y, bottom: b.abs.y + b.abs.height }; })()`);
  check('the view follows the caret down a long body', follow.scrollY > 0 && follow.caretBottom <= follow.bottom && follow.caretTop >= follow.top, JSON.stringify(follow));
  fs.writeFileSync(path.join(outDir, 'notes-1-typed.png'), (await wc.capturePage()).toPNG());

  // ---- caret navigation that depends on our wrapping ----
  const end = typed.length;
  await key('Up'); await key('Up');
  const up2 = await js('__q.sel()');
  const lastStart = typed.lastIndexOf('\n') + 1;
  const prevStart = typed.lastIndexOf('\n', lastStart - 2) + 1;
  const prev2Start = typed.lastIndexOf('\n', prevStart - 2) + 1;
  const col = end - lastStart;
  check('Up Up keeps the column', up2[0] === prev2Start + col, `${up2} expected ${prev2Start + col}`);
  await key('Home');
  check('Home goes to line start', (await js('__q.sel()'))[0] === prev2Start);
  await key('End', ['shift']);
  const selLine = await js('__q.sel()');
  check('Shift+End selects to line end', selLine[0] === prev2Start && selLine[1] === prevStart - 1, JSON.stringify(selLine));
  await typeText('REPLACED');
  await sleep(150);
  const replaced = await js(`notes.textBridge.el.value.split('\\n')[37]`);
  check('typing over a selection replaces it', replaced === 'REPLACED', replaced);
  // Native undo. On macOS Cmd+Z reaches text fields through the Edit menu's undo role, which calls
  // webContents.undo(); injected key events bypass menu accelerators, so do what the menu does.
  if (process.platform === 'darwin') wc.undo(); else await key('z', [MOD]);
  await sleep(150);
  check('native undo works', (await js(`notes.textBridge.el.value.split('\\n')[37]`)) === lines[37]);
  const meta = await js('__q.meta()');
  check('app state follows edits (onChange)', meta.startsWith('40 LINES'), meta);

  // ---- Escape leaves the editor; Tab order continues ----
  await key('Escape');
  check('Escape blurs the body', await js('notes.input.focused === null'));
  fs.writeFileSync(path.join(outDir, 'notes-2-final.png'), (await wc.capturePage()).toPNG());
  win.destroy();
}

app.whenReady().then(async () => {
  try { await main(); } catch (e) { failures++; console.error('FAIL notes e2e crashed:', e); }
  console.log(failures ? `\n${failures} notes check(s) failed` : '\nall notes e2e checks passed');
  app.exit(failures ? 1 : 0);
});
