// Shared, deterministic scene data and the in-page measurement harness.
// Both implementations import this file, so the visuals and the timing code are identical.

export const W = 1280;
export const H = 800;

export const C = {
  bg: '#0b0d12',
  rowAlt: '#141823',
  text: '#e6e9f2',
  muted: '#8a91a6',
  good: '#4ade80',
  warn: '#fbbf24',
  bad: '#f87171',
  // Opaque on purpose: Vellum draws a translucent border over what is behind the box, while CSS draws it over the
  // box's own background (background-clip: border-box), so a translucent border would not look the same.
  tileBorder: '#d6dae6',
};

export const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

// ---------------- list10k ----------------

export const ROWS = 10_000;
export const ROW_H = 32;
/** Pixels scrolled per rendered frame (not per ms), wrapping at the end. */
export const SCROLL_STEP = 10;
/** Scroll offset used for the equivalence screenshot. */
export const SNAPSHOT_SCROLL = 12_000;

export interface RowData {
  index: string;
  host: string;
  latency: string;
  state: 'healthy' | 'degraded' | 'down';
  color: string;
  alt: boolean;
}

export function rowData(i: number): RowData {
  const pick = (i * 7 + (i >> 3)) % 11 === 0 ? 2 : (i * 13) % 7 === 0 ? 1 : 0;
  const state = (['healthy', 'degraded', 'down'] as const)[pick];
  const color = [C.good, C.warn, C.bad][pick];
  const hash = Math.imul(i + 1, 2654435761) >>> 0;
  return {
    index: String(i + 1).padStart(5, '0'),
    host: `gpu-node-${(hash % 1_000_000).toString(16).padStart(5, '0')}.eu-west-${1 + (i % 3)}.cluster.local`,
    latency: `${8 + ((i * 37) % 192)} ms`,
    state,
    color,
    alt: i % 2 === 0,
  };
}

/** Scroll offset for frame k (k = 0, 1, ...), wrapping at the end of the scrollable range. Never repeats the start offset. */
export function scrollFor(frame: number, maxScroll: number): number {
  return maxScroll > 0 ? ((frame + 1) * SCROLL_STEP) % maxScroll : 0;
}

// ---------------- tiles2k ----------------

export const TILE_COLS = 50;
export const TILE_ROWS = 40; // 50 x 40 = 2,000
export const CELL_W = 25;
export const CELL_H = 20;
export const TILE_W = 21;
export const TILE_H = 16;
export const TILE_MARGIN = 2;
export const GRID_LEFT = 15; // (1280 - 50 * 25) / 2
/** Animation time used for the equivalence screenshot. */
export const SNAPSHOT_T = 1500;

export interface TileState { x: number; y: number; r: number; g: number; b: number; radius: number }

/** Pure function of time (ms) and tile index. Colour channels are 0..255 integers. */
export function tileState(i: number, t: number, out: TileState): TileState {
  out.x = 3 * Math.sin(t / 300 + i * 0.1);
  out.y = 2 * Math.cos(t / 410 + i * 0.13);
  const hue = (i * 3.7 + t * 0.12) % 360;
  hsl(hue, 0.65, 0.55, out);
  out.radius = 1 + 7 * (0.5 + 0.5 * Math.sin(t / 250 + i * 0.05)); // 1..8 (tile is 16 high)
  return out;
}

function hsl(h: number, s: number, l: number, out: TileState): void {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round((l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)))) * 255);
  };
  out.r = f(0); out.g = f(8); out.b = f(4);
}

// ---------------- harness ----------------

export type Scenario = 'list10k' | 'tiles2k' | 'startup';

/** What an implementation provides. All timings are taken by the harness. */
export interface Impl {
  name: 'vellum' | 'dom';
  /** Called with a callback to run once per rendered frame; returns a stop function. */
  loop(onFrame: (ts: number) => void): () => void;
  /** Apply frame k of the animation (t = ms since the animation started). */
  update(frame: number, t: number): void;
  /** Put the scene into its fixed screenshot state and resolve once it is on screen. */
  snapshot(): Promise<void>;
  /** Vellum only: JS ms spent in the framework's own frame() and frames it rendered, since the last call. */
  takeFrameWork?(): { ms: number; frames: number };
  info(): Record<string, unknown>;
}

