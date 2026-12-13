import type { App, FrameStats } from '../app.js';
import { text, UINode, view, type Rect } from '../core/node.js';
import type { Edges, Style } from '../core/style.js';
import { hitTest } from '../input/events.js';

/** The parts of App the inspector uses. Keeps the inspector testable without a GPU. */
export type InspectorHost = Pick<App, 'root' | 'canvas' | 'mount' | 'requestFrame' | 'onFrameStats' | 'stats'>;

export interface InspectorOptions {
  /** Toggle combo. `Mod` is Cmd on macOS and Ctrl elsewhere. Default 'Mod+Shift+I'. */
  hotkey?: string;
  /** Start open. */
  open?: boolean;
  /** How often the HUD repaints while frames are rendering, in ms. Default 250. */
  hudInterval?: number;
  /** Where the hotkey is listened for. Default: window. */
  keyTarget?: EventTarget;
}

export interface Inspector {
  readonly isOpen: boolean;
  /** Node under the pointer, or null. */
  readonly hovered: UINode | null;
  /** Pinned node (set by clicking), or null. */
  readonly selected: UINode | null;
  open(): void;
  close(): void;
  toggle(): void;
  /** Pin a node (or unpin with null). */
  select(node: UINode | null): void;
  /** Remove the overlay and every listener. The app keeps running. */
  destroy(): void;
}

export interface BoxModel {
  margin: Rect;
  border: Rect;
  padding: Rect;
  content: Rect;
}

/** Number of frames the HUD graph shows. */
export const HUD_FRAMES = 120;
/** Frame time that fills the graph (one 30 fps frame). */
const GRAPH_BUDGET_MS = 33.4;
const GRAPH_HEIGHT = 56;
const PANEL_ROWS = 16;

const COLORS = {
  margin: 'rgba(255, 170, 90, 0.38)',
  border: 'rgba(255, 224, 120, 0.55)',
  padding: 'rgba(120, 200, 120, 0.42)',
  content: 'rgba(100, 160, 255, 0.42)',
  panel: 'rgba(18, 20, 26, 0.94)',
  panelBorder: '#2b2f38',
  text: '#d7dbe3',
  muted: '#8b93a3',
  good: '#4ade80',
  warn: '#fbbf24',
  bad: '#f87171',
};

/** Rolling buffer of the most recent frame times, oldest first when read. */
export class FrameHistory {
  private buf = new Float64Array(HUD_FRAMES);
  private n = 0;
  private head = 0;

  push(ms: number): void {
    this.buf[this.head] = ms;
    this.head = (this.head + 1) % HUD_FRAMES;
    if (this.n < HUD_FRAMES) this.n++;
  }

  get length(): number { return this.n; }

  values(): number[] {
    const start = this.n < HUD_FRAMES ? 0 : this.head;
    const out: number[] = [];
    for (let i = 0; i < this.n; i++) out.push(this.buf[(start + i) % HUD_FRAMES]);
    return out;
  }
}

type Edge4 = [top: number, right: number, bottom: number, left: number];

function edgeTuple(v: Edges | undefined): Edge4 {
  if (v === undefined) return [0, 0, 0, 0];
  if (typeof v === 'number') return [v, v, v, v];
  return v;
}

/**
 * The four CSS-style boxes of a node in canvas coordinates: margin box, border box, padding box
 * and content box. Uses the node's painted position (`abs`), so translate and scroll are included.
 */
export function boxModel(node: UINode): BoxModel {
  const s = node.computed;
  const a = node.abs;
  const [mt, mr, mb, ml] = edgeTuple(s.margin);
  const [pt, pr, pb, pl] = edgeTuple(s.padding);
  const bw = s.borderWidth ?? 0;
  const border = { x: a.x, y: a.y, width: a.width, height: a.height };
  const margin = { x: a.x - ml, y: a.y - mt, width: a.width + ml + mr, height: a.height + mt + mb };
  const padding = {
    x: a.x + bw, y: a.y + bw,
    width: Math.max(0, a.width - 2 * bw), height: Math.max(0, a.height - 2 * bw),
  };
  const content = {
    x: padding.x + pl, y: padding.y + pt,
    width: Math.max(0, padding.width - pl - pr), height: Math.max(0, padding.height - pt - pb),
  };
  return { margin, border, padding, content };
}

