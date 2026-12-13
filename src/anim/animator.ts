import type { UINode } from '../core/node.js';
import { parseColor, type ColorInput, type RGBA, type Style } from '../core/style.js';

export type Easing = (t: number) => number;

export const easings = {
  linear: (t: number) => t,
  easeInCubic: (t: number) => t * t * t,
  easeOutCubic: (t: number) => 1 - (1 - t) ** 3,
  easeInOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  easeOutBack: (t: number) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
  },
} satisfies Record<string, Easing>;

export interface TweenOptions {
  duration?: number;
  delay?: number;
  easing?: Easing | keyof typeof easings;
}

export interface SpringOptions {
  spring: { stiffness?: number; damping?: number; mass?: number } | true;
  delay?: number;
}

export type AnimateOptions = TweenOptions | SpringOptions;

const COLOR_KEYS = new Set<keyof Style>(['backgroundColor', 'borderColor', 'color', 'shadowColor']);
const NUMBER_DEFAULTS: Partial<Record<keyof Style, number>> = { opacity: 1, scale: 1, scaleX: 1, scaleY: 1 };

/** Style keys whose values can be interpolated. */
export type AnimatableStyle = Pick<Style,
  'opacity' | 'translateX' | 'translateY' | 'scale' | 'scaleX' | 'scaleY' | 'rotate' | 'width' | 'height' | 'left' | 'top' | 'right' | 'bottom'
  | 'borderRadius' | 'borderWidth' | 'shadowBlur' | 'shadowOffsetX' | 'shadowOffsetY' | 'shadowSpread'
  | 'gap' | 'flexGrow' | 'fontSize' | 'backgroundColor' | 'borderColor' | 'color' | 'shadowColor'>;

interface Track {
  key: keyof Style;
  color: boolean;
  from: number[];
  to: number[];
  value: number[];
  velocity: number[];
  /** Per component: the motion's size, which sets when a spring counts as settled. */
  span: number[];
  start: number;
  delay: number;
  duration: number;
  easing: Easing;
  spring: { stiffness: number; damping: number; mass: number } | null;
  lastTime: number;
  /** The style value this track last wrote: anything else there means someone set it directly. */
  written: unknown;
  resolve: (finished: boolean) => void;
}

/** What a node currently shows for a key it may not set itself (inherited, or sized by layout). */
function currentValue(node: UINode, key: keyof Style): unknown {
  const own = node.style[key];
  if (own !== undefined) return own;
  if (key === 'width' && node.layout.width > 0) return node.layout.width;
  if (key === 'height' && node.layout.height > 0) return node.layout.height;
  return node.computed[key];
}

function toVector(key: keyof Style, v: unknown, color: boolean): number[] | null {
  if (color) {
    const c = parseColor(v as ColorInput | undefined);
    return [c[0], c[1], c[2], c[3]];
  }
  if (v === undefined) return [NUMBER_DEFAULTS[key] ?? 0];
  if (typeof v === 'number') return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === 'number')) return v as number[];
  return null; // 'auto', percentages: cannot interpolate
}

function fromVector(t: Track, v: number[]): unknown {
  if (t.color) return [v[0], v[1], v[2], v[3]] as RGBA;
  if (t.from.length === 1 && t.to.length === 1) return v[0];
  return [...v];
}

/**
 * Drives tweens and springs on style properties. The App ticks it every frame while
 * anything is running, so an idle UI costs nothing.
 */
export class Animator {
  private tracks = new Map<UINode, Map<keyof Style, Track>>();

  get active(): boolean {
    return this.tracks.size > 0;
  }

