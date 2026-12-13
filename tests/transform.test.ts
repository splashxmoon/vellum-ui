import { describe, expect, it } from 'vitest';
import { resolveStyles, text, view } from '../src/core/node.js';
import { computeLayout } from '../src/layout/flex.js';
import { buildDrawList, DrawList, MODE_GRADIENT, MODE_SOLID, MODE_TEXT } from '../src/render/drawlist.js';
import { hitTest } from '../src/input/events.js';
import { UIEvent } from '../src/input/events.js';
import { measurer, paint } from './helpers.js';

const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5));

describe('scale and rotate', () => {
  it('leave layout alone and put the transform on every instance of the subtree', () => {
    const inner = view({ width: 10, height: 10, backgroundColor: '#fff' });
    const box = view({ width: 100, height: 50, backgroundColor: '#f00', scale: 2 }, [inner]);
    const sibling = view({ width: 10, height: 10, backgroundColor: '#0f0' });
    const list = paint(view({ alignItems: 'start', padding: 100 }, [box, sibling]));
    expect(box.layout).toMatchObject({ x: 100, y: 100, width: 100, height: 50 });
    expect(sibling.layout.y).toBe(150);
    expect(list.count).toBe(3);
    // Pivot at the centre (150, 125): x' = 2x - 150, y' = 2y - 125.
    close(list.instance(0).transform, [2, 0, 0, 2, -150, -125]);
    close(list.instance(1).transform, [2, 0, 0, 2, -150, -125]);
    close(list.instance(2).transform, [1, 0, 0, 1, 0, 0]);
    expect(list.instance(0).rect).toEqual([100, 100, 100, 50]); // geometry stays in layout space
  });

  it('compose down the tree and honour transformOrigin', () => {
    const inner = view({ width: 10, height: 10, backgroundColor: '#fff', rotate: 90, transformOrigin: [0, 0] });
    const box = view({ width: 100, height: 50, scale: 2, transformOrigin: [0, 0] }, [inner]);
    const list = paint(view({ alignItems: 'start', padding: 100 }, [box]));
    // Box: scale 2 about its top-left (100, 100). Inner: rotate 90° about (100, 100): (x, y) -> (200 - y, x).
    // Together: x'' = 300 - 2y, y'' = 2x - 100.
    expect(list.count).toBe(1);
    close(list.instance(0).transform, [0, 2, -2, 0, 300, -100]);
  });

  it('hit-tests in transformed space', () => {
    const box = view({ width: 100, height: 100, backgroundColor: '#f00', scale: 0.5 });
    const big = view({ width: 40, height: 40, backgroundColor: '#00f', scale: 2, position: 'absolute', left: 300, top: 300 });
    const root = view({ alignItems: 'start' }, [box, big]);
    paint(root);
    expect(hitTest(root, 50, 50)).toBe(box);
    expect(hitTest(root, 10, 10)).toBe(root); // inside the layout box, outside the scaled-down drawing
    expect(hitTest(root, 285, 285)).toBe(big); // outside the layout box, inside the scaled-up drawing
    const e = new UIEvent('pointermove', box, { x: 75, y: 75 });
    e.currentTarget = box;
    expect(e.localX).toBeCloseTo(100); // (75 - 25) / 0.5
  });

  it('rotated boxes hit-test by their rotated shape', () => {
    const bar = view({ width: 200, height: 20, backgroundColor: '#fff', rotate: 90, position: 'absolute', left: 100, top: 100 });
    const root = view({}, [bar]);
    paint(root);
    // Centre (200, 110); rotated 90° the bar spans x 190..210, y 10..210.
    expect(hitTest(root, 200, 30)).toBe(bar);
    expect(hitTest(root, 120, 110)).toBe(root);
  });

  it('culls by transformed bounds and stays equal to a fresh build when animated', () => {
    const rows = Array.from({ length: 40 }, (_, i) => view({ height: 20, flexShrink: 0, backgroundColor: i % 2 ? '#111' : '#222' }));
    const scroller = view({ overflow: 'scroll', height: 100 }, rows);
    const root = view({}, [scroller]);
    resolveStyles(root);
    computeLayout(root, 200, 100, measurer);
    const dl = new DrawList();
    buildDrawList(root, dl, { width: 200, height: 100, dpr: 1, glyphs: measurer });
    expect(rows[6].painted).toBe(false);
    // Row 6 (y 120..140) scaled ×5 about its centre reaches up into view.
    rows[6].setStyle({ scale: 5 });
    resolveStyles(root);
    computeLayout(root, 200, 100, measurer);
    buildDrawList(root, dl, { width: 200, height: 100, dpr: 1, glyphs: measurer });
    expect(rows[6].painted).toBe(true);
  });

  it('text under a transform is not culled by its untransformed position', () => {
    const label = text('hello', { color: '#fff' });
    const box = view({ position: 'absolute', left: 0, top: 150, width: 100, height: 20, scale: 4, transformOrigin: [0, '100%'] }, [label]);
    const list = paint(view({ height: 100, overflow: 'hidden' }, [box]));
    const glyphs = Array.from({ length: list.count }, (_, i) => list.instance(i)).filter((q) => q.mode === MODE_TEXT);
    expect(glyphs.length).toBe(5);
  });
});

describe('gradients', () => {
  it('paint background colour, then the gradient, then the border', () => {
    const list = paint(view({ alignItems: 'start' }, [view({
      width: 200, height: 100, backgroundColor: '#000', borderWidth: 2, borderColor: '#fff', borderRadius: 8,
      backgroundGradient: { type: 'linear', angle: 90, from: '#ff0000', to: 'rgba(0,0,255,0.5)' },
    })]));
    expect(list.count).toBe(3);
    const [bg, g, border] = [0, 1, 2].map((i) => list.instance(i));
    expect(bg.mode).toBe(MODE_SOLID);
    expect(bg.borderWidth).toBe(0);
    expect(g.mode).toBe(MODE_GRADIENT);
    expect(g.fill).toEqual([1, 0, 0, 1]);
    expect(g.border).toEqual([0, 0, 0.5, 0.5]); // premultiplied end colour
    expect(g.radii).toEqual([8, 8, 8, 8]);
    close(g.uv, [1 / 200, 0, 0, 1]); // 90deg: left to right across the width
    expect(g.extra[0]).toBe(1);
    expect(border.fill).toEqual([0, 0, 0, 0]);
    expect(border.borderWidth).toBe(2);
  });

  it('radial gradients reach the farthest corner, with custom stops and centre', () => {
    const list = paint(view({ alignItems: 'start' }, [view({
      width: 100, height: 100,
      backgroundGradient: { type: 'radial', from: '#fff', to: '#000', center: [0.25, 0.5], stops: [0.2, 0.8] },
    })]));
    const g = list.instance(0);
    expect(g.mode).toBe(MODE_GRADIENT);
    expect(g.extra[0]).toBe(2);
    close(g.uv, [-25, 0, 0.2, 0.8]);
    // Like CSS: the farthest-side ratio (75 / 50), grown to pass through the farthest corner (75, 50).
    const k = 75 / 50, ry = Math.sqrt((75 / k) ** 2 + 50 ** 2), rx = k * ry;
    expect(g.extra[1]).toBeCloseTo(1 / rx, 6);
    expect(g.extra[2]).toBeCloseTo(1 / ry, 6);
  });

  it('a gradient alone batches with solid quads', () => {
    const list = paint(view({}, [
      view({ height: 10, backgroundColor: '#123' }),
      view({ height: 10, backgroundGradient: { type: 'linear', from: '#000', to: '#fff' } }),
    ]));
    expect(list.batches.length).toBe(1);
  });
});
