import { describe, expect, it } from 'vitest';
import { view, text, resolveStyles, type NodeHost, type UINode } from '../src/core/node.js';
import { InputManager, UIEvent } from '../src/input/events.js';
import { computeLayout } from '../src/layout/flex.js';
import { buildDrawList, DrawList } from '../src/render/drawlist.js';
import { openOverlay, menu, contextMenu, isOverlayLayer } from '../src/widgets/overlay.js';
import { measurer } from './helpers.js';

const W = 800, H = 600;

/** A root wired to an InputManager, like App does (without a GPU). */
function setup(children: UINode[]) {
  const root = view({ padding: 20, alignItems: 'start', gap: 10 }, children);
  const input = new InputManager(() => root);
  const host: NodeHost = {
    invalidate() {}, measurer,
    focus: (n) => input.focus(n), detach: (n) => input.detach(n),
    get focusedNode() { return input.focused; },
  };
  root._host = host;
  const frame = () => {
    for (let i = 0; i < 4; i++) {
      resolveStyles(root);
      const ev = computeLayout(root, W, H, measurer);
      for (const n of ev.laidOut) n._emit(new UIEvent('layout', n));
      resolveStyles(root);
      if (!root._layoutDirty) break;
    }
    buildDrawList(root, new DrawList(), { width: W, height: H, dpr: 1, glyphs: measurer });
  };
  const key = (k: string, shiftKey = false) => { input.keyDown({ key: k, shiftKey }); frame(); };
  const press = (x: number, y: number, button = 0) => {
    input.pointerDown({ x, y, button });
    input.pointerUp({ x, y, button });
    frame();
  };
  return { root, input, frame, key, press };
}

const flush = () => new Promise<void>((r) => queueMicrotask(r));
const center = (n: UINode) => ({ x: n.abs.x + n.abs.width / 2, y: n.abs.y + n.abs.height / 2 });

