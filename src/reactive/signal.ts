/**
 * Fine-grained reactivity: signals, computeds, effects and ownership scopes.
 *
 * Push-pull and glitch-free. A write marks direct observers DIRTY and everything further
 * downstream CHECK, and queues the effects it reaches. Flushing an effect first asks its
 * sources (in read order) whether they really changed, recomputing stale computeds on the way,
 * so a diamond runs each node at most once and an effect never sees a half-updated graph.
 * Effects run synchronously after the write (or at the end of the outermost batch); Vellum
 * coalesces the resulting invalidations into one frame anyway.
 */

export type EqualsFn<T> = (a: T, b: T) => boolean;
export interface SignalOptions<T> {
  /** When the new value counts as unchanged (default `===`). `false` notifies on every set. */
  equals?: false | EqualsFn<T>;
}

/** A readable reactive value: call it to read (and track) it. */
export interface Accessor<T> {
  (): T;
  /** Read without tracking. */
  peek(): T;
}

export interface Signal<T> extends Accessor<T> {
  /** Write a value, or an updater of the previous value. Returns the stored value. */
  set(value: T | ((prev: T) => T)): T;
}

const CLEAN = 0;
const CHECK = 1;
const DIRTY = 2;

/** Anything that can be read and tracked. */
interface Source {
  observers: Set<Computation> | null;
}

/** A disposal scope. Roots and computations both own child scopes and cleanups. */
export interface Owner {
  owner: Owner | null;
  owned: Set<Owner> | null;
  cleanups: (() => void)[] | null;
  disposed: boolean;
  dispose(): void;
}

let Listener: Computation | null = null;
let CurrentOwner: Owner | null = null;
let batchDepth = 0;
let flushing = false;
const queue: Computation[] = [];

const defaultEquals = <T>(a: T, b: T) => a === b;

class SignalState<T> implements Source {
  observers: Set<Computation> | null = null;
  constructor(public value: T, public equals: false | EqualsFn<T>) {}

  write(v: T): void {
    if (this.equals && this.equals(this.value, v)) return;
    this.value = v;
    if (this.observers) {
      for (const o of this.observers) o.stale(DIRTY);
      if (batchDepth === 0) flush();
    }
  }
}

function disposeOwner(o: Owner): void {
  if (o.disposed) return;
  o.disposed = true;
  cleanOwner(o);
  o.owner?.owned?.delete(o);
  o.owner = null;
}

/** Dispose owned scopes (newest first) and run cleanups. */
function cleanOwner(o: Owner): void {
  if (o.owned) {
    const owned = [...o.owned];
    o.owned = null;
    for (let i = owned.length - 1; i >= 0; i--) owned[i].dispose();
  }
  if (o.cleanups) {
    const cleanups = o.cleanups;
    o.cleanups = null;
    for (let i = cleanups.length - 1; i >= 0; i--) cleanups[i]();
  }
}

function adopt(o: Owner): void {
  o.owner = CurrentOwner;
  if (CurrentOwner) (CurrentOwner.owned ??= new Set()).add(o);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
class Computation<T = any> implements Source, Owner {
  observers: Set<Computation> | null = null;
  sources: Source[] | null = null;
  owner: Owner | null = null;
  owned: Set<Owner> | null = null;
  cleanups: (() => void)[] | null = null;
  disposed = false;
  state = DIRTY;
  value: T | undefined = undefined;
  running = false;
  // Dependency tracking for the run in progress: sources[0..idx) matched the previous run.
  idx = 0;
  fresh: Source[] | null = null;

  constructor(private fn: () => T, readonly isEffect: boolean, private equals: false | EqualsFn<T>) {
    adopt(this);
  }

  stale(state: number): void {
    if (this.state >= state) return;
    if (this.state === CLEAN && this.isEffect) queue.push(this);
    this.state = state;
    if (this.observers) for (const o of this.observers) o.stale(CHECK);
  }

  /** Bring the value up to date, recomputing only if a source really changed. */
  update(): void {
    if (this.disposed) return;
    if (this.state === CHECK && this.sources) {
      for (const s of this.sources) {
        if (s instanceof Computation) {
          s.update();
          if ((this.state as number) === DIRTY) break;
        }
      }
    }
    const dirty = this.state === DIRTY;
    // Clean before running: a write during the run that reaches this node re-marks (and re-queues) it.
    this.state = CLEAN;
    if (dirty) this.run();
  }

  private run(): void {
    if (this.running) throw new Error('vellum: reactive cycle detected');
    cleanOwner(this);
    const prevListener = Listener;
    const prevOwner = CurrentOwner;
    Listener = this;
    CurrentOwner = this;
    this.idx = 0;
    this.fresh = null;
    this.running = true;
    const prev = this.value;
    let next: T;
    try {
      next = this.fn();
    } catch (err) {
      if (!this.isEffect) this.state = DIRTY; // retry on the next read
      throw err;
    } finally {
      this.running = false;
      Listener = prevListener;
      CurrentOwner = prevOwner;
      this.commitSources();
    }
    this.value = next;
    // A changed computed makes its direct observers recompute for sure (except the one whose
    // read pulled this update: it is running and gets the new value now).
    if (!this.isEffect && this.observers && !(this.equals && this.equals(prev as T, next))) {
      for (const o of this.observers) if (!o.running) o.state = DIRTY;
    }
  }

  private commitSources(): void {
    const old = this.sources;
    const idx = this.idx;
    const fresh = this.fresh;
    this.fresh = null;
    if (!fresh && old && idx === old.length) return; // same dependencies as last run
    const next = old ? (fresh ? old.slice(0, idx).concat(fresh) : old.slice(0, idx)) : fresh ?? [];
    if (old && idx < old.length) {
      const keep = new Set(next);
      for (let i = idx; i < old.length; i++) if (!keep.has(old[i])) old[i].observers?.delete(this);
    }
    if (fresh) for (const s of fresh) (s.observers ??= new Set()).add(this);
    this.sources = next;
  }

  read(): T {
    if (this.running) throw new Error('vellum: reactive cycle detected');
    if (this.disposed) return this.value as T;
    if (this.state !== CLEAN) this.update();
    track(this);
    return this.value as T;
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.sources) for (const s of this.sources) s.observers?.delete(this);
    this.sources = null;
    disposeOwner(this);
  }
}

