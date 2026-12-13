import { describe, expect, it } from 'vitest';
import { text, view } from '../src/core/node.js';
import { MODE_SOLID, MODE_TEXT } from '../src/render/drawlist.js';
import { paint } from './helpers.js';

describe('draw list', () => {
  it('emits one quad per visible box, in paint order, with premultiplied colours', () => {
    const list = paint(view({ backgroundColor: '#000000' }, [
      view({ height: 10, backgroundColor: 'rgba(255,0,0,0.5)', opacity: 0.5 }),
      view({ height: 10 }), // nothing to draw
    ]));
    expect(list.count).toBe(2);
    const red = list.instance(1);
    expect(red.mode).toBe(MODE_SOLID);
    expect(red.fill).toEqual([0.25, 0, 0, 0.25]);
    expect(red.rect).toEqual([0, 0, 800, 10]);
  });

  it('emits glyph quads for text, skipping spaces', () => {
    const list = paint(view({ alignItems: 'start' }, [text('a b', { color: '#fff' })]));
    const glyphs = Array.from({ length: list.count }, (_, i) => list.instance(i)).filter((q) => q.mode === MODE_TEXT);
    expect(glyphs.length).toBe(2);
    expect(glyphs[1].rect[0]).toBe(14); // pen advanced past "a" and " "
  });

  it('clips children of overflow containers and culls what is outside', () => {
    const rows = Array.from({ length: 100 }, () => view({ height: 20, backgroundColor: '#fff' }));
    const list = view({ height: 100, overflow: 'scroll' }, rows);
    const out = paint(view({}, [list]));
    // 5 rows fit in 100px; culling drops the other 95. Plus one scrollbar thumb.
    expect(out.count).toBe(6);
    expect(out.instance(0).clip).toEqual([0, 0, 800, 100]);
    expect(rows[50].painted).toBe(false);
  });

  it('applies scroll offsets at paint time without relayout', () => {
    const rows = Array.from({ length: 10 }, () => view({ height: 20, backgroundColor: '#fff' }));
    const list = view({ height: 40, overflow: 'scroll' }, rows);
    const root = view({}, [list]);
    paint(root);
    list.scrollTo(0, 50);
    const out = paint(root);
    expect(rows[2].abs.y).toBe(-10);
    expect(out.count).toBe(4); // rows 2, 3, 4 intersect [0, 40), plus the thumb
    list.scrollTo(0, 10_000);
    expect(list.scrollY).toBe(160);
  });

  it('draws a shadow beneath the box, and translate moves without relayout', () => {
    const card = view({ width: 50, height: 50, backgroundColor: '#fff', shadowColor: '#000', shadowBlur: 8, shadowOffsetY: 4, translateX: 10 });
    const out = paint(view({ alignItems: 'start' }, [card]));
    expect(out.count).toBe(2);
    expect(out.instance(0).softness).toBe(8);
    expect(out.instance(0).mode).toBe(3); // shadow, with the box cut out
    expect(out.instance(0).uv).toEqual([10, 0, 50, 50]);
    expect(out.instance(0).rect).toEqual([10, 4, 50, 50]);
    expect(out.instance(1).rect).toEqual([10, 0, 50, 50]);
    expect(card.layout.x).toBe(0);
  });

  it('keeps solid quads and glyphs in a single batch', () => {
    const out = paint(view({ backgroundColor: '#111' }, [
      view({ backgroundColor: '#222' }, [text('hi', { color: '#fff' })]),
      view({ height: 10, backgroundColor: '#333' }),
    ]));
    expect(out.batches.length).toBe(1);
    expect(out.batches[0].count).toBe(out.count);
  });

  it('skips invisible subtrees', () => {
    const child = view({ height: 10, backgroundColor: '#fff' });
    const out = paint(view({}, [view({ opacity: 0 }, [child])]));
    expect(out.count).toBe(0);
    expect(child.painted).toBe(false);
  });

  it('draws a scrollbar thumb sized and placed by the scroll position', () => {
    const rows = Array.from({ length: 10 }, () => view({ height: 100 }));
    const list = view({ height: 200, overflow: 'scroll' }, rows);
    const root = view({}, [list]);
    let out = paint(root);
    let thumb = out.instance(out.count - 1);
    expect(thumb.rect[2]).toBe(6);
    expect(thumb.rect[3]).toBe(40 - 6); // 200 * 200/1000, minus insets
    expect(thumb.rect[1]).toBe(3);
    list.scrollTo(0, 800);
    out = paint(root);
    thumb = out.instance(out.count - 1);
    expect(thumb.rect[1]).toBe(160 + 3);
    list.setStyle({ scrollbarWidth: 0 });
    expect(paint(root).count).toBe(0);
  });
});