export interface RunStats {
  frames: number;
  durationMs: number;
  fps: number;
  p50: number;
  p95: number;
  max: number;
  over16: number;
  over33: number;
  /** Mean JS ms per frame: the scene's update() plus, for Vellum, the framework's own frame() work. */
  jsMsPerFrame: number;
  updateMsPerFrame: number;
  frameworkMsPerFrame: number | null;
  /** Frames the framework itself rendered in the window (Vellum only); equals frames unless it skips some. */
  implFrames: number | null;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

declare global {
  interface Window {
    __bench: BenchApi;
  }
}

export interface BenchApi {
  scenario: Scenario;
  ready: boolean;
  error?: string;
  /** Startup timings (ms). */
  startup?: Record<string, number>;
  start(): void;
  mark(): void;
  stop(): RunStats;
  snapshot(): Promise<void>;
  info(): Record<string, unknown>;
}

export function scenarioFromUrl(): Scenario {
  const s = new URLSearchParams(location.search).get('scenario');
  if (s === 'list10k' || s === 'tiles2k' || s === 'startup') return s;
  throw new Error(`unknown scenario ${s}`);
}

/**
 * Exposes window.__bench. The Electron main process drives it:
 *   start() -> (warm-up) -> mark() -> (measured window) -> stop() -> snapshot()
 */
export function installHarness(impl: Impl, scenario: Scenario, startup: Record<string, number>): void {
  let stopLoop: (() => void) | null = null;
  let frame = 0;
  let animStart = -1;
  let measuring = false;
  let stamps: number[] = [];
  let updateMs = 0;

  const onFrame = (ts: number) => {
    if (animStart < 0) animStart = ts;
    if (measuring) stamps.push(ts);
    const u0 = performance.now();
    impl.update(frame++, ts - animStart);
    if (measuring) updateMs += performance.now() - u0;
  };

  window.__bench = {
    scenario,
    ready: true,
    startup,
    start() {
      frame = 0;
      animStart = -1;
      stopLoop = impl.loop(onFrame);
    },
    mark() {
      stamps = [];
      updateMs = 0;
      impl.takeFrameWork?.();
      measuring = true;
    },
    stop() {
      measuring = false;
      stopLoop?.();
      stopLoop = null;
      const work = impl.takeFrameWork ? impl.takeFrameWork() : null;
      const frameworkMs = work ? work.ms : null;
      const iv: number[] = [];
      for (let i = 1; i < stamps.length; i++) iv.push(stamps[i] - stamps[i - 1]);
      iv.sort((a, b) => a - b);
      const n = iv.length;
      // JS sums cover every frame callback in the window (stamps.length of them), intervals are one fewer.
      const calls = stamps.length;
      const durationMs = n > 0 ? stamps[stamps.length - 1] - stamps[0] : 0;
      return {
        frames: calls,
        durationMs,
        fps: durationMs > 0 ? (n * 1000) / durationMs : 0,
        p50: percentile(iv, 50),
        p95: percentile(iv, 95),
        max: n ? iv[n - 1] : NaN,
        over16: iv.filter((d) => d > 16.7).length,
        over33: iv.filter((d) => d > 33.4).length,
        updateMsPerFrame: calls ? updateMs / calls : NaN,
        frameworkMsPerFrame: frameworkMs === null ? null : calls ? frameworkMs / calls : NaN,
        jsMsPerFrame: calls ? (updateMs + (frameworkMs ?? 0)) / calls : NaN,
        implFrames: work ? work.frames : null,
      };
    },
    snapshot: () => impl.snapshot(),
    info: () => impl.info(),
  };
}

export function fail(err: unknown): void {
  console.error(err);
  const msg = String((err as Error)?.stack ?? err);
  window.__bench = { ready: false, error: msg } as BenchApi;
}

/** Resolve on the next animation frame. */
export const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));
