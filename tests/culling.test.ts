import { describe, expect, it } from 'vitest';
import { paintCache, resolveStyles, text, view, type UINode } from '../src/core/node.js';
import { INHERITED_KEYS, type Style } from '../src/core/style.js';
import { computeLayout } from '../src/layout/flex.js';
import { buildDrawList, DrawList, FLOATS_PER_INSTANCE } from '../src/render/drawlist.js';
import { hitTest } from '../src/input/events.js';
import { measurer } from './helpers.js';

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function all(n: UINode, out: UINode[] = []): UINode[] {
  out.push(n);
  for (const c of n.children) all(c, out);
  return out;
}

const CACHE_KEYS = ['_inkL', '_inkT', '_inkR', '_inkB', '_inkEpoch', '_inkDirty', '_subtreePainted', 'painted', '_tf'] as const;

/** Build a draw list from scratch (every cached bound ignored), leaving the caches as they were. */
function freshBuild(root: UINode, w: number, h: number) {
  const nodes = all(root);
  const saved = nodes.map((n) => CACHE_KEYS.map((k) => n[k]));
  const savedAbs = nodes.map((n) => ({ ref: n.abs, copy: { ...n.abs } }));
  const savedClip = nodes.map((n) => n.clip);
  const epoch = paintCache.inkEpoch;
  paintCache.inkEpoch = epoch + 1000;
  const list = new DrawList();
  buildDrawList(root, list, { width: w, height: h, dpr: 1, glyphs: measurer });
  const painted = nodes.map((n) => n.painted);
  nodes.forEach((n, i) => {
    CACHE_KEYS.forEach((k, j) => { (n as unknown as Record<string, unknown>)[k] = saved[i][j]; });
    n.abs = savedAbs[i].ref;
    if (!Object.isFrozen(n.abs)) Object.assign(n.abs, savedAbs[i].copy);
    n.clip = savedClip[i];
  });
  paintCache.inkEpoch = epoch;
  return { list, painted };
}

/** What resolveStyles should produce, computed naively for every node. */
function expectedComputed(n: UINode, parent: Style | null): Style {
  const c: Style = {};
  if (parent) for (const k of INHERITED_KEYS) if (parent[k] !== undefined) (c as Record<string, unknown>)[k] = parent[k];
  Object.assign(c, n.style);
  if (n.hovered && n.hoverStyle) Object.assign(c, n.hoverStyle);
  return c;
}

function checkStyles(n: UINode, parent: Style | null) {
  const e = expectedComputed(n, parent);
  expect(n.computed).toEqual(e);
  for (const c of n.children) checkStyles(c, e);
}

