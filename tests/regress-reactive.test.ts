import { describe, expect, it } from 'vitest';
import { text } from '../src/core/node.js';
import { signal, effect, createRoot, batch, computed, onCleanup } from '../src/reactive/signal.js';
import { For, Show } from '../src/reactive/bind.js';

describe('reactive', () => {
  it('For with duplicate keys renders every item and disposes cleanly', () => {
    const items = signal(['a', 'b', 'a']);
    let alive = 0;
    const box = createRoot(() => For({ each: items, children: (it) => { alive++; onCleanup(() => alive--); return text(it); } }));
    expect(box.children.map((c) => c.text)).toEqual(['a', 'b', 'a']);
    items.set(['a', 'a', 'a', 'b']);
    expect(box.children.map((c) => c.text)).toEqual(['a', 'a', 'a', 'b']);
    expect(alive).toBe(4);
    items.set([]);
    expect(box.children.length).toBe(0);
    expect(alive).toBe(0);
  });
  it('Show toggled in a batch and back', () => {
    const on = signal(false);
    let built = 0, alive = 0;
    const box = createRoot(() => Show({ when: on, children: () => { built++; alive++; onCleanup(() => alive--); return text('x'); } }));
    batch(() => { on.set(true); on.set(false); });
    expect(box.children.length).toBe(0);
    on.set(true); on.set(false); on.set(true);
    expect(box.children.length).toBe(1);
    expect(alive).toBe(1);
  });
  it('nested root disposed with parent; effect inside effect re-created', () => {
    const s = signal(0);
    let inner = 0;
    const dispose = createRoot((d) => {
      effect(() => { s(); effect(() => { inner++; onCleanup(() => inner--); }); });
      return d;
    });
    s.set(1); s.set(2);
    expect(inner).toBe(1);
    dispose();
    expect(inner).toBe(0);
  });
  it('diamond with batch inside effect', () => {
    const a = signal(1);
    const b = computed(() => a() * 2), c = computed(() => a() + 1);
    const seen: number[] = [];
    createRoot(() => effect(() => { seen.push(b() + c()); batch(() => {}); }));
    a.set(2);
    expect(seen).toEqual([4, 7]);
  });
});
