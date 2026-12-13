import { describe, expect, it } from 'vitest';
import { text, view, UINode } from '../src/core/node.js';
import type { Style } from '../src/core/style.js';
import { computeLayout } from '../src/layout/flex.js';
import { resolveStyles } from '../src/core/node.js';
import { buildDrawList, DrawList, FLOATS_PER_INSTANCE } from '../src/render/drawlist.js';
import { hitTest } from '../src/input/events.js';
import { measurer } from './helpers.js';

const W = 400, H = 300;

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** Same frame as App.frame(): style, layout, paint. Returns the instances written. */
function frame(root: UINode): Float32Array {
  resolveStyles(root);
  computeLayout(root, W, H, measurer);
  const dl = new DrawList();
  buildDrawList(root, dl, { width: W, height: H, dpr: 1, glyphs: measurer });
  return dl.data.slice(0, dl.count * FLOATS_PER_INSTANCE);
}

/** A tree with the same own styles and text, built from scratch (no caches). */
function fresh(n: UINode): UINode {
  return n.kind === 'text' ? text(n.text, { ...n.style }) : view({ ...n.style }, n.children.map(fresh));
}

function flatten(n: UINode, out: UINode[] = []): UINode[] {
  out.push(n);
  for (const c of n.children) flatten(c, out);
  return out;
}

const KEYS: Partial<Style>[] = [
  { scale: 1.5 }, { scale: 0.5 }, { scaleX: 2 }, { scaleY: 0.4 }, { rotate: 30 }, { rotate: 0 }, { rotate: 90 },
  { transformOrigin: ['0%', '0%'] }, { transformOrigin: [10, 5] }, { translateX: 15 }, { translateY: -9 },
  { opacity: 0.5 }, { opacity: 1 }, { overflow: 'hidden' }, { overflow: 'scroll' }, { overflow: 'visible' },
  { padding: 6 }, { padding: 0 }, { width: 120 }, { width: 40 }, { height: 30 }, { height: 90 },
  { backgroundColor: '#345' }, { borderRadius: 8 }, { borderWidth: 2, borderColor: '#f00' }, { borderWidth: 0 },
  { shadowBlur: 10, shadowColor: '#000' }, { shadowBlur: 0 }, { backgroundGradient: { type: 'linear', from: '#f00', to: '#00f' } },
  { backgroundGradient: undefined }, { display: 'none' }, { display: 'flex' }, { flexGrow: 1 }, { margin: 4 },
];

describe('paint after random mutations equals a fresh paint (transforms, ink cache, clip)', () => {
  it('draw list and hit tests match a fresh build', () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
      const make = (depth: number): UINode => {
        if (depth > 3 || r() < 0.3) {
          return text(pick(['a', 'hello world', 'GPU accelerated ui', 'x y']), { fontSize: pick([12, 16]) });
        }
        const style: Style = {
          padding: pick([0, 4]), gap: pick([0, 3]), flexDirection: pick(['row', 'column'] as const),
          ...(r() < 0.5 ? KEYS[Math.floor(r() * KEYS.length)] : {}),
        };
        return view(style, Array.from({ length: 1 + Math.floor(r() * 3) }, () => make(depth + 1)));
      };
      const root = view({ width: W, height: H, overflow: 'hidden' }, [make(0), make(0)]);
      frame(root);
      for (let step = 0; step < 60; step++) {
        const nodes = flatten(root);
        const n = pick(nodes);
        const roll = r();
        if (roll < 0.6) {
          if (n.kind === 'view') n.setStyle(pick(KEYS));
        } else if (roll < 0.7) {
          if (n.kind === 'text') n.text = pick(['q', 'a longer piece of text here', 'wrap wrap wrap wrap wrap']);
        } else if (roll < 0.85) {
          if (n.kind === 'view' && n !== root) n.appendChild(view({ width: 30, height: 20, backgroundColor: '#0f0' }));
        } else if (n.parent) {
          n.parent.removeChild(n);
        }
        const got = frame(root);
        const want = frame(fresh(root));
        if (got.length !== want.length || got.some((v, i) => v !== want[i])) {
          failures.push(`seed ${seed} step ${step}: draw list differs (${got.length / FLOATS_PER_INSTANCE} vs ${want.length / FLOATS_PER_INSTANCE} instances)`);
          break;
        }
        // Hit testing: same answer (by tree order) on a sample of points.
        const f = fresh(root);
        frame(f);
        const order = (t: UINode) => flatten(t);
        const a = order(root), b = order(f);
        for (let k = 0; k < 25; k++) {
          const x = Math.floor(r() * W), y = Math.floor(r() * H);
          const ha = hitTest(root, x, y), hb = hitTest(f, x, y);
          const ia = ha ? a.indexOf(ha) : -1, ib = hb ? b.indexOf(hb) : -1;
          if (ia !== ib) {
            failures.push(`seed ${seed} step ${step}: hit at (${x},${y}) is node ${ia} incrementally but ${ib} fresh`);
            break;
          }
        }
        if (failures.length) break;
      }
      if (failures.length) break;
    }
    expect(failures).toEqual([]);
  }, 30_000);
});