/** Record a read by the running computation. Stable dependency lists cost one comparison per read. */
function track(s: Source): void {
  const l = Listener;
  if (!l) return;
  if (!l.fresh && l.sources && l.sources[l.idx] === s) l.idx++;
  else (l.fresh ??= []).push(s);
}

class Root implements Owner {
  owner: Owner | null = null;
  owned: Set<Owner> | null = null;
  cleanups: (() => void)[] | null = null;
  disposed = false;
  constructor() { adopt(this); }
  dispose(): void { disposeOwner(this); }
}

function flush(): void {
  if (flushing) return; // the running loop picks up effects queued by effects
  flushing = true;
  let error: unknown = null;
  try {
    for (let i = 0; i < queue.length; i++) {
      if (i > 1_000_000) throw new Error('vellum: effects keep re-triggering each other');
      const e = queue[i];
      if (e.state === CLEAN || e.disposed) continue;
      try {
        runTop(e);
      } catch (err) {
        error ??= err;
      }
    }
  } finally {
    queue.length = 0;
    flushing = false;
  }
  if (error) throw error;
}

/** Run stale owners from the top down, so a parent that re-runs disposes children before they run. */
function runTop(node: Computation): void {
  const chain: Computation[] = [node];
  for (let o = node.owner; o; o = o.owner) {
    if (o instanceof Computation && o.state !== CLEAN) chain.push(o);
  }
  for (let i = chain.length - 1; i >= 0; i--) chain[i].update();
}

// ---------------- public API ----------------

/** A reactive value. Call it to read (tracked), `.set()` to write, `.peek()` to read untracked. */
export function signal<T>(initial: T, opts?: SignalOptions<T>): Signal<T> {
  const s = new SignalState<T>(initial, opts?.equals === undefined ? defaultEquals : opts.equals);
  const get = (() => {
    if (Listener) track(s);
    return s.value;
  }) as Signal<T>;
  get.peek = () => s.value;
  get.set = (v) => {
    s.write(typeof v === 'function' ? (v as (prev: T) => T)(s.value) : v);
    return s.value;
  };
  return get;
}

/** A derived value: lazy (computed on first read), cached, and recomputed only when a source changed. */
export function computed<T>(fn: () => T, opts?: SignalOptions<T>): Accessor<T> {
  const c = new Computation<T>(fn, false, opts?.equals === undefined ? defaultEquals : opts.equals);
  const get = (() => c.read()) as Accessor<T>;
  get.peek = () => untrack(get);
  return get;
}

/**
 * Run `fn` now and again whenever something it read changes. Dependencies are re-tracked each
 * run. Effects (and computeds) created inside belong to it and are disposed before it re-runs.
 * Returns a function that disposes the effect.
 */
export function effect(fn: () => void): () => void {
  const c = new Computation<void>(fn, true, false);
  // Writes made during the first run take effect after it, like writes inside a batch.
  batchDepth++;
  try {
    c.update();
  } finally {
    if (--batchDepth === 0) flush();
  }
  return () => c.dispose();
}

/** Register a function to run when the current effect re-runs or the current scope is disposed. */
export function onCleanup(fn: () => void): void {
  if (CurrentOwner) (CurrentOwner.cleanups ??= []).push(fn);
}

/** Group writes: effects run once, after the outermost batch ends. Returns what `fn` returns. */
export function batch<T>(fn: () => T): T {
  batchDepth++;
  try {
    return fn();
  } finally {
    if (--batchDepth === 0) flush();
  }
}

/** Run `fn` without tracking what it reads. */
export function untrack<T>(fn: () => T): T {
  if (!Listener) return fn();
  const prev = Listener;
  Listener = null;
  try {
    return fn();
  } finally {
    Listener = prev;
  }
}

/**
 * Open an ownership scope. Everything created inside (effects, computeds, cleanups, nested roots)
 * is disposed by the `dispose` passed to `fn`. A root created inside another scope is also
 * disposed with that scope. `fn` runs untracked.
 */
export function createRoot<T>(fn: (dispose: () => void) => T): T {
  const root = new Root();
  const prevOwner = CurrentOwner;
  const prevListener = Listener;
  CurrentOwner = root;
  Listener = null;
  try {
    return fn(() => root.dispose());
  } finally {
    CurrentOwner = prevOwner;
    Listener = prevListener;
  }
}

/** The scope that new effects and roots will belong to. */
export function getOwner(): Owner | null {
  return CurrentOwner;
}

/** Run `fn` with `owner` as the current scope (untracked). */
export function runWithOwner<T>(owner: Owner | null, fn: () => T): T {
  const prevOwner = CurrentOwner;
  const prevListener = Listener;
  CurrentOwner = owner;
  Listener = null;
  try {
    return fn();
  } finally {
    CurrentOwner = prevOwner;
    Listener = prevListener;
  }
}
