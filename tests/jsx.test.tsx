/** @jsxImportSource ../src */
import { describe, expect, it } from 'vitest';
import { UINode, resolveStyles } from '../src/core/node.js';
import { createRoot, effect, onCleanup, signal } from '../src/reactive/signal.js';
import { For, Index, Show, bindStyle } from '../src/reactive/bind.js';
import { layout, rect } from './helpers.js';

/** Clear dirty flags the way a frame would. */
function settle(root: UINode): void {
  layout(root);
}

describe('JSX elements', () => {
  it('builds views, text and props', () => {
    let clicked = 0;
    let ref: UINode | null = null;
    const root = (
      <view style={{ padding: 4, gap: 2 }} name="root" role="list" label="Things">
        <text style={{ color: '#fff' }}>Hello {'world'} {3}</text>
        plain
        {null}
        {false}
        {[<view name="a" />, [<view name="b" />]]}
        <view name="btn" tabIndex={0} hover={{ opacity: 0.5 }} onClick={() => clicked++} ref={(n) => (ref = n)} />
      </view>
    );
    expect(root.kind).toBe('view');
    expect(root.role).toBe('list');
    expect(root.label).toBe('Things');
    expect(root.children.map((c) => c.kind)).toEqual(['text', 'text', 'view', 'view', 'view']);
    expect(root.children[0].text).toBe('Hello world 3');
    expect(root.children[1].text).toBe('plain');
    const btn = root.find('btn')!;
    expect(ref).toBe(btn);
    expect(btn.tabIndex).toBe(0);
    expect(btn.hoverStyle).toEqual({ opacity: 0.5 });
    expect(btn.hasHandlers('click')).toBe(true);
    resolveStyles(root);
    expect(root.computed.padding).toBe(4);
    expect(root.children[0].computed.color).toBe('#fff');
  });

  it('splices fragments into the parent and calls components once', () => {
    let calls = 0;
    function Pair(props: { a: string; b: string }) {
      calls++;
      return <><text>{props.a}</text><text>{props.b}</text></>;
    }
    const root = <view><Pair a="1" b="2" /><text>3</text></view>;
    expect(root.children.map((c) => c.text)).toEqual(['1', '2', '3']);
    expect(calls).toBe(1);
  });

  it('rejects nodes inside <text> and unknown attributes', () => {
    expect(() => <text>{(<view />) as never}</text>).toThrow(/<text>/);
    expect(() => <view {...({ bogus: 1 } as object)} />).toThrow(/bogus/);
  });
});

describe('reactive bindings', () => {
  it('updates text and marks the node for layout', () => {
    const count = signal(1);
    const root = createRoot(() => (
      <view style={{ alignItems: 'start' }}>
        <text>Count: {count}</text>
        {() => `x${count()}`}
      </view>
    ));
    settle(root);
    const t = root.children[0];
    expect(t.text).toBe('Count: 1');
    expect(root.children[1].text).toBe('x1');
    expect(t._layoutDirty).toBe(false);
    count.set(2);
    expect(t.text).toBe('Count: 2');
    expect(root.children[1].text).toBe('x2');
    expect(t._layoutDirty).toBe(true);
    expect(root._layoutDirty).toBe(true);
    settle(root);
    expect(rect(t).w).toBe('Count: 2'.length * 7);
  });

  it('updates per-key style functions and whole-style functions', () => {
    const color = signal('#f00');
    const wide = signal(false);
    const root = createRoot(() => (
      <view>
        <view name="a" style={{ padding: 2, backgroundColor: color }} />
        <view name="b" style={() => (wide() ? { width: 200 } : { height: 10 })} />
      </view>
    ));
    settle(root);
    const a = root.find('a')!;
    const b = root.find('b')!;
    expect(a.computed.backgroundColor).toBe('#f00');
    expect(a.computed.padding).toBe(2);
    color.set('#0f0');
    expect(a._styleDirty).toBe(true);
    expect(root._styleDescDirty).toBe(true);
    expect(a._layoutDirty).toBe(false); // colour is paint-only
    resolveStyles(root);
    expect(a.computed.backgroundColor).toBe('#0f0');
    expect(b.computed.height).toBe(10);
    wide.set(true);
    expect(b._layoutDirty).toBe(true);
    settle(root);
    expect(b.computed.width).toBe(200);
    expect(b.computed.height).toBeUndefined(); // dropped key is cleared
    expect(rect(b)).toMatchObject({ w: 200, h: 0 });
  });

  it('binds props given as functions', () => {
    const label = signal('one');
    const root = createRoot(() => <view label={label} tabIndex={() => (label() === 'one' ? 0 : -1)} />);
    expect(root.label).toBe('one');
    expect(root.tabIndex).toBe(0);
    label.set('two');
    expect(root.label).toBe('two');
    expect(root.tabIndex).toBe(-1);
  });

  it('stops bindings when their root is disposed', () => {
    const s = signal(1);
    let dispose!: () => void;
    const n = createRoot((d) => { dispose = d; return <text>{s}</text>; });
    dispose();
    s.set(2);
    expect(n.text).toBe('1');
  });

  it('bindStyle leaves other keys alone', () => {
    const on = signal(true);
    const n = new UINode('view', { padding: 3 });
    createRoot(() => bindStyle(n, () => (on() ? { opacity: 0.5 } : {})));
    on.set(false);
    resolveStyles(n);
    expect(n.computed.padding).toBe(3);
    expect(n.computed.opacity).toBeUndefined();
  });
});

