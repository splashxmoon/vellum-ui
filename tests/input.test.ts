import { describe, expect, it, vi } from 'vitest';
import { view, type UINode } from '../src/core/node.js';
import { focusOrder, hitTest, InputManager } from '../src/input/events.js';
import { paint } from './helpers.js';

function scene() {
  const button = view({ width: 100, height: 40, backgroundColor: '#00f', cursor: 'pointer' }, [], {
    name: 'button',
    hover: { backgroundColor: '#33f' },
  });
  const label = view({ width: 50, height: 20, pointerEvents: 'none' }, [], { name: 'label' });
  button.appendChild(label);
  const overlay = view({ position: 'absolute', left: 0, top: 0, width: 30, height: 30 }, [], { name: 'overlay' });
  const root = view({ alignItems: 'start', padding: 10 }, [button, overlay]);
  paint(root);
  return { root, button, label, overlay };
}

describe('hit testing', () => {
  it('finds the topmost node and honours pointerEvents: none', () => {
    const { root, button, overlay } = scene();
    expect(hitTest(root, 50, 30)).toBe(button);
    expect(hitTest(root, 15, 15)).toBe(overlay); // drawn later, so on top
    expect(hitTest(root, 20, 35)?.name).toBe('button'); // label is pointer-transparent
    expect(hitTest(root, 500, 500)).toBe(root);
  });

  it('does not hit content scrolled out of its container', () => {
    const rows = Array.from({ length: 10 }, (_, i) => view({ height: 20 }, [], { name: `row${i}` }));
    const list = view({ height: 40, overflow: 'scroll' }, rows);
    const root = view({}, [list, view({ height: 100 }, [], { name: 'below' })]);
    paint(root);
    expect(hitTest(root, 5, 45)?.name).toBe('below');
  });
});

describe('InputManager', () => {
  it('bubbles clicks, tracks hover and cursor', () => {
    const { root, button } = scene();
    const input = new InputManager(() => root);
    const clicks: string[] = [];
    button.on('click', (e) => clicks.push(`button:${e.target.name}:${e.localX}`));
    root.on('click', () => clicks.push('root'));

    input.pointerMove({ x: 50, y: 30 });
    expect(button.hovered).toBe(true);
    expect(root.hovered).toBe(true);
    expect(input.cursor).toBe('pointer');
    expect(button.computed.backgroundColor).toBe('#00f'); // resolved on next frame

    input.pointerDown({ x: 50, y: 30 });
    expect(button.pressed).toBe(true);
    input.pointerUp({ x: 52, y: 30 });
    expect(button.pressed).toBe(false);
    expect(clicks).toEqual(['button:button:42', 'root']);

    input.pointerMove({ x: 500, y: 500 });
    expect(button.hovered).toBe(false);
    expect(input.cursor).toBe('default');
  });

  it('stopPropagation keeps the event from ancestors', () => {
    const { root, button } = scene();
    const input = new InputManager(() => root);
    const rootClick = vi.fn();
    button.on('click', (e) => e.stopPropagation());
    root.on('click', rootClick);
    input.pointerDown({ x: 50, y: 30 });
    input.pointerUp({ x: 50, y: 30 });
    expect(rootClick).not.toHaveBeenCalled();
  });

  it('fires enter/leave once per node', () => {
    const { root, button } = scene();
    const input = new InputManager(() => root);
    const log: string[] = [];
    button.on('pointerenter', () => log.push('enter'));
    button.on('pointerleave', () => log.push('leave'));
    input.pointerMove({ x: 50, y: 30 });
    input.pointerMove({ x: 60, y: 30 });
    input.pointerLeave({ x: -1, y: -1 });
    expect(log).toEqual(['enter', 'leave']);
  });

  it('wheel scrolls the nearest scroll container and chains when it hits the end', () => {
    const inner = view({ height: 50, overflow: 'scroll' }, Array.from({ length: 5 }, () => view({ height: 20 })));
    const outer = view({ height: 100, overflow: 'scroll' }, [inner, view({ height: 300 })]);
    const root: UINode = view({}, [outer]);
    paint(root);
    const input = new InputManager(() => root);
    input.wheel({ x: 10, y: 10, deltaY: 30 });
    expect(inner.scrollY).toBe(30);
    expect(outer.scrollY).toBe(0);
    input.wheel({ x: 10, y: 10, deltaY: 40 }); // inner can take 20 more, outer gets the rest
    expect(inner.scrollY).toBe(50);
    expect(outer.scrollY).toBe(20);
  });

  it('drags a scrollbar thumb and pages on a track click', () => {
    const list = view({ height: 200, overflow: 'scroll' }, Array.from({ length: 10 }, () => view({ height: 100 })));
    const root = view({}, [list]);
    paint(root, 400, 600);
    const input = new InputManager(() => root);
    // Thumb is 40px tall at the top; drag it down 80px of its 160px travel => half way.
    input.pointerDown({ x: 395, y: 10 });
    input.pointerMove({ x: 395, y: 90 });
    expect(list.scrollY).toBe(400);
    input.pointerUp({ x: 395, y: 90 });
    // A click low on the track jumps there.
    paint(root, 400, 600);
    input.pointerDown({ x: 395, y: 190 });
    input.pointerUp({ x: 395, y: 190 });
    expect(list.scrollY).toBe(800);
  });
});

