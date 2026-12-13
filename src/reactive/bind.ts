/**
 * Glue between signals and the retained node tree: bindings that keep one node property in sync,
 * and control-flow helpers (For, Index, Show) that add, move and remove nodes as data changes.
 *
 * Bindings are plain effects owned by the current scope (a createRoot, a component inside one,
 * or a For/Show row), so they stop when that scope is disposed.
 */
import { UINode, view, loadImage, type ImageSource, type EventHandler } from '../core/node.js';
import type { Style } from '../core/style.js';
import type { UIEventType } from '../input/events.js';
import { batch, createRoot, effect, getOwner, runWithOwner, signal, untrack, type Signal } from './signal.js';

/** A value, or a function that returns it (re-read when its signals change). */
export type MaybeAccessor<T> = T | (() => T);
/** A style whose individual values may be functions. */
export type ReactiveStyle = { [K in keyof Style]?: MaybeAccessor<Style[K]> };
export type StyleInput = ReactiveStyle | (() => Partial<Style>);

/** Keep `node.text` equal to `fn()`. Returns a dispose function. */
export function bindText(node: UINode, fn: () => unknown): () => void {
  return effect(() => {
    const v = fn();
    node.text = v == null || v === false ? '' : String(v);
  });
}

/**
 * Keep part of `node`'s style equal to `fn()`. Keys that `fn` stops returning are cleared, so the
 * node's other style keys are left alone. Returns a dispose function.
 */
export function bindStyle(node: UINode, fn: () => Partial<Style>): () => void {
  let prev: Partial<Style> | null = null;
  return effect(() => {
    const next = fn() ?? {};
    if (prev) {
      let patch: Record<string, unknown> | null = null;
      for (const k in prev) if (!(k in next)) (patch ??= {})[k] = undefined;
      if (patch) Object.assign(patch, next);
      node.setStyle((patch as Partial<Style>) ?? next);
    } else {
      node.setStyle(next);
    }
    prev = next;
  });
}

/** Apply a style given as an object (values may be functions) or as one function. */
export function applyStyle(node: UINode, style: StyleInput | undefined): void {
  if (!style) return;
  if (typeof style === 'function') { bindStyle(node, style); return; }
  let fixed: Record<string, unknown> | null = null;
  for (const k in style) {
    const v = (style as Record<string, unknown>)[k];
    if (typeof v === 'function') {
      const key = k as keyof Style;
      const get = v as () => Style[typeof key];
      effect(() => { node.setStyle({ [key]: get() }); });
    } else {
      (fixed ??= {})[k] = v;
    }
  }
  if (fixed) node.setStyle(fixed as Partial<Style>);
}

type Setter = (n: UINode, v: unknown) => void;
const SETTERS: Record<string, Setter> = {
  name: (n, v) => { n.name = v as string | undefined; },
  role: (n, v) => { n.role = v as string | undefined; },
  label: (n, v) => { n.label = v as string | undefined; },
  tabIndex: (n, v) => { n.tabIndex = v as number | undefined; },
  hover: (n, v) => { n.setHoverStyle(v as Partial<Style> | undefined); },
  active: (n, v) => { n.setActiveStyle(v as Partial<Style> | undefined); },
  focus: (n, v) => { n.setFocusStyle(v as Partial<Style> | undefined); },
  src: (n, v) => setImageSource(n, v as ImageSource | string | null | undefined),
};

/** URL the node is currently loading, so a slow earlier load cannot overwrite a newer source. */
const pendingSrc = new WeakMap<UINode, unknown>();

function setImageSource(n: UINode, src: ImageSource | string | null | undefined): void {
  pendingSrc.set(n, src);
  if (typeof src !== 'string') { n.image = src ?? null; return; }
  loadImage(src).then(
    (bmp) => { if (pendingSrc.get(n) === src) n.image = bmp; },
    (err) => console.warn('vellum: image failed to load', src, err),
  );
}

