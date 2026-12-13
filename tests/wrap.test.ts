import { describe, expect, it } from 'vitest';
import { text, view, type UINode } from '../src/core/node.js';
import type { Style } from '../src/core/style.js';
import { layout, rect } from './helpers.js';

const boxes = (n: number, w: number, h: number, extra: Style = {}) => Array.from({ length: n }, () => view({ width: w, height: h, ...extra }));
const pos = (nodes: UINode[]) => nodes.map((n) => [n.layout.x, n.layout.y]);
/** Lays `c` out at the top-left of an 800x600 root that does not stretch it. */
const place = (c: UINode, width = 800) => layout(view({ alignItems: 'start' }, [c]), width, 600);

describe('flexWrap', () => {
  it('breaks a row of fixed-size items into lines', () => {
    const items = boxes(6, 30, 20);
    const c = view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, gap: 5, alignItems: 'start' }, items);
    place(c);
    // 30+5+30+5+30 = 100 fits exactly; the fourth item starts a new line.
    expect(pos(items)).toEqual([[0, 0], [35, 0], [70, 0], [0, 25], [35, 25], [70, 25]]);
    expect(rect(c)).toEqual({ x: 0, y: 0, w: 100, h: 45 });
  });

  it('keeps nowrap single-line and shrinks instead', () => {
    const items = boxes(4, 40, 20);
    const c = view({ flexDirection: 'row', width: 100, alignItems: 'start' }, items);
    place(c);
    expect(items.map((n) => n.layout.width)).toEqual([25, 25, 25, 25]);
    expect(c.layout.height).toBe(20);
  });

  it('stacks lines the other way with wrap-reverse', () => {
    const items = boxes(6, 30, 20);
    const auto = view({ flexDirection: 'row', flexWrap: 'wrap-reverse', width: 100, gap: 5, alignItems: 'start' }, items);
    place(auto);
    expect(pos(items)).toEqual([[0, 25], [35, 25], [70, 25], [0, 0], [35, 0], [70, 0]]);

    // With spare cross space, 'start' packs lines from the cross end (CSS flex-start).
    const items2 = boxes(6, 30, 20);
    place(view({ flexDirection: 'row', flexWrap: 'wrap-reverse', width: 100, height: 100, gap: 5, alignItems: 'start', alignContent: 'start' }, items2));
    expect(pos(items2).map(([, y]) => y)).toEqual([80, 80, 80, 55, 55, 55]);
  });

  it('keeps margins physical under wrap-reverse', () => {
    const a = view({ width: 60, height: 20, margin: [5, 0, 0, 0] });
    const b = view({ width: 60, height: 20 });
    const c = view({ flexDirection: 'row', flexWrap: 'wrap-reverse', width: 100, alignItems: 'start' }, [a, b]);
    place(c);
    expect(c.layout.height).toBe(45);
    expect(rect(a)).toEqual({ x: 0, y: 25, w: 60, h: 20 });
    expect(rect(b)).toEqual({ x: 0, y: 0, w: 60, h: 20 });
  });

  it('distributes lines with alignContent', () => {
    const ys = (alignContent: Style['alignContent']) => {
      const items = boxes(4, 40, 20);
      place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, height: 200, alignItems: 'start', alignContent }, items));
      return [items[0].layout.y, items[2].layout.y];
    };
    expect(ys('start')).toEqual([0, 20]);
    expect(ys('center')).toEqual([80, 100]);
    expect(ys('end')).toEqual([160, 180]);
    expect(ys('space-between')).toEqual([0, 180]);
    expect(ys('space-around')).toEqual([40, 140]);
    const [e0, e1] = ys('space-evenly');
    expect(e0).toBeCloseTo(160 / 3, 6);
    expect(e1).toBeCloseTo(20 + 320 / 3, 6);
    // Default 'stretch': each line grows by an equal share of the free space.
    expect(ys(undefined)).toEqual([0, 100]);
  });

  it('stretches items to their line, not to the container', () => {
    const a = view({ width: 40, height: 30 });
    const b = view({ width: 40 });
    const c = view({ width: 40 });
    const d = view({ width: 40, height: 10 });
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, alignContent: 'start' }, [a, b, c, d]));
    expect(rect(b)).toEqual({ x: 40, y: 0, w: 40, h: 30 });
    expect(rect(c)).toEqual({ x: 0, y: 30, w: 40, h: 10 });

    // alignContent: 'stretch' grows lines, so stretched items fill the extra too.
    const e = view({ width: 40 });
    const f = view({ width: 40, height: 10 });
    const g = view({ width: 40, height: 10 });
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, height: 100 }, [e, f, g]));
    expect(rect(e)).toEqual({ x: 0, y: 0, w: 40, h: 50 });
    expect(rect(g)).toEqual({ x: 0, y: 50, w: 40, h: 10 });
  });

  it('aligns items within their line', () => {
    const tall = view({ width: 40, height: 40 });
    const mid = view({ width: 40, height: 20, alignSelf: 'center' });
    const low = view({ width: 40, height: 10, alignSelf: 'end' });
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, alignItems: 'start' }, [tall, mid, low]));
    expect(rect(mid)).toEqual({ x: 40, y: 10, w: 40, h: 20 });
    expect(rect(low)).toEqual({ x: 0, y: 40, w: 40, h: 10 });
  });

  it('justifies each line on its own', () => {
    const items = boxes(3, 40, 10);
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, justifyContent: 'center', alignItems: 'start' }, items));
    expect(pos(items)).toEqual([[10, 0], [50, 0], [30, 10]]);
  });

  it('uses rowGap/columnGap over gap', () => {
    const a = boxes(4, 30, 20);
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, gap: 10, rowGap: 4, alignItems: 'start' }, a));
    // columnGap = gap = 10: 30+10+30+10+30 = 110 > 100, so two per line; lines 4 apart.
    expect(pos(a)).toEqual([[0, 0], [40, 0], [0, 24], [40, 24]]);

    const b = boxes(4, 30, 20);
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, gap: 10, columnGap: 5, alignItems: 'start' }, b));
    expect(pos(b)).toEqual([[0, 0], [35, 0], [70, 0], [0, 30]]);
  });

  it('uses the main-axis gap without wrapping', () => {
    const col = boxes(2, 10, 10);
    place(view({ gap: 2, rowGap: 7, columnGap: 50 }, col));
    expect(col[1].layout.y).toBe(17);
    const row = boxes(2, 10, 10);
    place(view({ flexDirection: 'row', gap: 2, rowGap: 50, columnGap: 7 }, row));
    expect(row[1].layout.x).toBe(17);
  });

  it('grows items within their own line', () => {
    const a = view({ width: 30, height: 20, flexGrow: 1 });
    const b = view({ width: 30, height: 20 });
    const c = view({ width: 30, height: 20 });
    const d = view({ width: 50, height: 20, flexGrow: 1 });
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, alignItems: 'start' }, [a, b, c, d]));
    expect(rect(a)).toEqual({ x: 0, y: 0, w: 40, h: 20 });
    expect(rect(b)).toEqual({ x: 40, y: 0, w: 30, h: 20 });
    expect(rect(c)).toEqual({ x: 70, y: 0, w: 30, h: 20 });
    expect(rect(d)).toEqual({ x: 0, y: 20, w: 100, h: 20 });
  });

  it('breaks by the basis clamped by min/max', () => {
    const a = view({ flexBasis: 80, maxWidth: 40, height: 10 });
    const b = view({ width: 50, height: 10 });
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, alignItems: 'start' }, [a, b]));
    expect(rect(a)).toEqual({ x: 0, y: 0, w: 40, h: 10 });
    expect(rect(b)).toEqual({ x: 40, y: 0, w: 50, h: 10 });
  });

  it('sizes an auto-height container to its lines', () => {
    const c = view({ flexDirection: 'row', flexWrap: 'wrap', width: 110, padding: 5, gap: 5, alignItems: 'start' }, boxes(6, 30, 20));
    const after = view({ height: 10 });
    layout(view({ alignItems: 'start' }, [c, after]));
    expect(c.layout.height).toBe(55);
    expect(after.layout.y).toBe(55);
  });

  it('gives an auto-width row the space it wraps in, and hugs a single line', () => {
    const multi = view({ flexDirection: 'row', flexWrap: 'wrap', gap: 5, alignItems: 'start' }, boxes(6, 30, 20));
    place(multi, 100);
    expect(rect(multi)).toEqual({ x: 0, y: 0, w: 100, h: 45 });
    const single = view({ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }, boxes(2, 30, 20));
    place(single, 100);
    expect(rect(single)).toEqual({ x: 0, y: 0, w: 65, h: 20 });
  });

  it('lets a wrapping scroll container scroll its lines', () => {
    const items = boxes(20, 50, 20);
    const list = view({ flexDirection: 'row', flexWrap: 'wrap', overflow: 'scroll', width: 100, height: 50, padding: [0, 0, 4, 0] }, items);
    place(list);
    expect(rect(list)).toEqual({ x: 0, y: 0, w: 100, h: 50 });
    expect(items[19].layout.y).toBe(180);
    expect(list.contentHeight).toBe(204);
    expect(list.contentWidth).toBe(100);
    expect(list.maxScroll()).toEqual({ x: 0, y: 154 });
  });

  it('wraps a column with a fixed height into columns, sized to fit', () => {
    const items = boxes(5, 20, 40);
    const c = view({ flexWrap: 'wrap', height: 100, columnGap: 10, alignItems: 'start' }, items);
    const next = view({ width: 5, height: 5 });
    layout(view({ flexDirection: 'row', alignItems: 'start' }, [c, next]));
    expect(pos(items)).toEqual([[0, 0], [0, 40], [30, 0], [30, 40], [60, 0]]);
    expect(rect(c)).toEqual({ x: 0, y: 0, w: 80, h: 100 });
    expect(next.layout.x).toBe(80);
  });

  it('does not wrap an auto-height column unless it has a maxHeight', () => {
    const a = boxes(5, 20, 40);
    place(view({ flexWrap: 'wrap' }, a));
    expect(a.map((n) => n.layout.x)).toEqual([0, 0, 0, 0, 0]);
    const b = boxes(5, 20, 40);
    const c = view({ flexWrap: 'wrap', maxHeight: 100 }, b);
    place(c);
    expect(pos(b)).toEqual([[0, 0], [0, 40], [20, 0], [20, 40], [40, 0]]);
    expect(rect(c)).toEqual({ x: 0, y: 0, w: 60, h: 100 });
  });

  it('wraps text items by their measured width', () => {
    const words = Array.from({ length: 5 }, () => text('aaaa')); // 28px each
    place(view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, gap: 4, alignItems: 'start' }, words));
    // gap applies between lines too: 18 + 4.
    expect(pos(words)).toEqual([[0, 0], [32, 0], [64, 0], [0, 22], [32, 22]]);

    const xx = text('xx');
    const long = text('aaaa bbbb cccc dddd'); // 133px: wraps inside its own line
    const yy = text('yy');
    const c = view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, alignItems: 'start' }, [xx, long, yy]);
    place(c);
    expect(rect(xx)).toEqual({ x: 0, y: 0, w: 14, h: 18 });
    expect(rect(long)).toEqual({ x: 0, y: 18, w: 98, h: 36 });
    expect(long.textLines.map((l) => l.text)).toEqual(['aaaa bbbb cccc', 'dddd']);
    expect(rect(yy)).toEqual({ x: 0, y: 54, w: 14, h: 18 });
    expect(c.layout.height).toBe(72);
  });

  it('re-lays out incrementally when wrapping is toggled', () => {
    const items = boxes(6, 30, 20);
    const c = view({ flexDirection: 'row', width: 100, alignItems: 'start', flexShrink: 0 }, items);
    const root = view({ alignItems: 'start' }, [c]);
    layout(root);
    expect(c.layout.height).toBe(20);
    c.setStyle({ flexWrap: 'wrap' });
    layout(root);
    expect(c.layout.height).toBe(40);
    expect(items[3].layout.y).toBe(20);
    c.setStyle({ rowGap: 6 });
    layout(root);
    expect(c.layout.height).toBe(46);
    c.setStyle({ flexWrap: 'nowrap' });
    layout(root);
    expect(c.layout.height).toBe(20);
  });
});