describe('keyboard and focus', () => {
  function form() {
    const log: string[] = [];
    const a = view({ height: 20 }, [], { name: 'a', tabIndex: 0, onClick: () => log.push('a:click') });
    const hidden = view({ height: 20, display: 'none' }, [], { name: 'hidden', tabIndex: 0 });
    const b = view({ height: 20 }, [], { name: 'b', tabIndex: 0, focus: { borderWidth: 2 } });
    const c = view({ height: 20 }, [], { name: 'c', tabIndex: -1 });
    const root = view({}, [a, hidden, b, c]);
    paint(root);
    return { root, a, b, c, log, input: new InputManager(() => root) };
  }

  it('tabs through focusable nodes in tree order, skipping hidden and tabIndex -1', () => {
    const { root, a, b, input } = form();
    expect(focusOrder(root).map((n) => n.name)).toEqual(['a', 'b']);
    expect(input.keyDown({ key: 'Tab' })).toBe(true);
    expect(input.focused).toBe(a);
    input.keyDown({ key: 'Tab' });
    expect(input.focused).toBe(b);
    expect(b.focusVisible).toBe(true);
    input.keyDown({ key: 'Tab' });
    expect(input.focused).toBe(a);
    input.keyDown({ key: 'Tab', shiftKey: true });
    expect(input.focused).toBe(b);
  });

  it('focuses on click (without the focus ring) and activates with Enter', () => {
    const { a, c, log, input } = form();
    input.pointerDown({ x: 5, y: 45 });
    expect(input.focused).toBe(c);
    expect(c.focusVisible).toBe(false);
    a.focus(); // not mounted on a host: no-op
    input.focus(a);
    input.keyDown({ key: 'Enter' });
    expect(log).toEqual(['a:click']);
    input.keyDown({ key: 'Escape' });
    expect(input.focused).toBe(null);
  });

  it('sends keys to the focused node, bubbling, and lets handlers claim them', () => {
    const { root, b, input } = form();
    const seen: string[] = [];
    root.on('keydown', (e) => { seen.push(`${e.target.name}:${e.key}`); if (e.key === 'x') e.preventDefault(); });
    input.focus(b);
    expect(input.keyDown({ key: 'x' })).toBe(true);
    expect(input.keyDown({ key: 'y' })).toBe(false);
    expect(seen).toEqual(['b:x', 'b:y']);
  });

  it('scrolls with the keyboard and brings tabbed-to nodes into view', () => {
    const items = Array.from({ length: 20 }, (_, i) => view({ height: 50 }, [], { name: `i${i}`, tabIndex: 0 }));
    const list = view({ height: 200, overflow: 'scroll' }, items);
    const root = view({}, [list]);
    paint(root);
    const input = new InputManager(() => root);
    input.focus(items[0]);
    input.keyDown({ key: 'PageDown' });
    expect(list.scrollY).toBe(160);
    input.keyDown({ key: 'Home' });
    expect(list.scrollY).toBe(0);
    for (let i = 0; i < 10; i++) input.keyDown({ key: 'Tab' });
    expect(input.focused?.name).toBe('i10');
    expect(list.scrollY).toBe(10 * 50 + 50 + 8 - 200);
  });
});
