import { describe, expect, it } from 'vitest';
import { Animator } from '../src/anim/animator.js';
import { view, type NodeHost } from '../src/core/node.js';

describe('Animator', () => {
  it('tweens numbers and colours to their targets', async () => {
    const a = new Animator();
    const n = view({ opacity: 0, backgroundColor: '#000000' });
    const done = a.animate(n, { opacity: 1, backgroundColor: '#ffffff' }, { duration: 100, easing: 'linear' }, 0);
    a.tick(50);
    expect(n.style.opacity).toBeCloseTo(0.5);
    expect((n.style.backgroundColor as number[])[0]).toBeCloseTo(0.5);
    expect(a.tick(100)).toBe(false);
    expect(n.style.opacity).toBe(1);
    expect(await done).toBe(true);
  });

  it('settles a spring and keeps velocity when retargeted', async () => {
    const a = new Animator();
    const n = view({ translateX: 0 });
    const first = a.animate(n, { translateX: 100 }, { spring: true }, 0);
    let t = 0;
    for (; t < 100; t += 16) a.tick(t);
    const second = a.animate(n, { translateX: 200 }, { spring: { stiffness: 300, damping: 30 } }, t);
    expect(await first).toBe(false); // interrupted
    for (; a.active && t < 5000; t += 16) a.tick(t);
    expect(n.style.translateX).toBe(200);
    expect(await second).toBe(true);
  });

  it('jumps values that cannot be interpolated', async () => {
    const a = new Animator();
    const n = view({ width: '50%' });
    await a.animate(n, { width: 100 }, { duration: 100 }, 0);
    expect(n.style.width).toBe(100);
  });

  it('only invalidates layout for geometry keys', () => {
    const calls: boolean[] = [];
    const host: NodeHost = { invalidate: (l) => calls.push(l) };
    const root = view();
    root._host = host;
    const child = view();
    root.appendChild(child);
    calls.length = 0;
    child.setStyle({ backgroundColor: 'red', translateY: 3 });
    child.setStyle({ height: 10 });
    child.setStyle({ height: 10 }); // unchanged: no invalidation
    expect(calls).toEqual([false, true]);
  });
});
