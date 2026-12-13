// From the independent review of the v0.2 work (transforms, gradients, selection, memory).
import { describe, expect, it } from 'vitest';
import { text, view, UINode, resolveStyles } from '../src/core/node.js';
import { computeLayout } from '../src/layout/flex.js';
import { buildDrawList, DrawList } from '../src/render/drawlist.js';
import { TextSelection } from '../src/text/selection.js';
import { Animator } from '../src/anim/animator.js';
import { layout, measurer } from './helpers.js';

function drawAt(root: UINode, w = 800, h = 600): DrawList {
  resolveStyles(root);
  computeLayout(root, w, h, measurer);
  const dl = new DrawList();
  buildDrawList(root, dl, { width: w, height: h, dpr: 1, glyphs: measurer });
  return dl;
}

describe('radial gradient', () => {
  // CSS: `ellipse farthest-corner` keeps the aspect ratio that `farthest-side` would give.
  it('keeps the farthest-side aspect ratio for ellipse farthest-corner', () => {
    const n = view({ width: 200, height: 100, backgroundGradient: { type: 'radial', from: '#fff', to: '#000', center: [0.25, 0.5] } });
    const dl = drawAt(n);
    const inst = dl.instance(dl.count - 1);
    expect((1 / inst.extra[1]) / (1 / inst.extra[2])).toBeCloseTo(3, 3);
  });
});

describe('selectWord', () => {
  it('treats astral letters as part of the word', () => {
    const t = text('x a\u{1D400}b y', { userSelect: 'text' });
    const root = view({ width: 300, height: 100 }, [t]);
    layout(root, 300, 100);
    const sel = new TextSelection(() => root, () => measurer);
    for (const i of [2, 3, 4, 5]) { // on "a", on each half of the surrogate pair, on "b"
      sel.selectWord({ node: t, index: i });
      expect(sel.text()).toBe('a\u{1D400}b');
    }
    sel.selectWord({ node: t, index: 99 });
    expect(sel.text()).toBe('y');
    const empty = text('', { userSelect: 'text' });
    sel.clear();
    sel.selectWord({ node: empty, index: 0 });
    expect(sel.isEmpty).toBe(true);
  });
});

describe('springs', () => {
  it('a spring retargeted near its current value settles as fast as a fresh one', () => {
    const settleTime = (retarget: boolean) => {
      const a = new Animator();
      const n = view({ scale: 0.97 });
      let t = 0;
      const sp = { spring: { stiffness: 320, damping: 22 } };
      if (retarget) {
        // Released from 0.97 towards 1.06; the pointer leaves as it races through 1.0.
        void a.animate(n, { scale: 1.06 }, sp, t);
        while ((n.style.scale ?? 0) < 1) { t += 1000 / 60; a.tick(t); }
        void a.animate(n, { scale: 1 }, sp, t);
      } else {
        void a.animate(n, { scale: 1 }, sp, t);
      }
      const start = t;
      while (a.active && t - start < 5000) { t += 1000 / 60; a.tick(t); }
      return t - start;
    };
    expect(settleTime(true)).toBeLessThanOrEqual(settleTime(false) * 1.1); // was 817 vs 633 ms
  });
});