/** 'root > view#4 > text#9' from the root down to the node. */
export function pathOf(node: UINode, root: UINode): string {
  const parts: string[] = [];
  for (let n: UINode | null = node; n; n = n.parent) {
    parts.unshift(n === root ? 'root' : `${n.kind}#${n.id}`);
    if (n === root) break;
  }
  return parts.join(' > ');
}

const STYLE_KEYS: (keyof Style)[] = [
  'display', 'position', 'width', 'height', 'flexDirection', 'padding', 'margin', 'borderWidth',
  'overflow', 'backgroundColor', 'color', 'fontSize', 'opacity',
];

function fmtNum(n: number): string { return Number.isInteger(n) ? String(n) : n.toFixed(1); }

function fmtValue(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (typeof x === 'number' ? Number(x.toFixed(2)) : String(x))).join(', ')}]`;
  return String(v);
}

/** Lines for the inspector's side panel: identity, geometry, computed style and path. */
export function describeNode(node: UINode, root: UINode): string[] {
  const s = node.computed;
  const lines: string[] = [];
  lines.push(`${node.kind} #${node.id}${node.name ? ` "${node.name}"` : ''}`);
  if (node.kind === 'text') lines.push(`text: ${JSON.stringify(node.text.slice(0, 60))}`);
  if (node.label) lines.push(`label: ${node.label}`);
  if (node.role) lines.push(`role: ${node.role}`);
  const l = node.layout;
  lines.push(`layout (in parent)  x ${fmtNum(l.x)}  y ${fmtNum(l.y)}  ${fmtNum(l.width)} × ${fmtNum(l.height)}`);
  const a = node.abs;
  lines.push(`on screen           x ${fmtNum(a.x)}  y ${fmtNum(a.y)}  ${fmtNum(a.width)} × ${fmtNum(a.height)}`);
  for (const k of STYLE_KEYS) {
    const v = s[k];
    if (v !== undefined) lines.push(`${k}: ${fmtValue(v)}`);
  }
  lines.push(`path: ${pathOf(node, root)}`);
  return lines.slice(0, PANEL_ROWS);
}

export interface Hotkey {
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

/** Parse 'Mod+Shift+I', 'Ctrl+K', 'Mod++' and similar. */
export function parseHotkey(combo: string): Hotkey {
  const trimmed = combo.trim();
  const endsWithPlus = trimmed.endsWith('++');
  const parts = (endsWithPlus ? trimmed.slice(0, -2) : trimmed).split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  const key = endsWithPlus ? '+' : (parts.pop() ?? '');
  const has = (m: string) => parts.includes(m);
  return {
    key,
    mod: has('mod'),
    ctrl: has('ctrl'),
    meta: has('meta') || has('cmd'),
    alt: has('alt') || has('option'),
    shift: has('shift'),
  };
}

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** True when a keyboard event matches the parsed hotkey. */
export function matchesHotkey(h: Hotkey, e: KeyLike, mac: boolean): boolean {
  const wantCtrl = h.ctrl || (h.mod && !mac);
  const wantMeta = h.meta || (h.mod && mac);
  return e.key.toLowerCase() === h.key
    && e.ctrlKey === wantCtrl
    && e.metaKey === wantMeta
    && e.altKey === h.alt
    && e.shiftKey === h.shift;
}

function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
}

function inside(r: Rect, x: number, y: number): boolean {
  return x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}

interface Overlay {
  overlay: UINode;
  margin: UINode;
  border: UINode;
  padding: UINode;
  content: UINode;
  panel: UINode;
  rows: UINode[];
  hud: UINode;
  hudLines: UINode[];
  bars: UINode[];
}

