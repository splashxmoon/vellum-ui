import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { view } from '../src/core/node.js';

// Minimal browser stand-ins so App can be constructed headlessly (no document => no a11y/text bridge).
const rafQueue: FrameRequestCallback[] = [];
const g = globalThis as Record<string, unknown>;
let App: any;
beforeAll(async () => {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  win.devicePixelRatio = 1;
  g.window = win;
  g.requestAnimationFrame = (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; };
  g.ResizeObserver = class { observe() {} disconnect() {} };
  g.matchMedia = () => ({ addEventListener() {}, removeEventListener() {} });
  g.OffscreenCanvas = class { constructor(public width: number, public height: number) {} getContext() { return { measureText: () => ({ width: 0 }), font: '' }; } };
  ({ App } = await import('../src/app.js'));
});
afterAll(() => { for (const k of ['window', 'requestAnimationFrame', 'ResizeObserver', 'matchMedia', 'OffscreenCanvas', 'document']) delete g[k]; });

function makeCanvas() {
  const c = new EventTarget() as EventTarget & Record<string, unknown>;
  c.style = {};
  c.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 });
  c.setPointerCapture = () => {}; c.hasPointerCapture = () => false; c.releasePointerCapture = () => {};
  return c;
}
const renderer = () => ({ kind: 'webgl2', drawCalls: 0, lost: false, render() {}, destroy() {} });
function runFrames(n = 3) { for (let i = 0; i < n; i++) { const q = rafQueue.splice(0); for (const cb of q) cb(performance.now()); } }
function key(type: string, k: string) {
  const e = new Event(type, { cancelable: true }) as Event & Record<string, unknown>;
  Object.assign(e, { key: k, code: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, isComposing: false });
  return e;
}

describe('App (stubbed)', () => {
  it('two apps on one page: a key press activates the focused button in both', () => {
    const a = new App(makeCanvas(), renderer(), {});
    const b = new App(makeCanvas(), renderer(), {});
    g.document = { activeElement: null };
    let clicksA = 0, clicksB = 0;
    const btnA = view({ width: 50, height: 20 }, [], { tabIndex: 0, onClick: () => clicksA++ });
    const btnB = view({ width: 50, height: 20 }, [], { tabIndex: 0, onClick: () => clicksB++ });
    a.mount(btnA); b.mount(btnB);
    runFrames();
    a.focus(btnA); b.focus(btnB); // e.g. each was clicked at some point
    (globalThis as any).window.dispatchEvent(key('keydown', 'Enter'));
    expect(clicksA + clicksB).toBe(1);
    a.destroy(); b.destroy();
  });

  it('a focused node that becomes display:none loses focus', () => {
    delete g.document;
    const a = new App(makeCanvas(), renderer(), {});
    let clicks = 0;
    const btn = view({ width: 50, height: 20 }, [], { tabIndex: 0, onClick: () => clicks++ });
    a.mount(view({}, [btn]));
    runFrames();
    a.focus(btn);
    expect(btn.focused).toBe(true);
    btn.setStyle({ display: 'none' });
    runFrames();
    expect(btn.focused).toBe(false);
    a.destroy();
  });

  it('destroy() settles in-flight animation promises', async () => {
    delete g.document;
    const a = new App(makeCanvas(), renderer(), {});
    const n = view({ width: 50, height: 20 });
    a.mount(n);
    runFrames();
    const p = n.animate({ opacity: 0 }, { duration: 1000 });
    runFrames(1);
    a.destroy();
    const r = await Promise.race([p, new Promise((res) => setTimeout(() => res('pending'), 50))]);
    expect(r).not.toBe('pending');
  });
});