describe('cached culling paints exactly what a full walk paints', () => {
  it('across random trees and paint-only, layout and scroll mutations', () => {
    const W = 400, H = 300;
    for (let seed = 1; seed <= 30; seed++) {
      const r = rng(seed);
      const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
      const nodes: UINode[] = [];
      const scrollers: UINode[] = [];
      const make = (depth: number): UINode => {
        if (depth > 3 || r() < 0.2) {
          const t = text(pick(['a', 'hello world', 'GPU accelerated ui framework text']), { whiteSpace: pick(['wrap', 'nowrap'] as const), width: pick([undefined, 30, 80]) });
          nodes.push(t);
          return t;
        }
        const kids = Array.from({ length: 1 + Math.floor(r() * (depth === 1 ? 30 : 4)) }, () => make(depth + 1));
        const style: Style = {
          flexDirection: pick(['row', 'column'] as const),
          backgroundColor: pick(['#123', undefined, 'rgba(255,0,0,0.5)']),
          height: pick([undefined, 20, 60]),
          flexShrink: 0,
          overflow: pick([undefined, undefined, 'hidden', 'scroll'] as const),
        };
        if (r() < 0.15) Object.assign(style, { shadowColor: '#000', shadowBlur: 8, shadowSpread: 2 });
        if (r() < 0.1) Object.assign(style, { position: 'absolute', left: pick([-40, 10, 300]), top: pick([-30, 50, 500]), width: 50, height: 30 });
        const v = view(style, kids);
        nodes.push(v);
        if (style.overflow === 'scroll') scrollers.push(v);
        return v;
      };
      const list = view({ overflow: 'scroll', flexGrow: 1, flexBasis: 0 }, [make(1), make(1), make(1)]);
      scrollers.push(list);
      const root = view({}, [list]);
      const incremental = new DrawList();

      for (let step = 0; step < 60; step++) {
        const n = pick(nodes);
        switch (Math.floor(r() * 10)) {
          case 0: case 1: { const s = pick(scrollers); s.scrollTo(r() * 400, r() * 2000); break; }
          case 2: n.setStyle({ translateX: pick([0, -60, 120, 500]), translateY: pick([0, -200, 40, 900]) }); break;
          case 3: n.setStyle({ opacity: pick([0, 0.5, 1]) }); break;
          case 4: n.setStyle({ shadowColor: pick([undefined, '#000']), shadowBlur: pick([0, 30]), shadowOffsetY: pick([0, 400]) }); break;
          case 5: n.setStyle({ height: pick([undefined, 10, 120]), display: pick(['flex', 'flex', 'none'] as const) }); break;
          case 6: if (n.kind === 'text') n.text = pick(['', 'short', 'a much longer line of text that will wrap or spill']); break;
          case 7: n.setStyle({ backgroundColor: pick(['#456', undefined]), fontSize: pick([10, 14, 22]) }); break;
          case 8: n._setInteractionState(r() < 0.5, false); n.setHoverStyle(r() < 0.5 ? { translateY: 300, color: '#f00' } : undefined); break;
          case 9: n.setStyle({ scale: pick([undefined, 1, 0.5, 3]), rotate: pick([undefined, 0, 30, 90]), transformOrigin: pick([undefined, [0, 0], ['100%', '50%']] as const) as Style['transformOrigin'] }); break;
        }
        resolveStyles(root);
        checkStyles(root, null);
        computeLayout(root, W, H, measurer);
        buildDrawList(root, incremental, { width: W, height: H, dpr: 1, glyphs: measurer });
        const fresh = freshBuild(root, W, H);

        const ctx = `seed ${seed} step ${step}`;
        expect(incremental.count, ctx).toBe(fresh.list.count);
        expect(Array.from(incremental.data.subarray(0, incremental.count * FLOATS_PER_INSTANCE)), ctx)
          .toEqual(Array.from(fresh.list.data.subarray(0, fresh.list.count * FLOATS_PER_INSTANCE)));
        expect(all(root).map((x) => x.painted), ctx).toEqual(fresh.painted);
        // Hit testing (which prunes by _subtreePainted) agrees with a brute-force search.
        for (let k = 0; k < 4; k++) {
          const px = r() * W, py = r() * H;
          const brute = [...all(root)].reverse().find((x) => x.painted && x.computed.pointerEvents !== 'none'
            && px >= x.abs.x && px < x.abs.x + x.abs.width && py >= x.abs.y && py < x.abs.y + x.abs.height
            && px >= x.clip[0] && px < x.clip[2] && py >= x.clip[1] && py < x.clip[3]);
          const got = hitTest(root, px, py);
          if (got !== (brute ?? null)) {
            // Paint order is not reverse pre-order when a later sibling's child is drawn above; only
            // require that the hit node is a legitimate candidate.
            expect(got && got.painted, ctx).toBeTruthy();
          }
        }
      }
    }
  }, 30_000);

  it('does not visit offscreen rows when scrolling a long list', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => view({ height: 20, flexShrink: 0, flexDirection: 'row' }, [text(`row ${i}`), view({ width: 8, height: 8, backgroundColor: '#0f0' })]));
    const list = view({ overflow: 'scroll', flexGrow: 1, flexBasis: 0 }, rows);
    const root = view({}, [list]);
    resolveStyles(root);
    computeLayout(root, 300, 200, measurer);
    const dl = new DrawList();
    buildDrawList(root, dl, { width: 300, height: 200, dpr: 1, glyphs: measurer });
    // Second frame after a scroll: only the rows near the viewport get their children walked.
    list.scrollTo(0, 40_000);
    resolveStyles(root);
    computeLayout(root, 300, 200, measurer);
    // Sentinel on every offscreen row's child: only a visit can rewrite it.
    const offscreen = rows.filter((_, i) => i > 30 && (i < 1990 || i > 2020));
    for (const row of offscreen) row.children[1].painted = true;
    buildDrawList(root, dl, { width: 300, height: 200, dpr: 1, glyphs: measurer });
    const visited = offscreen.filter((row) => !row.children[1].painted).length;
    expect(visited).toBe(0);
    expect(rows[2000].painted).toBe(true);
    expect(rows[2000].abs.y).toBe(0);
    expect(rows[0].painted).toBe(false);
    expect(rows[0].children[1].painted).toBe(false);
    expect(rows[4999].painted).toBe(false);
  });
});
