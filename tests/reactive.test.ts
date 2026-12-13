import { describe, expect, it } from 'vitest';
import { batch, computed, createRoot, effect, onCleanup, signal, untrack } from '../src/reactive/signal.js';

describe('signal', () => {
  it('reads, sets, updates and peeks', () => {
    const s = signal(1);
    expect(s()).toBe(1);
    expect(s.set(2)).toBe(2);
    expect(s.set((p) => p + 3)).toBe(5);
    expect(s.peek()).toBe(5);
  });

  it('skips equal writes; equals: false always notifies; custom equals', () => {
    const a = signal(1);
    const b = signal(1, { equals: false });
    const c = signal({ id: 1, n: 0 }, { equals: (x, y) => x.id === y.id });
    let runs = 0;
    effect(() => { a(); b(); c(); runs++; });
    expect(runs).toBe(1);
    a.set(1);
    expect(runs).toBe(1);
    b.set(1);
    expect(runs).toBe(2);
    c.set({ id: 1, n: 5 });
    expect(runs).toBe(2);
    c.set({ id: 2, n: 0 });
    expect(runs).toBe(3);
  });
});

describe('computed', () => {
  it('is lazy and cached', () => {
    const s = signal(2);
    let runs = 0;
    const double = computed(() => { runs++; return s() * 2; });
    expect(runs).toBe(0);
    expect(double()).toBe(4);
    expect(double()).toBe(4);
    expect(runs).toBe(1);
    s.set(3);
    expect(runs).toBe(1); // not read yet
    expect(double()).toBe(6);
    expect(runs).toBe(1 + 1);
  });

  it('runs each node once in a diamond and never shows a glitch', () => {
    const a = signal(1);
    let bRuns = 0, cRuns = 0, dRuns = 0;
    const b = computed(() => { bRuns++; return a() + 1; });
    const c = computed(() => { cRuns++; return a() * 10; });
    const d = computed(() => { dRuns++; return b() + c(); });
    const seen: number[] = [];
    effect(() => { seen.push(d()); });
    expect(seen).toEqual([12]);
    a.set(2);
    expect(seen).toEqual([12, 23]); // never 13 (new b, old c)
    expect([bRuns, cRuns, dRuns]).toEqual([2, 2, 2]);
  });

  it('stops propagation when a computed value does not change', () => {
    const a = signal(1);
    const parity = computed(() => a() % 2);
    let runs = 0;
    effect(() => { parity(); runs++; });
    a.set(3);
    expect(runs).toBe(1);
    a.set(4);
    expect(runs).toBe(2);
  });

  it('throws on a cycle', () => {
    const s = signal(0);
    const c: () => number = computed(() => (s() ? c() : 0));
    expect(c()).toBe(0);
    expect(() => s.set(1)).not.toThrow(); // c is not observed, so nothing re-runs yet
    expect(() => c()).toThrow(/cycle/);
  });
});

describe('effect', () => {
  it('re-tracks dynamic dependencies each run', () => {
    const useA = signal(true);
    const a = signal('a');
    const b = signal('b');
    const seen: string[] = [];
    effect(() => { seen.push(useA() ? a() : b()); });
    b.set('b2'); // not a dependency yet
    expect(seen).toEqual(['a']);
    useA.set(false);
    expect(seen).toEqual(['a', 'b2']);
    a.set('a2'); // no longer a dependency
    expect(seen).toEqual(['a', 'b2']);
    b.set('b3');
    expect(seen).toEqual(['a', 'b2', 'b3']);
  });

  it('runs cleanups before re-running and on dispose', () => {
    const s = signal(0);
    const log: string[] = [];
    const dispose = effect(() => {
      const v = s();
      log.push(`run ${v}`);
      onCleanup(() => log.push(`clean ${v}`));
    });
    s.set(1);
    dispose();
    s.set(2);
    expect(log).toEqual(['run 0', 'clean 0', 'run 1', 'clean 1']);
  });

  it('disposes inner effects when the outer one re-runs', () => {
    const outer = signal(0);
    const inner = signal(0);
    let innerRuns = 0;
    effect(() => {
      outer();
      effect(() => { inner(); innerRuns++; });
    });
    expect(innerRuns).toBe(1);
    outer.set(1); // old inner disposed, new inner created
    expect(innerRuns).toBe(2);
    inner.set(1); // only the live inner runs
    expect(innerRuns).toBe(3);
  });

  it('runs a parent before its child when both depend on the same signal', () => {
    const show = signal<{ name: string } | null>({ name: 'x' });
    const seen: string[] = [];
    effect(() => {
      if (!show()) return;
      effect(() => { seen.push(show()!.name); }); // would throw if run after show is null
    });
    show.set({ name: 'y' });
    show.set(null);
    expect(seen).toEqual(['x', 'y']);
  });

  it('applies writes made by an effect', () => {
    const a = signal(1);
    const b = signal(0);
    effect(() => { b.set(a() * 2); });
    const seen: number[] = [];
    effect(() => { seen.push(b()); });
    a.set(5);
    expect(seen).toEqual([2, 10]);
  });

  it('keeps working after an effect throws', () => {
    const s = signal(0);
    const seen: number[] = [];
    effect(() => {
      const v = s();
      if (v === 1) throw new Error('boom');
      seen.push(v);
    });
    expect(() => s.set(1)).toThrow('boom');
    s.set(2);
    expect(seen).toEqual([0, 2]);
  });
});