describe('openOverlay', () => {
  it('places anchored content below the anchor and flips above when there is no room', () => {
    const anchor = view({ width: 100, height: 30 });
    const { root, frame } = setup([anchor]);
    frame();
    const pop = view({ width: 200, height: 80 });
    openOverlay(root, pop, { anchor });
    frame(); frame();
    expect(pop.abs.x).toBe(20);
    expect(pop.abs.y).toBe(20 + 30 + 6);

    const low = view({ width: 100, height: 30, margin: [520, 0, 0, 0] });
    const t = setup([low]);
    t.frame();
    const pop2 = view({ width: 200, height: 80 });
    openOverlay(t.root, pop2, { anchor: low });
    t.frame(); t.frame();
    expect(pop2.abs.y + 80).toBeLessThanOrEqual(low.abs.y); // flipped above
  });

  it('closes on an outside press but not on a press inside, nor on the press that opened it', async () => {
    const anchor = view({ width: 100, height: 30 });
    const { root, frame, press, input } = setup([anchor]);
    frame();
    let closed = 0;
    const inner = view({ width: 60, height: 20, backgroundColor: '#333' });
    const pop = view({ width: 200, height: 80, backgroundColor: '#222' }, [inner]);
    // Opened from a pointerdown handler, as a dropdown would be.
    anchor.on('pointerdown', () => { openOverlay(root, pop, { anchor, onClose: () => closed++ }); });
    input.pointerDown({ x: 30, y: 30 });
    input.pointerUp({ x: 30, y: 30 });
    await flush();
    frame(); frame();
    expect(root.contains(pop)).toBe(true);
    press(center(inner).x, center(inner).y);
    expect(closed).toBe(0);
    press(700, 500);
    expect(closed).toBe(1);
    expect(root.contains(pop)).toBe(false);
  });

  it('Escape closes only the topmost overlay', () => {
    const { root, frame, key } = setup([]);
    frame();
    const a = openOverlay(root, view({ width: 50, height: 50 }), { at: { x: 10, y: 10 } });
    const b = openOverlay(root, view({ width: 50, height: 50 }), { at: { x: 100, y: 10 } });
    frame();
    key('Escape');
    expect(b.isOpen).toBe(false);
    expect(a.isOpen).toBe(true);
    key('Escape');
    expect(a.isOpen).toBe(false);
  });

  it('a modal traps Tab, blocks presses underneath, and restores focus on close', async () => {
    let behind = 0;
    const opener = view({ width: 100, height: 30, backgroundColor: '#444' }, [], { tabIndex: 0, onClick: () => behind++ });
    const { root, frame, key, press, input } = setup([opener]);
    frame();
    input.focus(opener);
    const ok = view({ width: 80, height: 30, backgroundColor: '#555' }, [], { tabIndex: 0 });
    const cancel = view({ width: 80, height: 30, backgroundColor: '#555' }, [], { tabIndex: 0 });
    const dialog = view({ padding: 20, gap: 8, backgroundColor: '#222' }, [text('Delete?'), ok, cancel]);
    const m = openOverlay(root, dialog, { modal: true, label: 'Confirm' });
    frame();
    await flush();
    frame();
    expect(dialog.role).toBe('dialog');
    expect(input.focused).toBe(ok); // first focusable
    key('Tab'); expect(input.focused).toBe(cancel);
    key('Tab'); expect(input.focused).toBe(ok); // wrapped, never reached the opener
    key('Tab', true); expect(input.focused).toBe(cancel);
    const o = center(opener);
    // The backdrop swallows the press (and an outside press closes the modal).
    input.pointerDown({ x: o.x, y: o.y });
    input.pointerUp({ x: o.x, y: o.y });
    frame();
    expect(behind).toBe(0);
    expect(m.isOpen).toBe(false);
    expect(input.focused).toBe(opener);
    press(o.x, o.y);
    expect(behind).toBe(1);
  });

  it('App.mount-style replacement keeps overlay layers', () => {
    const { root, frame } = setup([view()]);
    frame();
    const o = openOverlay(root, view({ width: 10, height: 10 }), { at: { x: 0, y: 0 } });
    root.setChildren([view(), ...root.children.filter(isOverlayLayer)]);
    expect(root.contains(o.layer)).toBe(true);
  });
});

describe('menu', () => {
  it('moves with arrows, skips disabled items, chooses with Enter and closes', async () => {
    const { root, frame, key } = setup([]);
    frame();
    const chosen: string[] = [];
    const m = menu(root, [
      { label: 'Cut', onSelect: () => chosen.push('cut'), disabled: true },
      { label: 'Copy', onSelect: () => chosen.push('copy'), shortcut: '⌘C' },
      'separator',
      { label: 'Paste', onSelect: () => chosen.push('paste') },
    ], { at: { x: 50, y: 50 } });
    frame();
    await flush();
    frame();
    expect(m.content.role).toBe('menu');
    key('ArrowDown'); // Copy (Cut is disabled)
    key('ArrowDown'); // Paste
    key('ArrowDown'); // wraps to Copy
    key('Enter');
    expect(chosen).toEqual(['copy']);
    expect(m.isOpen).toBe(false);
  });

  it('contextMenu opens at the right-click point and a click on an item selects it', async () => {
    const target = view({ width: 300, height: 200, backgroundColor: '#123' });
    const { frame, input, press } = setup([target]);
    frame();
    let picked = '';
    contextMenu(target, [{ label: 'Rename', onSelect: () => (picked = 'rename') }]);
    input.pointerDown({ x: 100, y: 100, button: 2 });
    input.pointerUp({ x: 100, y: 100, button: 2 });
    await flush();
    frame(); frame();
    const layer = target.root().children.find(isOverlayLayer)!;
    const box = layer.children[0];
    expect(box.abs.x).toBe(100);
    expect(box.abs.y).toBe(100);
    const item = box.children[0];
    press(center(item).x, center(item).y);
    expect(picked).toBe('rename');
  });
});