  /** Animate style values on a node. Resolves true when finished, false if interrupted. */
  animate(node: UINode, to: AnimatableStyle, opts: AnimateOptions = {}, now = performance.now()): Promise<boolean> {
    const promises: Promise<boolean>[] = [];
    const immediate: Partial<Style> = {};
    let byKey = this.tracks.get(node);
    for (const k in to) {
      const key = k as keyof Style;
      const color = COLOR_KEYS.has(key);
      const target = toVector(key, (to as Style)[key], color);
      const prev = byKey?.get(key);
      const from = prev ? prev.value : toVector(key, currentValue(node, key), color);
      if (!target || !from || from.length !== target.length) {
        // Not interpolable ('auto', percentages): set it now, and stop any tween on that key.
        if (prev) { prev.resolve(false); byKey!.delete(key); }
        (immediate as Record<string, unknown>)[key] = (to as Style)[key];
        continue;
      }
      let spring: Track['spring'] = null;
      let duration = 300, easing: Easing = easings.easeOutCubic;
      if ('spring' in opts) {
        const sp = opts.spring === true ? {} : opts.spring;
        spring = { stiffness: sp.stiffness ?? 170, damping: sp.damping ?? 26, mass: sp.mass ?? 1 };
      } else {
        duration = opts.duration ?? 300;
        easing = typeof opts.easing === 'function' ? opts.easing : easings[opts.easing ?? 'easeOutCubic'];
      }
      if (prev) prev.resolve(false);
      if (!byKey) this.tracks.set(node, (byKey = new Map()));
      const velocity = prev?.spring && spring ? [...prev.velocity] : from.map(() => 0);
      // A spring retargeted near where it already is still carries its velocity: size the settle
      // tolerance by that too (distance over ~100 ms), or it would chase micro-errors for ages.
      const span = target.map((v, i) => Math.max(1e-3, Math.abs(v - from[i]), Math.abs(velocity[i]) * 0.1));
      promises.push(new Promise<boolean>((resolve) => {
        byKey!.set(key, {
          key, color, from: [...from], to: target, value: [...from], velocity, span,
          start: now, delay: opts.delay ?? 0, duration, easing, spring, lastTime: now, resolve,
          written: prev ? prev.written : node.style[key],
        });
      }));
    }
    if (byKey && byKey.size === 0) this.tracks.delete(node);
    if (Object.keys(immediate).length) node.setStyle(immediate);
    return Promise.all(promises).then((r) => r.every(Boolean));
  }

  /** Stop animations on a node (all keys, or the given ones), leaving values where they are. */
  stop(node: UINode, keys?: (keyof Style)[]): void {
    const byKey = this.tracks.get(node);
    if (!byKey) return;
    for (const [k, t] of byKey) {
      if (!keys || keys.includes(k)) { t.resolve(false); byKey.delete(k); }
    }
    if (byKey.size === 0) this.tracks.delete(node);
  }

  /** Stop everything (e.g. the App is being destroyed): every pending promise resolves false. */
  stopAll(): void {
    for (const byKey of this.tracks.values()) for (const t of byKey.values()) t.resolve(false);
    this.tracks.clear();
  }

  /**
   * Advance every animation to `now` (ms). Returns true while anything is still running. With
   * `root`, animations on nodes no longer under it (unmounted) stop and resolve false, so a
   * removed subtree is neither kept alive nor kept rendering.
   */
  tick(now: number, root?: UINode): boolean {
    for (const [node, byKey] of this.tracks) {
      if (root && node.root() !== root) {
        for (const t of byKey.values()) t.resolve(false);
        this.tracks.delete(node);
        continue;
      }
      const patch: Record<string, unknown> = {};
      let any = false;
      for (const [key, t] of byKey) {
        // setStyle() on an animating key wins: the animation on that key is interrupted.
        if (node.style[key] !== t.written) { byKey.delete(key); t.resolve(false); continue; }
        const done = t.spring ? stepSpring(t, now) : stepTween(t, now);
        t.written = patch[key] = fromVector(t, t.value);
        any = true;
        if (done) { byKey.delete(key); t.resolve(true); }
      }
      if (any) node.setStyle(patch as Partial<Style>);
      if (byKey.size === 0) this.tracks.delete(node);
    }
    return this.active;
  }
}

function stepTween(t: Track, now: number): boolean {
  const elapsed = now - t.start - t.delay;
  if (elapsed < 0) return false;
  const p = t.duration <= 0 ? 1 : Math.min(1, elapsed / t.duration);
  const e = t.easing(p);
  for (let i = 0; i < t.value.length; i++) t.value[i] = t.from[i] + (t.to[i] - t.from[i]) * e;
  if (p >= 1) { t.value = [...t.to]; return true; }
  return false;
}

const SPRING_STEP = 1000 / 240;

function stepSpring(t: Track, now: number): boolean {
  if (now - t.start < t.delay) { t.lastTime = now; return false; }
  const { stiffness: k, damping: c, mass: m } = t.spring!;
  // Fixed substeps keep the integration stable at any frame rate; cap catch-up after a stall.
  let dt = Math.min(now - t.lastTime, 64);
  t.lastTime = now;
  while (dt > 0) {
    const h = Math.min(dt, SPRING_STEP) / 1000;
    for (let i = 0; i < t.value.length; i++) {
      const a = (-k * (t.value[i] - t.to[i]) - c * t.velocity[i]) / m;
      t.velocity[i] += a * h;
      t.value[i] += t.velocity[i] * h;
    }
    dt -= SPRING_STEP;
  }
  let settled = true;
  for (let i = 0; i < t.value.length; i++) {
    const scale = t.span[i];
    if (Math.abs(t.value[i] - t.to[i]) > scale * 1e-3 || Math.abs(t.velocity[i]) > scale * 1e-2) settled = false;
  }
  if (settled) { t.value = [...t.to]; t.velocity = t.velocity.map(() => 0); }
  return settled;
}