describe('batch and untrack', () => {
  it('batches writes into one effect run, with fresh reads inside', () => {
    const a = signal(1);
    const b = signal(2);
    const sum = computed(() => a() + b());
    const seen: number[] = [];
    effect(() => { seen.push(sum()); });
    const r = batch(() => {
      a.set(10);
      b.set(20);
      expect(sum()).toBe(30); // computeds are current inside the batch
      batch(() => a.set(100)); // nested batches flush at the outermost end
      expect(seen).toEqual([3]);
      return 'ok';
    });
    expect(r).toBe('ok');
    expect(seen).toEqual([3, 120]);
  });

  it('untrack reads without subscribing', () => {
    const a = signal(1);
    const b = signal(1);
    let runs = 0;
    effect(() => { a(); untrack(() => b()); runs++; });
    b.set(2);
    expect(runs).toBe(1);
    a.set(2);
    expect(runs).toBe(2);
  });
});

describe('createRoot', () => {
  it('disposes everything created inside, including nested roots', () => {
    const s = signal(0);
    const log: string[] = [];
    let disposeOuter!: () => void;
    let disposeInner!: () => void;
    createRoot((d) => {
      disposeOuter = d;
      effect(() => { log.push(`outer ${s()}`); });
      onCleanup(() => log.push('outer cleanup'));
      createRoot((d2) => {
        disposeInner = d2;
        effect(() => { log.push(`inner ${s()}`); });
        onCleanup(() => log.push('inner cleanup'));
      });
    });
    s.set(1);
    disposeOuter();
    s.set(2);
    expect(log).toEqual(['outer 0', 'inner 0', 'outer 1', 'inner 1', 'inner cleanup', 'outer cleanup']);
    disposeInner(); // already gone: a no-op
    expect(log.length).toBe(6);
  });

  it('a nested root can be disposed on its own', () => {
    const s = signal(0);
    let inner = 0, outer = 0;
    createRoot(() => {
      effect(() => { s(); outer++; });
      createRoot((d) => {
        effect(() => { s(); inner++; });
        d();
      });
    });
    s.set(1);
    expect([outer, inner]).toEqual([2, 1]);
  });

  it('returns what fn returns and runs it untracked', () => {
    const s = signal(1);
    let runs = 0;
    effect(() => {
      runs++;
      expect(createRoot(() => s() + 1)).toBe(s.peek() + 1);
    });
    s.set(2);
    expect(runs).toBe(1);
  });
});

describe('fuzz', () => {
  it('matches a from-scratch evaluation over random graphs and writes', () => {
    let seed = 11;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let graph = 0; graph < 30; graph++) {
      const N_SIG = 4, N_COMP = 10;
      const sigs = Array.from({ length: N_SIG }, (_, i) => signal(i));
      // Each node: f(values of some earlier nodes), with a conditional branch for dynamic deps.
      type Spec = { cond: number; a: number; b: number; c: number };
      const specs: Spec[] = [];
      const fresh: (() => number)[] = sigs.map((s) => () => s.peek());
      const nodes: (() => number)[] = [...sigs];
      const runs: number[] = [];
      for (let i = 0; i < N_COMP; i++) {
        const k = nodes.length;
        const sp = { cond: rand(k), a: rand(k), b: rand(k), c: rand(k) };
        specs.push(sp);
        const f = (get: (j: number) => number) => (get(sp.cond) % 2 ? get(sp.a) + get(sp.b) : get(sp.c) * 2) % 1000;
        fresh.push(() => f((j) => fresh[j]()));
        const idx = i;
        runs.push(0);
        nodes.push(computed(() => { runs[idx]++; return f((j) => nodes[j]()); }));
      }
      const effectRuns: number[] = [];
      const seen: number[][] = [];
      const targets: number[] = [];
      for (let e = 0; e < 3; e++) {
        const target = N_SIG + rand(N_COMP);
        targets.push(target);
        effectRuns.push(0);
        seen.push([]);
        effect(() => { effectRuns[e]++; seen[e].push(nodes[target]()); });
      }
      for (let step = 0; step < 40; step++) {
        const prevRuns = [...runs];
        const prevEffects = [...effectRuns];
        batch(() => { for (let w = 1 + rand(3); w > 0; w--) sigs[rand(N_SIG)].set(rand(7)); });
        for (let i = 0; i < N_COMP; i++) expect(runs[i] - prevRuns[i]).toBeLessThanOrEqual(1);
        for (let e = 0; e < 3; e++) {
          expect(effectRuns[e] - prevEffects[e]).toBeLessThanOrEqual(1);
          const last = seen[e][seen[e].length - 1];
          expect(seen[e].length).toBe(effectRuns[e]);
          expect(last).toBe(fresh[targets[e]]()); // effects saw the settled value
        }
        for (let i = 0; i < nodes.length; i++) expect(nodes[i]()).toBe(fresh[i]());
      }
    }
  });
});