function buildOverlay(): Overlay {
  const box = (color: string) => view({ position: 'absolute', backgroundColor: color, pointerEvents: 'none', display: 'none' });
  const margin = box(COLORS.margin);
  const border = box(COLORS.border);
  const padding = box(COLORS.padding);
  const content = box(COLORS.content);

  const rowStyle: Style = { color: COLORS.text, fontSize: 12, lineHeight: 16, pointerEvents: 'none' };
  const rows = Array.from({ length: PANEL_ROWS }, () => text('', rowStyle));
  const panel = view({
    position: 'absolute', right: 12, top: 12, width: 360, padding: 12, gap: 3,
    backgroundColor: COLORS.panel, borderRadius: 10, borderWidth: 1, borderColor: COLORS.panelBorder,
    pointerEvents: 'auto', display: 'none',
  }, [
    text('Inspector  ·  click a node to pin it, Esc to unpin', { color: COLORS.muted, fontSize: 11, lineHeight: 14, pointerEvents: 'none' }),
    ...rows,
  ]);

  const bars = Array.from({ length: HUD_FRAMES }, () =>
    view({ width: 2, height: 1, flexShrink: 0, backgroundColor: COLORS.good, pointerEvents: 'none' }));
  const hudLines = [
    text('', { color: COLORS.text, fontSize: 12, lineHeight: 16, whiteSpace: 'nowrap', pointerEvents: 'none' }),
    text('', { color: COLORS.muted, fontSize: 11, lineHeight: 15, whiteSpace: 'nowrap', pointerEvents: 'none' }),
  ];
  const hud = view({
    position: 'absolute', left: 12, bottom: 12, width: 2 * HUD_FRAMES + 24, padding: 12, gap: 6,
    backgroundColor: COLORS.panel, borderRadius: 10, borderWidth: 1, borderColor: COLORS.panelBorder,
    pointerEvents: 'none',
  }, [
    ...hudLines,
    view({ flexDirection: 'row', alignItems: 'end', height: GRAPH_HEIGHT, pointerEvents: 'none' }, bars),
  ]);

  const overlay = view({
    position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', pointerEvents: 'none',
  }, [margin, border, padding, content, panel, hud]);

  return { overlay, margin, border, padding, content, panel, rows, hud, hudLines, bars };
}

/**
 * Attach a devtools inspector to an app. Closed, it costs nothing: one keydown listener and no
 * frames. Open, it adds an absolutely positioned overlay as the last child of `app.root`. Absolute
 * children are laid out after the flow, so the inspected tree's layout does not change.
 */