describe('For', () => {
  interface Item { id: number; name: string }
  const mk = (...ids: number[]) => ids.map((id) => ({ id, name: `n${id}` }));

  it('reuses rows for kept keys, moves them and disposes removed rows', () => {
    const items = signal<Item[]>(mk(1, 2, 3, 4));
    const built: number[] = [];
    const disposed: number[] = [];
    const tick = signal(0);
    const effectRuns = new Map<number, number>();
    const list = createRoot(() => (
      <For each={items} key={(it) => it.id} style={{ gap: 2 }}>
        {(it, index) => {
          built.push(it.id);
          effect(() => { tick(); effectRuns.set(it.id, (effectRuns.get(it.id) ?? 0) + 1); });
          onCleanup(() => disposed.push(it.id));
          return <text name={`row${it.id}`}>{() => `${index()}:${it.name}`}</text>;
        }}
      </For>
    ));
    expect(list.computed).toEqual({});
    resolveStyles(list);
    expect(list.computed.gap).toBe(2);
    const byId = (id: number) => list.find(`row${id}`)!;
    const before = new Map([1, 2, 3, 4].map((id) => [id, byId(id)]));
    expect(list.children.map((c) => c.text)).toEqual(['0:n1', '1:n2', '2:n3', '3:n4']);

    // Reorder, drop 2, add 5 (fresh objects, same keys).
    items.set(mk(4, 1, 5, 3));
    expect(built).toEqual([1, 2, 3, 4, 5]);
    expect(disposed).toEqual([2]);
    for (const id of [1, 3, 4]) expect(byId(id)).toBe(before.get(id));
    expect(list.children.map((c) => c.text)).toEqual(['0:n4', '1:n1', '2:n5', '3:n3']);
    expect(before.get(2)!.parent).toBeNull();

    // The removed row's effect no longer runs; live rows' effects do.
    tick.set(1);
    expect(effectRuns.get(2)).toBe(1);
    expect(effectRuns.get(1)).toBe(2);
    expect(effectRuns.get(5)).toBe(2);

    items.set([]);
    expect(list.children.length).toBe(0);
    expect(disposed.sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('invalidates once per change and never detaches rows that only move', () => {
    const items = signal(mk(1, 2, 3));
    const list = createRoot(() => <For each={items} key={(i) => i.id}>{(it) => <text>{it.name}</text>}</For>);
    let invalidations = 0;
    const detached: UINode[] = [];
    list._host = { invalidate: () => { invalidations++; }, detach: (n) => { detached.push(n); } };
    const [n1, n2, n3] = list.children;
    items.set(mk(1, 2, 3, 4)); // append: one insertBefore
    expect(list.children.map((c) => c.text)).toEqual(['n1', 'n2', 'n3', 'n4']);
    expect(invalidations).toBe(1);
    items.set(mk(1, 3, 4)); // remove: one removeChild
    expect(list.children.map((c) => c.text)).toEqual(['n1', 'n3', 'n4']);
    expect(invalidations).toBe(2);
    expect(detached).toEqual([n2]);
    items.set(mk(4, 3, 1)); // reorder: one setChildren, nothing detached
    expect(list.children.map((c) => c.text)).toEqual(['n4', 'n3', 'n1']);
    expect(invalidations).toBe(3);
    expect(detached).toEqual([n2]);
    expect(list.children[1]).toBe(n3);
    expect(list.children[2]).toBe(n1);
    items.set(mk(4, 3, 1)); // same keys, same order: nothing to do
    expect(invalidations).toBe(3);
  });

  it('matches a fresh build over random edits (fuzz)', () => {
    let seed = 7;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const items = signal<Item[]>(mk(1, 2, 3));
    const live = new Map<number, UINode>();
    const list = createRoot(() => (
      <For each={items} key={(it) => it.id}>
        {(it, index) => {
          const n = <text>{() => `${index()}:${it.id}`}</text>;
          live.set(it.id, n);
          onCleanup(() => live.delete(it.id));
          return n;
        }}
      </For>
    ));
    let nextId = 4;
    for (let step = 0; step < 400; step++) {
      const cur = items.peek().map((it) => it.id);
      const op = rand(5);
      if (op === 0) cur.splice(rand(cur.length + 1), 0, nextId++);
      else if (op === 1 && cur.length) cur.splice(rand(cur.length), 1);
      else if (op === 2 && cur.length > 1) { const [x] = cur.splice(rand(cur.length), 1); cur.splice(rand(cur.length + 1), 0, x); }
      else if (op === 3) { for (let i = cur.length - 1; i > 0; i--) { const j = rand(i + 1); [cur[i], cur[j]] = [cur[j], cur[i]]; } }
      else for (let k = rand(12); k > 0; k--) cur.push(nextId++);
      const before = new Map(live);
      items.set(mk(...cur));
      expect(list.children.map((c) => c.text)).toEqual(cur.map((id, i) => `${i}:${id}`));
      expect([...live.keys()].sort((a, b) => a - b)).toEqual([...cur].sort((a, b) => a - b));
      for (const [id, n] of before) if (live.has(id)) expect(live.get(id)).toBe(n); // kept rows reused
      for (const c of list.children) expect(c.parent).toBe(list);
    }
  });

  it('keys by item identity by default, handles duplicates, and shows a fallback', () => {
    const items = signal(['a', 'b', 'a']);
    const list = createRoot(() => (
      <For each={items} fallback={<text>empty</text>}>{(s) => <text>{s}</text>}</For>
    ));
    expect(list.children.map((c) => c.text)).toEqual(['a', 'b', 'a']);
    const b = list.children[1];
    items.set(['b', 'a']);
    expect(list.children.map((c) => c.text)).toEqual(['b', 'a']);
    expect(list.children[0]).toBe(b);
    items.set([]);
    expect(list.children.map((c) => c.text)).toEqual(['empty']);
  });

  it('disposes all rows when its owner is disposed', () => {
    const items = signal(mk(1, 2));
    const disposed: number[] = [];
    let dispose!: () => void;
    createRoot((d) => {
      dispose = d;
      return <For each={items}>{(it) => { onCleanup(() => disposed.push(it.id)); return <view />; }}</For>;
    });
    dispose();
    expect(disposed.sort()).toEqual([1, 2]);
  });
});

describe('Index', () => {
  it('keeps rows by position and updates their item signal', () => {
    const items = signal(['a', 'b']);
    const list = createRoot(() => <Index each={items}>{(s, i) => <text>{() => `${i}${s()}`}</text>}</Index>);
    const first = list.children[0];
    items.set(['c', 'b', 'd']);
    expect(list.children.map((c) => c.text)).toEqual(['0c', '1b', '2d']);
    expect(list.children[0]).toBe(first);
    items.set(['x']);
    expect(list.children.map((c) => c.text)).toEqual(['0x']);
  });
});

describe('Show', () => {
  it('swaps a static child and a fallback', () => {
    const on = signal(false);
    const child = <text>yes</text>;
    const box = createRoot(() => <Show when={on} fallback={<text>no</text>}>{child}</Show>);
    expect(box.children.map((c) => c.text)).toEqual(['no']);
    on.set(true);
    expect(box.children).toEqual([child]);
    on.set(false);
    on.set(true);
    expect(box.children[0]).toBe(child); // the same node comes back
  });

  it('builds function children lazily, re-renders only on truthiness flips, and disposes on hide', () => {
    const user = signal<{ name: string } | null>(null);
    let builds = 0;
    let cleanups = 0;
    const box = createRoot(() => (
      <Show when={user}>
        {(u) => {
          builds++;
          onCleanup(() => cleanups++);
          return <text>{() => u()!.name}</text>;
        }}
      </Show>
    ));
    expect(builds).toBe(0);
    expect(box.children.length).toBe(0);
    user.set({ name: 'ann' });
    expect(builds).toBe(1);
    expect(box.children[0].text).toBe('ann');
    user.set({ name: 'bob' }); // still truthy: same node, text updates
    expect(builds).toBe(1);
    expect(box.children[0].text).toBe('bob');
    user.set(null); // the inner text binding must not run against null
    expect(cleanups).toBe(1);
    expect(box.children.length).toBe(0);
  });
});