describe('aspectRatio', () => {
  it('derives height from a given width', () => {
    const a = view({ width: 100, aspectRatio: 2 });
    place(a);
    expect(rect(a)).toEqual({ x: 0, y: 0, w: 100, h: 50 });
  });

  it('derives width from a given height', () => {
    const a = view({ height: 30, aspectRatio: 2 });
    place(a);
    expect(rect(a)).toEqual({ x: 0, y: 0, w: 60, h: 30 });
  });

  it('clamps the derived side by its min/max', () => {
    const a = view({ width: 100, aspectRatio: 0.5, maxHeight: 150 });
    const b = view({ height: 10, aspectRatio: 2, minWidth: 50 });
    place(view({ alignItems: 'start' }, [a, b]));
    expect(rect(a)).toMatchObject({ w: 100, h: 150 });
    expect(rect(b)).toMatchObject({ w: 50, h: 10 });
  });

  it('derives from a stretched cross size', () => {
    const a = view({ aspectRatio: 4 });
    const b = view({ height: 10 });
    layout(view({ width: 200 }, [a, b]));
    expect(rect(a)).toEqual({ x: 0, y: 0, w: 200, h: 50 });
    expect(b.layout.y).toBe(50);
  });

  it('is not stretched when its main size is set', () => {
    const a = view({ width: 40, aspectRatio: 1 });
    place(view({ flexDirection: 'row', height: 100 }, [a]));
    expect(rect(a)).toEqual({ x: 0, y: 0, w: 40, h: 40 });
  });

  it('follows flexed main sizes (squares that share a row)', () => {
    const sq = Array.from({ length: 3 }, () => view({ flexGrow: 1, flexBasis: 0, aspectRatio: 1 }));
    const row = view({ flexDirection: 'row', width: 300 }, sq);
    place(row);
    expect(sq.map(rect)).toEqual([{ x: 0, y: 0, w: 100, h: 100 }, { x: 100, y: 0, w: 100, h: 100 }, { x: 200, y: 0, w: 100, h: 100 }]);
    expect(row.layout.height).toBe(100);
  });

  it('keeps its ratio in a wrapping container', () => {
    const tiles = Array.from({ length: 3 }, () => view({ width: 45, aspectRatio: 1.5 }));
    const c = view({ flexDirection: 'row', flexWrap: 'wrap', width: 100, gap: 10 }, tiles);
    place(c);
    expect(tiles.map(rect)).toEqual([{ x: 0, y: 0, w: 45, h: 30 }, { x: 55, y: 0, w: 45, h: 30 }, { x: 0, y: 40, w: 45, h: 30 }]);
    expect(c.layout.height).toBe(70);
  });

  it('applies to text boxes', () => {
    const t = text('ab', { width: 40, aspectRatio: 2 });
    place(t);
    expect(rect(t)).toEqual({ x: 0, y: 0, w: 40, h: 20 });
  });
});
