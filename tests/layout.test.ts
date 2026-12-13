import { describe, expect, it } from 'vitest';
import { text, view } from '../src/core/node.js';
import { layout, rect } from './helpers.js';

describe('flex layout', () => {
  it('stacks children in a column and stretches them across', () => {
    const a = view({ height: 50 });
    const b = view({ height: 30 });
    layout(view({ width: 200, padding: 10, gap: 5 }, [a, b]));
    expect(rect(a)).toEqual({ x: 10, y: 10, w: 180, h: 50 });
    expect(rect(b)).toEqual({ x: 10, y: 65, w: 180, h: 30 });
  });

  it('sizes an auto container to its content', () => {
    const root = view({ alignItems: 'start' }, [view({ padding: 4, gap: 2 }, [view({ width: 10, height: 10 }), view({ width: 20, height: 5 })])]);
    layout(root);
    const box = root.children[0];
    expect(rect(box)).toMatchObject({ w: 28, h: 25 });
  });

  it('distributes free space with flexGrow', () => {
    const a = view({ flexGrow: 1 });
    const b = view({ flexGrow: 3 });
    const c = view({ width: 40 });
    layout(view({ flexDirection: 'row', width: 440, height: 100 }, [a, b, c]));
    expect(rect(a)).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    expect(rect(b)).toEqual({ x: 100, y: 0, w: 300, h: 100 });
    expect(rect(c)).toEqual({ x: 400, y: 0, w: 40, h: 100 });
  });

  it('shrinks overflowing items in proportion to their size', () => {
    const a = view({ width: 200 });
    const b = view({ width: 100, flexShrink: 1 });
    const fixed = view({ width: 100, flexShrink: 0 });
    layout(view({ flexDirection: 'row', width: 300, height: 10 }, [a, b, fixed]));
    expect(a.layout.width).toBeCloseTo(133.333, 2);
    expect(b.layout.width).toBeCloseTo(66.667, 2);
    expect(fixed.layout.width).toBe(100);
  });

  it('justifies and aligns', () => {
    const a = view({ width: 20, height: 20 });
    const b = view({ width: 20, height: 40 });
    layout(view({ flexDirection: 'row', width: 100, height: 60, justifyContent: 'space-between', alignItems: 'center' }, [a, b]));
    expect(rect(a)).toEqual({ x: 0, y: 20, w: 20, h: 20 });
    expect(rect(b)).toEqual({ x: 80, y: 10, w: 20, h: 40 });

    const c = view({ width: 20, height: 20 });
    layout(view({ flexDirection: 'row', width: 100, height: 20, justifyContent: 'center' }, [c]));
    expect(c.layout.x).toBe(40);
  });

  it('supports percentages, margins and min/max', () => {
    const a = view({ width: '50%', height: 10, margin: [5, 0, 0, 10] });
    const b = view({ width: 50, height: 10, maxWidth: 30, alignSelf: 'end' });
    layout(view({ width: 400, height: 100 }, [a, b]));
    expect(rect(a)).toEqual({ x: 10, y: 5, w: 200, h: 10 });
    expect(b.layout.width).toBe(30);
    expect(b.layout.x).toBe(370);
  });

  it('wraps text to the width it is given and grows in height', () => {
    const t = text('aaaa bbbb cccc'); // 14 chars * 7px = 98px on one line
    layout(view({ width: 70 }, [t]));
    expect(t.textLines.map((l) => l.text)).toEqual(['aaaa bbbb', 'cccc']);
    expect(t.layout.height).toBe(36);
  });

  it('re-wraps text after a row shrinks it', () => {
    const t = text('aaaa bbbb cccc', { flexShrink: 1 });
    const side = view({ width: 40, flexShrink: 0 });
    const row = view({ flexDirection: 'row', width: 110, alignItems: 'start' }, [side, t]);
    layout(view({}, [row]));
    expect(t.layout.width).toBe(70);
    expect(t.textLines.length).toBe(2);
    expect(row.layout.height).toBe(36);
  });

  it('inherits text styles from ancestors', () => {
    const t = text('ab');
    layout(view({ fontSize: 20, alignItems: 'start' }, [view({}, [t])]));
    expect(t.layout.width).toBe(20); // 2 chars * 10px
    expect(t.layout.height).toBe(26);
  });

  it('positions absolute children against the padding box', () => {
    const badge = view({ position: 'absolute', right: 4, top: 4, width: 10, height: 10 });
    const fill = view({ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 });
    const card = view({ width: 100, height: 50, borderWidth: 2, padding: 8 }, [badge, fill]);
    layout(view({ alignItems: 'start' }, [card]));
    expect(rect(badge)).toEqual({ x: 84, y: 6, w: 10, h: 10 });
    expect(rect(fill)).toEqual({ x: 2, y: 2, w: 96, h: 46 });
  });

  it('skips display:none children', () => {
    const hidden = view({ height: 100, display: 'none' });
    const shown = view({ height: 10 });
    layout(view({}, [hidden, shown]));
    expect(shown.layout.y).toBe(0);
  });

  it('lets a scroll container hold more than it shows', () => {
    const rows = Array.from({ length: 20 }, () => view({ height: 30 }));
    const list = view({ height: 100, overflow: 'scroll' }, rows);
    layout(view({}, [list]));
    expect(list.layout.height).toBe(100);
    expect(rows[19].layout.y).toBe(570);
    expect(list.contentHeight).toBe(600);
    expect(list.maxScroll().y).toBe(500);
  });

  it('stays fast on a deep tree of stretched boxes', () => {
    let leaf = view({ height: 1 });
    for (let i = 0; i < 40; i++) leaf = view({ padding: 1 }, [leaf]);
    const t0 = performance.now();
    layout(view({}, [leaf]));
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe('flexBasis', () => {
  it('lets a long scroll list share space without squeezing its siblings', () => {
    const header = view({ height: 40 });
    const rows = Array.from({ length: 1000 }, () => view({ height: 20 }));
    const list = view({ flexGrow: 1, flexBasis: 0, overflow: 'scroll' }, rows);
    const footer = view({ height: 30 });
    layout(view({ height: 300 }, [header, list, footer]));
    expect(header.layout.height).toBe(40);
    expect(list.layout.height).toBe(230);
    expect(footer.layout.y).toBe(270);
    expect(list.contentHeight).toBe(20_000);
  });
});

describe('incremental layout', () => {
  it('re-lays out only what changed, and gets the same answer as a fresh layout', () => {
    const rows = Array.from({ length: 50 }, (_, i) => view({ height: 20 }, [text(`row ${i}`)]));
    const root = view({}, [view({ flexDirection: 'row' }, [text('title')]), view({ gap: 2, flexGrow: 1, flexBasis: 0, overflow: 'scroll' }, rows)]);
    layout(root);
    rows[3].setStyle({ height: 45 });
    layout(root);
    expect(rows[4].layout.y).toBe(4 * 22 + 25);
    expect(rows[49].layout.y).toBe(49 * 22 + 25);
  });

  it('picks up inherited style changes in clean descendants', () => {
    const t = text('abcd');
    const parent = view({ alignItems: 'start' }, [view({}, [t])]);
    layout(parent);
    expect(t.layout.width).toBe(28);
    parent.setStyle({ fontSize: 28 });
    layout(parent);
    expect(t.layout.width).toBe(56);
  });

  it('re-wraps when only the viewport changes', () => {
    const t = text('aaaa bbbb cccc');
    const root = view({}, [t]);
    layout(root, 200);
    expect(t.textLines.length).toBe(1);
    layout(root, 70);
    expect(t.textLines.length).toBe(2);
  });

  it('reflows after inserting and removing children', () => {
    const a = view({ height: 10 });
    const b = view({ height: 10 });
    const col = view({}, [a, b]);
    const root = view({}, [col]);
    layout(root);
    col.insertBefore(view({ height: 30 }), b);
    layout(root);
    expect(b.layout.y).toBe(40);
    a.remove();
    layout(root);
    expect(b.layout.y).toBe(30);
  });
});