/**
 * Set a node prop (`name`, `role`, `label`, `tabIndex`, `hover`, `active`, `focus`, `src`,
 * `style`, or an `onXxx` event handler). A function value (other than for handlers) is bound
 * reactively. Returns false for an unknown key.
 */
export function bindProp(node: UINode, key: string, value: unknown): boolean {
  if (key === 'style') { applyStyle(node, value as StyleInput); return true; }
  if (key.length > 2 && key.startsWith('on') && key.charCodeAt(2) < 97) {
    if (typeof value === 'function') node.on(key.slice(2).toLowerCase() as UIEventType, value as EventHandler);
    return true;
  }
  const set = SETTERS[key];
  if (!set) return false;
  if (typeof value === 'function') {
    const get = value as () => unknown;
    effect(() => set(node, get()));
  } else if (value !== undefined) {
    set(node, value);
  }
  return true;
}

// ---------------- control flow ----------------

/**
 * Control flow renders into a container: a plain `view` (style `{}` unless you pass `style`) whose
 * children are the rows. Vellum has no fragments or anchor nodes, so a wrapper is the one shape
 * that works everywhere in the tree; style it like any view (e.g. `{ flexDirection: 'row', gap: 8 }`
 * or `{ flexGrow: 1, flexBasis: 0, overflow: 'scroll' }`) so it doubles as the list box.
 */
export interface ContainerProps {
  style?: StyleInput;
  name?: string;
}

interface Row {
  node: UINode;
  dispose: () => void;
  index: Signal<number> | null;
}

/** Up to this many single inserts/removes are done in place; anything bigger is one setChildren. */
const SMALL_EDIT = 8;

/**
 * Make `parent.children` equal `next` with few invalidations. Pure inserts and removes of a few
 * nodes use insertBefore/removeChild; anything else (moves, big changes) is one setChildren, which
 * also keeps focus on rows that merely move.
 */
export function reconcileChildren(parent: UINode, next: readonly UINode[]): void {
  const old = parent.children;
  const ol = old.length;
  const nl = next.length;
  let start = 0;
  while (start < ol && start < nl && old[start] === next[start]) start++;
  if (start === ol && start === nl) return;
  let oe = ol;
  let ne = nl;
  while (oe > start && ne > start && old[oe - 1] === next[ne - 1]) { oe--; ne--; }
  if (oe === start && ne - start <= SMALL_EDIT && ol > 0) {
    const anchor = oe < ol ? old[oe] : null;
    for (let i = start; i < ne; i++) parent.insertBefore(next[i], anchor);
  } else if (ne === start && oe - start <= SMALL_EDIT && nl > 0) {
    for (const n of old.slice(start, oe)) parent.removeChild(n);
  } else {
    parent.setChildren(next as UINode[]);
  }
}

function container(props: ContainerProps): UINode {
  const n = view({}, [], props.name ? { name: props.name } : undefined);
  applyStyle(n, props.style);
  return n;
}

function asNode(v: UINode | (() => UINode) | undefined): UINode | undefined {
  return typeof v === 'function' ? v() : v;
}

export interface ForProps<T> extends ContainerProps {
  each: () => readonly T[] | null | undefined | false;
  /** Identity of an item; rows are reused for kept keys. Defaults to the item itself. */
  key?: (item: T) => unknown;
  /** Builds one row, once per key. `index` is a signal that follows the row as it moves. */
  children: (item: T, index: () => number) => UINode;
  /** Shown when the list is empty. */
  fallback?: UINode | (() => UINode);
}

/**
 * A keyed list. Each row is built once, in its own scope, and reused while its key stays in the
 * list (moved rather than rebuilt); a removed row's scope is disposed, stopping its effects.
 */
