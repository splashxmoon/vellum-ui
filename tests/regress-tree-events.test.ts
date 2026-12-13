import { describe, expect, it } from 'vitest';
import { view, resolveStyles, type NodeHost, type UINode } from '../src/core/node.js';
import { InputManager, UIEvent } from '../src/input/events.js';
import { computeLayout } from '../src/layout/flex.js';
import { measurer, paint, layout } from './helpers.js';
import { textInput } from '../src/widgets/textInput.js';

function hosted(root: UINode) {
  const input = new InputManager(() => root);
  const host: NodeHost = { invalidate() {}, measurer, focus: (n) => input.focus(n), detach: (n) => input.detach(n) };
  root._host = host;
  return input;
}

describe('tree ops', () => {
  it('setChildren refuses to create a cycle (insertBefore does)', () => {
    const p = view();
    const a = view({}, [p]);
    expect(() => a.insertBefore(a, null)).toThrow();
    p.invalidate = () => {}; // avoid the infinite root() walk the cycle would cause
    let threw = false;
    try { p.setChildren([a]); } catch { threw = true; }
    const cyclic = p.children.includes(a) && a.contains(p);
    expect(threw || !cyclic).toBe(true);
  });
  it('setChildren with a duplicate node', () => {
    const p = view(), a = view();
    p.setChildren([a, a]);
    expect(p.children.length).toBe(1);
  });
  it('setChildren(parent.children) keeps the children', () => {
    const a = view(), b = view();
    const p = view({}, [a, b]);
    p.setChildren(p.children);
    expect(p.children.length).toBe(2);
  });
  it('insertBefore(x, x) is a no-op (DOM semantics)', () => {
    const a = view(), b = view(), c = view();
    const p = view({}, [a, b, c]);
    p.insertBefore(a, a);
    expect(p.children[0]).toBe(a);
  });
});

describe('events with mutation during dispatch', () => {
  it('pointerdown handler that removes the target leaves focus on a detached node', () => {
    const btn = view({ width: 100, height: 40 }, [], { tabIndex: 0 });
    const root = view({ alignItems: 'start' }, [btn]);
    const input = hosted(root);
    paint(root);
    btn.on('pointerdown', () => btn.remove());
    input.pointerDown({ x: 10, y: 10 });
    expect(root.contains(btn)).toBe(false);
    expect(input.focused).toBe(null);
    expect(btn.focused).toBe(false);
  });
  it('pointerenter handler replacing children leaves the old child stuck hovered', () => {
    const child = view({ width: 100, height: 40 }, [], { name: 'old', hover: { backgroundColor: '#f00' } });
    const card = view({ width: 200, height: 100 }, [child]);
    const root = view({ alignItems: 'start' }, [card]);
    const input = hosted(root);
    paint(root);
    card.on('pointerenter', () => card.setChildren([view({ width: 100, height: 40 })]));
    input.pointerMove({ x: 10, y: 10 });
    expect(root.contains(child)).toBe(false);
    expect(child.hovered).toBe(false);
  });
  it('scroll offset clamps when content shrinks', () => {
    const rows = Array.from({ length: 20 }, () => view({ height: 20, flexShrink: 0 }));
    const sc = view({ height: 100, overflow: 'scroll' }, rows);
    const root = view({}, [sc]);
    paint(root);
    sc.scrollTo(0, 300);
    expect(sc.scrollY).toBe(300);
    sc.setChildren(rows.slice(0, 6));
    paint(root);
    expect(sc.scrollY).toBe(20);
  });
  it('wheel chains from an inner scroller at its end to the outer', () => {
    const inner = view({ height: 100, overflow: 'scroll', flexShrink: 0 }, Array.from({ length: 10 }, () => view({ height: 20, flexShrink: 0 })));
    const outer = view({ height: 200, overflow: 'scroll' }, [inner, view({ height: 400, flexShrink: 0 })]);
    const root = view({}, [outer]);
    const input = hosted(root);
    paint(root);
    input.wheel({ x: 10, y: 10, deltaY: 150 });
    expect(inner.scrollY).toBe(100);
    expect(outer.scrollY).toBe(50);
  });
});

describe('textInput focusStyle', () => {
  it('blur restores the default border colour', () => {
    const t = textInput({ focusStyle: { borderColor: '#7c8cff' } });
    const root = view({ alignItems: 'start' }, [t.node]);
    const input = hosted(root);
    paint(root);
    const before = t.node.style.borderColor;
    input.focus(t.node);
    input.focus(null);
    expect(t.node.style.borderColor).toBe(before);
  });
});

describe('removal re-entrancy', () => {
  it('blur handler that edits the same parent during removeChild', () => {
    const b = view({ width: 10, height: 10 }, [], { name: 'b' });
    const a = view({ width: 10, height: 10 }, [], { name: 'a', tabIndex: 0 });
    const p = view({}, [b, a]);
    const root = view({}, [p]);
    const input = hosted(root);
    paint(root);
    input.focus(a);
    a.on('blur', () => p.removeChild(b)); // e.g. an inline editor committing on blur re-renders its list
    p.removeChild(a);
    expect(p.children.includes(a)).toBe(false);
    expect(p.children.every((c) => c.parent === p)).toBe(true);
  });
});