export function attachInspector(app: InspectorHost, opts: InspectorOptions = {}): Inspector {
  const hotkey = parseHotkey(opts.hotkey ?? 'Mod+Shift+I');
  const mac = isMac();
  const hudInterval = opts.hudInterval ?? 250;
  const keyTarget: EventTarget | undefined = opts.keyTarget ?? (typeof window !== 'undefined' ? window : undefined);
  const { canvas, root } = app;
  const ui = buildOverlay();
  const history = new FrameHistory();

  let isOpen = false;
  let hovered: UINode | null = null;
  let selected: UINode | null = null;
  let hudDirty = true;
  /** The next frame was requested by the HUD itself: it must not mark the HUD dirty again. */
  let hudFrame = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let unsubscribe: (() => void) | null = null;

  const originalMount = app.mount;
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const inPanel = (x: number, y: number) => ui.panel.painted && inside(ui.panel.abs, x, y);
  /** The app node under a point, ignoring the overlay itself. */
  const nodeAt = (x: number, y: number): UINode | null | undefined => {
    const hit = hitTest(root, x, y);
    if (hit && ui.overlay.contains(hit)) return undefined; // over the overlay: keep the current state
    return hit;
  };

  function place(): void {
    if (root.children[root.children.length - 1] === ui.overlay) return;
    ui.overlay.remove();
    root.appendChild(ui.overlay);
  }

  function paintBoxes(target: UINode | null): void {
    const hide = { display: 'none' } as Partial<Style>;
    if (!target || !target.painted) {
      for (const n of [ui.margin, ui.border, ui.padding, ui.content]) n.setStyle(hide);
      return;
    }
    const m = boxModel(target);
    const position = (n: UINode, r: Rect) => n.setStyle({
      display: 'flex', left: r.x, top: r.y, width: Math.max(0, r.width), height: Math.max(0, r.height),
    });
    position(ui.margin, m.margin);
    position(ui.border, m.border);
    position(ui.padding, m.padding);
    position(ui.content, m.content);
  }

  function render(): void {
    if (selected && !root.contains(selected)) selected = null;
    const target = selected ?? hovered;
    paintBoxes(target);
    const lines = target
      ? describeNode(target, root)
      : ['Hover a node to inspect it.', 'Click to pin it. Esc unpins, Esc again closes.'];
    ui.panel.setStyle({ display: 'flex' });
    for (let i = 0; i < ui.rows.length; i++) ui.rows[i].text = lines[i] ?? '';
    app.requestFrame();
  }

  function paintHud(): void {
    const s = app.stats;
    ui.hudLines[0].text = `${s.fps.toFixed(0)} fps   ${s.frameMs.toFixed(2)} ms frame   ${s.layoutMs.toFixed(2)} ms layout`;
    ui.hudLines[1].text = `${s.instances.toLocaleString()} instances   ${s.drawCalls} draw calls   ${s.backend}`;
    const vals = history.values();
    const pad = HUD_FRAMES - vals.length;
    for (let i = 0; i < HUD_FRAMES; i++) {
      const v = i < pad ? 0 : vals[i - pad];
      const h = Math.max(1, Math.min(GRAPH_HEIGHT, (v / GRAPH_BUDGET_MS) * GRAPH_HEIGHT));
      const color = v > GRAPH_BUDGET_MS ? COLORS.bad : v > 16.7 ? COLORS.warn : COLORS.good;
      ui.bars[i].setStyle({ height: h, backgroundColor: color });
    }
  }

  const onFrame = (s: FrameStats): void => {
    history.push(s.frameMs);
    if (hudFrame) hudFrame = false;
    else hudDirty = true;
  };

  function tickHud(): void {
    if (!isOpen || !hudDirty) return;
    hudDirty = false;
    paintHud();
    hudFrame = true;
    app.requestFrame();
  }

  function open(): void {
    if (isOpen) return;
    isOpen = true;
    place();
    hudDirty = true;
    unsubscribe = app.onFrameStats(onFrame);
    timer = setInterval(tickHud, hudInterval);
    render();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    hovered = null;
    selected = null;
    ui.overlay.remove();
    unsubscribe?.();
    unsubscribe = null;
    if (timer !== null) clearInterval(timer);
    timer = null;
    app.requestFrame();
  }

  function select(node: UINode | null): void {
    selected = node;
    render();
  }

  // Keep the overlay on top when the app replaces its children.
  app.mount = (...nodes: UINode[]) => {
    originalMount.apply(app, nodes);
    if (isOpen) place();
  };

  const onKey = (e: Event) => {
    const k = e as KeyboardEvent;
    if (matchesHotkey(hotkey, k, mac)) {
      k.preventDefault();
      if (isOpen) close(); else open();
      return;
    }
    if (isOpen && k.key === 'Escape') {
      if (selected) select(null); else close();
    }
  };

  const onMove = (e: Event) => {
    if (!isOpen) return;
    const p = local(e as PointerEvent);
    if (inPanel(p.x, p.y)) return;
    const hit = nodeAt(p.x, p.y);
    if (hit === undefined) return;
    if (hit !== hovered) {
      hovered = hit;
      render();
    }
  };

  const onLeave = () => {
    if (!isOpen || hovered === null) return;
    hovered = null;
    render();
  };

  // Capture phase on the canvas runs before the app's own listeners: while inspecting, clicks pin
  // nodes and do not reach the app's buttons.
  const onDown = (e: Event) => {
    if (!isOpen) return;
    e.stopImmediatePropagation();
    const p = local(e as PointerEvent);
    if (inPanel(p.x, p.y)) return;
    const hit = nodeAt(p.x, p.y);
    if (hit !== undefined) select(hit);
  };
  const onUp = (e: Event) => {
    if (isOpen) e.stopImmediatePropagation();
  };

  keyTarget?.addEventListener('keydown', onKey);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('pointerdown', onDown, { capture: true });
  canvas.addEventListener('pointerup', onUp, { capture: true });

  let destroyed = false;
  const inspector: Inspector = {
    get isOpen() { return isOpen; },
    get hovered() { return hovered; },
    get selected() { return selected; },
    open,
    close,
    toggle() { if (isOpen) close(); else open(); },
    select,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      close();
      keyTarget?.removeEventListener('keydown', onKey);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointerdown', onDown, { capture: true });
      canvas.removeEventListener('pointerup', onUp, { capture: true });
      app.mount = originalMount;
    },
  };

  if (opts.open) open();
  return inspector;
}
