import { describe, expect, it } from 'vitest';
import { view, text, resolveStyles, type UINode } from '../src/core/node.js';
import { UIEvent } from '../src/input/events.js';
import { computeLayout } from '../src/layout/flex.js';
import { virtualList } from '../src/widgets/virtualList.js';
import { virtualGrid } from '../src/widgets/virtualGrid.js';
import { measurer, paint } from './helpers.js';

function frame(root: UINode) {
  for (let i = 0; i < 4; i++) {
    resolveStyles(root);
    const ev = computeLayout(root, 800, 600, measurer);
    for (const n of ev.resized) n._emit(new UIEvent('resize', n));
    for (const n of ev.laidOut) n._emit(new UIEvent('layout', n));
    if (!root._layoutDirty) break;
  }
  paint(root);
}

describe('virtualList', () => {
  it('shrinking count while scrolled to the end keeps rows bound in range and visible', () => {
    const bound: number[] = [];
    let items = Array.from({ length: 1000 }, (_, i) => i);
    const list = virtualList({ count: items.length, rowHeight: 20, style: { height: 200 },
      createRow: () => view({}, [text('')]), bindRow: (r, i) => { bound.push(i); (r.children[0]).text = String(items[i]); } });
    const root = view({}, [list.node]);
    frame(root);
    list.scrollToIndex(999); frame(root);
    expect(list.node.scrollY).toBe(1000 * 20 - 200);
    items = items.slice(0, 5); list.setCount(5); frame(root);
    expect(list.node.scrollY).toBe(0);
    const [f, l] = list.visibleRange();
    expect(f).toBe(0); expect(l).toBe(4);
    const shown = list.node.children.filter((c) => c.computed.display !== 'none' && list.indexOf(c) >= 0).map((c) => list.indexOf(c)).sort();
    expect(shown).toEqual([0, 1, 2, 3, 4]);
  });
  it('count 0 then grow', () => {
    const list = virtualList({ count: 0, rowHeight: 20, style: { height: 200 }, createRow: () => view(), bindRow: () => {} });
    const root = view({}, [list.node]);
    frame(root);
    list.scrollToIndex(50); frame(root);
    expect(list.visibleRange()).toEqual([0, -1]);
    list.setCount(100); list.scrollToIndex(500); frame(root);
    expect(list.node.scrollY).toBe(100 * 20 - 200);
  });
});

describe('virtualGrid', () => {
  it('shrinking rows while scrolled to the bottom', () => {
    const g = virtualGrid({ rows: 1000, columns: 3, rowHeight: 20, columnWidth: 50, style: { width: 150, height: 200 },
      createCell: () => view(), bindCell: () => {} });
    const root = view({ alignItems: 'start' }, [g.node]);
    frame(root);
    g.scrollToCell(999, 0); frame(root);
    g.setSize(3, 3); frame(root);
    expect(g.node.scrollY).toBe(0);
    expect(g.refreshCell(0, 0)).toBe(true);
    expect(g.refreshCell(2, 2)).toBe(true);
  });
});
