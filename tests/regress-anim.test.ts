import { describe, expect, it } from 'vitest';
import { view, text } from '../src/core/node.js';
import { Animator } from '../src/anim/animator.js';
import { layout } from './helpers.js';

describe('animator', () => {
  it('a non-interpolable target cancels the running tween on that key', async () => {
    const a = new Animator();
    const n = view({ width: 10 });
    const p1 = a.animate(n, { width: 100 }, { duration: 100 }, 0);
    a.tick(50);
    const p2 = a.animate(n, { width: 'auto' }, {}, 50);
    expect(n.style.width).toBe('auto');
    a.tick(60);
    expect(n.style.width).toBe('auto'); // old track keeps writing numbers
    a.tick(200);
    expect(n.style.width).toBe('auto');
    expect(await p1).toBe(false);
    expect(await p2).toBe(true);
  });
  it('setStyle on an animating key is overwritten by the next tick', () => {
    const a = new Animator();
    const n = view({ opacity: 1 });
    a.animate(n, { opacity: 0 }, { duration: 100 }, 0);
    a.tick(10);
    n.setStyle({ opacity: 1 });
    a.tick(20);
    expect(n.style.opacity).toBe(1);
  });
  it('animating an inherited colour starts from the inherited value, not transparent', () => {
    const a = new Animator();
    const t = text('hi');
    const root = view({ color: '#ffffff', fontSize: 20 }, [t]);
    layout(root);
    a.animate(t, { color: '#ffffff', fontSize: 20 }, { duration: 100 }, 0);
    a.tick(1);
    // Animating to the value it already shows should not visibly change anything.
    expect((t.style.color as number[])[3]).toBeGreaterThan(0.99);
    expect(t.style.fontSize).toBeGreaterThan(19.9);
  });
  it('animating height of an auto-sized node starts from its laid-out height', () => {
    const a = new Animator();
    const n = view({}, [view({ height: 200, flexShrink: 0 })]);
    const root = view({ alignItems: 'start' }, [n]);
    layout(root);
    expect(n.layout.height).toBe(200);
    a.animate(n, { height: 0 }, { duration: 100 }, 0);
    a.tick(50);
    expect(n.style.height).toBeGreaterThan(0); // collapses halfway, not jumps to 0
  });
});

describe('animator and unmounted nodes', () => {
  it('stops (and resolves false) animations on nodes removed from the root', async () => {
    const a = new Animator();
    const n = view({ opacity: 1 });
    const root = view({}, [view({}, [n])]);
    const p = a.animate(n, { opacity: 0 }, { duration: 5000 }, 0);
    a.tick(10, root);
    n.parent!.remove();
    expect(a.tick(20, root)).toBe(false); // nothing left running: the app can go idle
    expect(await p).toBe(false);
  });
});
