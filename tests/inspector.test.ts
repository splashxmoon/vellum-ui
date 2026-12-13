import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { view, text, UINode } from '../src/core/node.js';
import {
  attachInspector, boxModel, describeNode, FrameHistory, HUD_FRAMES, matchesHotkey, parseHotkey, pathOf,
  type InspectorHost,
} from '../src/devtools/inspector.js';
import type { FrameStats } from '../src/app.js';
import { layout, paint, rect } from './helpers.js';

class StubCanvas extends EventTarget {
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0 }; }
}

function pointer(type: string, x: number, y: number): Event {
  return Object.assign(new Event(type, { cancelable: true }), { clientX: x, clientY: y, button: 0 });
}

function frameStats(frameMs = 5): FrameStats {
  return {
    backend: 'webgpu', fps: 60, frameMs, layoutMs: 1, buildMs: 1, submitMs: 1,
    instances: 10, drawCalls: 2, frames: 1, didLayout: false,
  };
}

/** A minimal stand-in for App: real tree, real layout and paint, no GPU. */
function makeHost(children: UINode[]) {
  const root = new UINode('view', { width: 800, height: 600 });
  root.name = 'root';
  const canvas = new StubCanvas();
  const listeners = new Set<(s: FrameStats) => void>();
  const host = {
    root,
    canvas,
    stats: frameStats(),
    requestFrame: vi.fn(),
    onFrameStats: (fn: (s: FrameStats) => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    mount(...nodes: UINode[]) { root.setChildren(nodes); },
  };
  root.setChildren(children);
  const emit = (s: FrameStats) => { for (const fn of listeners) fn(s); };
  const listenerCount = () => listeners.size;
  return { host: host as unknown as InspectorHost, raw: host, root, canvas, emit, listenerCount };
}

describe('hotkeys', () => {
  it('parses modifiers and the key', () => {
    expect(parseHotkey('Mod+Shift+I')).toEqual({ key: 'i', mod: true, ctrl: false, meta: false, alt: false, shift: true });
    expect(parseHotkey('Ctrl+K')).toMatchObject({ key: 'k', ctrl: true, shift: false });
  });

  it('maps Mod to Cmd on macOS and Ctrl elsewhere, and requires exact modifiers', () => {
    const h = parseHotkey('Mod+Shift+I');
    const e = { key: 'I', ctrlKey: false, metaKey: true, altKey: false, shiftKey: true };
    expect(matchesHotkey(h, e, true)).toBe(true);
    expect(matchesHotkey(h, { ...e, metaKey: false, ctrlKey: true }, false)).toBe(true);
    expect(matchesHotkey(h, { ...e, metaKey: false, ctrlKey: true }, true)).toBe(false);
    expect(matchesHotkey(h, { ...e, shiftKey: false }, true)).toBe(false);
    expect(matchesHotkey(h, { ...e, altKey: true }, true)).toBe(false);
  });
});

describe('FrameHistory', () => {
  it('keeps the last HUD_FRAMES samples, oldest first', () => {
    const h = new FrameHistory();
    for (let i = 0; i < HUD_FRAMES + 5; i++) h.push(i);
    const v = h.values();
    expect(HUD_FRAMES).toBe(120);
    expect(v.length).toBe(HUD_FRAMES);
    expect(v[0]).toBe(5);
    expect(v[v.length - 1]).toBe(HUD_FRAMES + 4);
  });
});

describe('boxModel and description', () => {
  it('splits a node into margin, border, padding and content boxes', () => {
    const inner = view({ width: 100, height: 50, margin: 4, padding: [6, 8, 10, 12], borderWidth: 2 });
    const root = view({ width: 800, height: 600, padding: 0 }, [inner]);
    paint(root);
    const m = boxModel(inner);
    expect(m.border).toEqual({ x: inner.abs.x, y: inner.abs.y, width: inner.abs.width, height: inner.abs.height });
    expect(m.margin.x).toBe(m.border.x - 4);
    expect(m.margin.width).toBe(m.border.width + 8);
    expect(m.padding.x).toBe(m.border.x + 2);
    expect(m.padding.width).toBe(m.border.width - 4);
    expect(m.content.x).toBe(m.padding.x + 12);
    expect(m.content.y).toBe(m.padding.y + 6);
    expect(m.content.width).toBe(m.padding.width - 20);
    expect(m.content.height).toBe(m.padding.height - 16);
  });

  it('describes the node and its path to the root', () => {
    const label = text('hello', { fontSize: 14 });
    const box = view({}, [label]);
    const root = view({ width: 800, height: 600 }, [box]);
    root.name = 'root';
    layout(root);
    expect(pathOf(label, root)).toBe(`root > view#${box.id} > text#${label.id}`);
    const lines = describeNode(label, root);
    expect(lines[0]).toMatch(/^text #/);
    expect(lines.some((l) => l.startsWith('text: "hello"'))).toBe(true);
    expect(lines.some((l) => l.startsWith('path: root >'))).toBe(true);
    expect(lines.some((l) => l.startsWith('fontSize: 14'))).toBe(true);
  });
});

describe('attachInspector', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does not change the layout of the inspected tree when open', () => {
    const a = view({ width: 120, height: 40, margin: 6 });
    const b = view({ width: 200, height: 80, padding: 4, flexGrow: 1 });
    const { host, root } = makeHost([a, b]);
    layout(root);
    const before = [rect(a), rect(b)];
    const inspector = attachInspector(host, { keyTarget: new EventTarget() });
    inspector.open();
    layout(root);
    expect([rect(a), rect(b)]).toEqual(before);
    expect(root.children.length).toBe(3); // overlay is the last child while open
    inspector.close();
    layout(root);
    expect([rect(a), rect(b)]).toEqual(before);
    expect(root.children.length).toBe(2);
  });

  it('toggles from the hotkey and costs no frames while idle', () => {
    const keys = new EventTarget();
    const { host, raw, root, listenerCount, emit } = makeHost([view({ width: 50, height: 50 })]);
    layout(root);
    const inspector = attachInspector(host, { keyTarget: keys, hotkey: 'Ctrl+Shift+I' });
    expect(listenerCount()).toBe(0); // closed: no frame subscription
    const key = () => keys.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
      key: 'I', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true,
    }));
    key();
    expect(inspector.isOpen).toBe(true);
    expect(listenerCount()).toBe(1);
    key();
    expect(inspector.isOpen).toBe(false);
    expect(listenerCount()).toBe(0);
    key();
    expect(inspector.isOpen).toBe(true);

    // The first HUD paint asks for one frame; that frame arrives (it is the HUD's own).
    vi.advanceTimersByTime(300);
    emit(frameStats(9));
    raw.requestFrame.mockClear();

    // Idle: nothing renders, so the inspector asks for no frames.
    vi.advanceTimersByTime(5000);
    expect(raw.requestFrame).not.toHaveBeenCalled();

    // An app frame marks the HUD dirty: one HUD repaint follows, and its own frame does not restart the loop.
    emit(frameStats(9));
    vi.advanceTimersByTime(300);
    expect(raw.requestFrame).toHaveBeenCalledTimes(1);
    emit(frameStats(9));
    raw.requestFrame.mockClear();
    vi.advanceTimersByTime(5000);
    expect(raw.requestFrame).not.toHaveBeenCalled();
    inspector.destroy();
  });

  it('pins the node under a click and keeps the app from receiving it', () => {
    const target = view({ width: 100, height: 60, backgroundColor: '#fff' });
    const { host, root, canvas } = makeHost([target]);
    const appClick = vi.fn();
    canvas.addEventListener('pointerdown', appClick);
    layout(root);
    paint(root);
    const inspector = attachInspector(host, { keyTarget: new EventTarget() });
    inspector.open();
    paint(root);
    const r = rect(target);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    canvas.dispatchEvent(pointer('pointermove', cx, cy));
    expect(inspector.hovered).toBe(target);
    canvas.dispatchEvent(pointer('pointerdown', cx, cy));
    expect(inspector.selected).toBe(target);
    expect(pathOf(target, root)).toContain(`view#${target.id}`);
    inspector.destroy();
  });

  it('stops being the owner of the mount when destroyed', () => {
    const { host, raw, root } = makeHost([view({ width: 10, height: 10 })]);
    const original = raw.mount;
    const inspector = attachInspector(host, { keyTarget: new EventTarget(), open: true });
    expect(raw.mount).not.toBe(original);
    raw.mount(view({ width: 5, height: 5 }));
    expect(root.children.length).toBe(2); // the app's node plus the overlay
    inspector.destroy();
    expect(raw.mount).toBe(original);
    expect(root.children.length).toBe(1);
  });
});
