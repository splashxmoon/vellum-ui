import { describe, expect, it } from 'vitest';
import { text, view, type UINode } from '../src/core/node.js';
import type { Style } from '../src/core/style.js';
import { layout } from './helpers.js';

/** Deterministic PRNG so failures reproduce. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** Deep copy of a subtree's styles/text, so it can be laid out from scratch. */
function clone(n: UINode): UINode {
  const style = { ...n.style, ...(n.hovered && n.hoverStyle ? n.hoverStyle : {}) };
  const c = n.kind === 'text' ? text(n.text, style) : view(style, n.children.map(clone));
  return c;
}

/** Layout of everything that can be seen; hidden subtrees have no meaningful layout. */
function snapshot(n: UINode): unknown {
  if (n.computed.display === 'none') return 'hidden';
  return [n.layout.x, n.layout.y, n.layout.width, n.layout.height, n.textLines.map((l) => l.text).join('|'), n.children.map(snapshot)];
}

describe('incremental layout equals a fresh layout', () => {
  it('after hundreds of random mutations', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed);
      const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
      const nodes: UINode[] = [];
      const make = (depth: number): UINode => {
        if (depth > 3 || r() < 0.25) {
          const t = text(pick(['a', 'hello world', 'GPU accelerated ui', 'x y z w v u t s']), { fontSize: pick([12, 14, 20]) });
          nodes.push(t);
          return t;
        }
        const v = view(randomStyle(), Array.from({ length: 1 + Math.floor(r() * 4) }, () => make(depth + 1)));
        nodes.push(v);
        return v;
      };
      const randomStyle = (): Style => ({
        flexDirection: pick(['row', 'column'] as const),
        padding: pick([0, 4, 10]),
        gap: pick([0, 3]),
        alignItems: pick(['start', 'center', 'stretch', 'end'] as const),
        justifyContent: pick(['start', 'center', 'space-between'] as const),
        ...(r() < 0.3 ? { width: pick([80, 150, '50%'] as const) } : {}),
        ...(r() < 0.2 ? { flexGrow: 1 } : {}),
        ...(r() < 0.35 ? { flexWrap: pick(['wrap', 'wrap-reverse', 'nowrap'] as const) } : {}),
        ...(r() < 0.25 ? { alignContent: pick(['start', 'center', 'end', 'stretch', 'space-between', 'space-around', 'space-evenly'] as const) } : {}),
        ...(r() < 0.2 ? { rowGap: pick([0, 2, 7]) } : {}),
        ...(r() < 0.2 ? { columnGap: pick([0, 5]) } : {}),
        ...(r() < 0.15 ? { aspectRatio: pick([0.5, 1, 2.5]) } : {}),
        ...(r() < 0.1 ? { height: pick([40, 120]) } : {}),
        ...(r() < 0.1 ? { maxHeight: 90, flexBasis: pick([0, 30, 'auto'] as const) } : {}),
      });
      const root = view({ alignItems: 'start' }, [make(0)]);
      nodes.push(root);
      const vw = () => pick([300, 500, 800]);
      let width = 800;
      layout(root, width, 600);

      for (let step = 0; step < 120; step++) {
        const n = pick(nodes);
        const op = r();
        if (op < 0.3) n.setStyle(randomStyle());
        else if (op < 0.45 && n.kind === 'text') n.text = pick(['b', 'longer text that wraps around', '']);
        else if (op < 0.55) n.setStyle({ fontSize: pick([10, 14, 24]) });
        else if (op < 0.62) n.setStyle({ display: pick(['none', 'flex'] as const) });
        else if (op < 0.7 && n.kind === 'view' && n.children.length > 1) n.removeChild(pick(n.children));
        else if (op < 0.8 && n.kind === 'view') { const t = text('new'); nodes.push(t); n.appendChild(t); }
        else if (op < 0.85) width = vw();
        else if (op < 0.92) n.setHoverStyle(r() < 0.5 ? { padding: pick([0, 8]) } : { flexWrap: pick(['wrap', 'nowrap'] as const), rowGap: pick([0, 4]) });
        else n._setInteractionState(!n.hovered, false);

        if (r() < 0.6) {
          layout(root, width, 600);
          const fresh = clone(root);
          layout(fresh, width, 600);
          const diff = firstDiff(root, fresh, 'root');
          if (diff) console.log(`seed ${seed} step ${step} op ${op.toFixed(3)} ->`, diff);
          expect(snapshot(root), `seed ${seed} step ${step}`).toEqual(snapshot(fresh));
        }
      }
    }
  }, 30_000);
});

function firstDiff(a: UINode, b: UINode, path: string): string | null {
  if (a.computed.display === 'none') return null;
  const la = [a.layout.x, a.layout.y, a.layout.width, a.layout.height], lb = [b.layout.x, b.layout.y, b.layout.width, b.layout.height];
  const ta = a.textLines.map((l) => l.text).join('|'), tb = b.textLines.map((l) => l.text).join('|');
  for (let i = 0; i < a.children.length; i++) {
    const d = firstDiff(a.children[i], b.children[i], `${path}/${i}`);
    if (d) return d;
  }
  if (la.join() !== lb.join() || ta !== tb) {
    return `${path} ${a.kind} incr=${la.join(',')} [${ta}] fresh=${lb.join(',')} [${tb}] style=${JSON.stringify(a.style)} hovered=${a.hovered} hover=${JSON.stringify(a.hoverStyle)} computed=${JSON.stringify(a.computed)} parentComputed=${JSON.stringify(a.parent?.computed)}`;
  }
  return null;
}