export function For<T>(props: ForProps<T>): UINode {
  const box = container(props);
  const owner = getOwner();
  const keyOf = props.key;
  let rows = new Map<unknown, Row>();
  let extra: Row[] = []; // rows for duplicate keys: rebuilt on every change
  let fallback: UINode | undefined;

  const makeRow = (item: T, i: number): Row =>
    runWithOwner(owner, () =>
      createRoot((dispose) => {
        const index = signal(i);
        return { node: props.children(item, index), dispose, index };
      }),
    );

  effect(() => {
    const items = props.each() || [];
    untrack(() => batch(() => {
      const next = new Map<unknown, Row>();
      const nextExtra: Row[] = [];
      const nodes: UINode[] = new Array(items.length);
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const k = keyOf ? keyOf(item) : item;
        let row = rows.get(k);
        if (row) {
          rows.delete(k);
          row.index!.set(i);
          next.set(k, row);
        } else if (next.has(k)) {
          row = makeRow(item, i);
          nextExtra.push(row);
        } else {
          row = makeRow(item, i);
          next.set(k, row);
        }
        nodes[i] = row.node;
      }
      if (!items.length && props.fallback) nodes.push((fallback ??= runWithOwner(owner, () => asNode(props.fallback))!));
      reconcileChildren(box, nodes);
      for (const r of rows.values()) r.dispose();
      for (const r of extra) r.dispose();
      rows = next;
      extra = nextExtra;
    }));
  });
  return box;
}

export interface IndexProps<T> extends ContainerProps {
  each: () => readonly T[] | null | undefined | false;
  /** Builds the row at a position, once; `item` is a signal holding whatever is at that position. */
  children: (item: () => T, index: number) => UINode;
  fallback?: UINode | (() => UINode);
}

/** A list keyed by position: rows stay put and their `item` signal changes. Good for primitives. */
export function Index<T>(props: IndexProps<T>): UINode {
  const box = container(props);
  const owner = getOwner();
  const rows: { node: UINode; dispose: () => void; item: Signal<T> }[] = [];
  let fallback: UINode | undefined;

  effect(() => {
    const items = props.each() || [];
    untrack(() => batch(() => {
      const n = items.length;
      for (let i = 0; i < Math.min(n, rows.length); i++) rows[i].item.set(() => items[i]);
      for (let i = rows.length; i < n; i++) {
        rows.push(runWithOwner(owner, () => createRoot((dispose) => {
          const item = signal(items[i]);
          return { node: props.children(item, i), dispose, item };
        })));
      }
      const removed = rows.length > n ? rows.splice(n) : [];
      const nodes = rows.map((r) => r.node);
      if (!n && props.fallback) nodes.push((fallback ??= runWithOwner(owner, () => asNode(props.fallback))!));
      reconcileChildren(box, nodes);
      for (const r of removed) r.dispose();
    }));
  });
  return box;
}

export interface ShowProps<T> extends ContainerProps {
  when: () => T;
  /**
   * A node (kept and re-attached on every show) or a function building one. A function runs each
   * time the condition turns truthy, in its own scope that is disposed when it turns falsy.
   */
  children: UINode | ((value: () => T) => UINode);
  fallback?: UINode | (() => UINode);
}

/** Shows `children` while `when()` is truthy, else `fallback`. Re-renders only on truthiness flips. */
export function Show<T>(props: ShowProps<T>): UINode {
  const box = container(props);
  const owner = getOwner();
  let lastDispose: (() => void) | null = null;
  let shown: boolean | null = null;

  const build = (v: UINode | ((value: () => T) => UINode) | (() => UINode) | undefined): UINode | undefined => {
    if (typeof v !== 'function') return v;
    return runWithOwner(owner, () => createRoot((dispose) => {
      lastDispose = dispose;
      return (v as (value: () => T) => UINode)(props.when);
    }));
  };

  effect(() => {
    const on = !!props.when();
    if (on === shown) return;
    shown = on;
    untrack(() => {
      const prevDispose = lastDispose;
      lastDispose = null;
      const node = build(on ? props.children : props.fallback);
      box.setChildren(node ? [node] : []);
      prevDispose?.();
    });
  });
  return box;
}
