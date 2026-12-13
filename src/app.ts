import { Animator, type AnimatableStyle, type AnimateOptions } from './anim/animator.js';
import { markTreeLayoutDirty, resolveStyles, UINode, type NodeHost } from './core/node.js';
import { parseColor, type ColorInput, type RGBA, type Style } from './core/style.js';
import { TextSelection } from './text/selection.js';
import { dispatch, InputManager, UIEvent } from './input/events.js';
import { TextBridge } from './input/textbridge.js';
import { AccessibilityMirror } from './a11y.js';
import type { TextMeasurer } from './text/text.js';
import { isOverlayLayer } from './widgets/overlay.js';
import { computeLayout } from './layout/flex.js';
import { buildDrawList, DrawList } from './render/drawlist.js';
import type { BackendKind, Renderer } from './render/renderer.js';
import { createWebGL2Renderer } from './render/webgl2.js';
import { createWebGPURenderer } from './render/webgpu.js';
import { GlyphAtlas } from './text/atlas.js';

export interface AppOptions {
  /** 'auto' tries WebGPU first and falls back to WebGL2. */
  backend?: 'auto' | BackendKind;
  /** Colour the canvas is cleared to each frame. */
  background?: ColorInput;
  /** Style for the root node, which always fills the canvas. */
  rootStyle?: Style;
  /** Override the device pixel ratio (defaults to window.devicePixelRatio). */
  dpr?: number;
  /** Glyph atlas edge in texels. */
  atlasSize?: number;
  /** Called after every rendered frame. */
  onFrame?: (stats: FrameStats) => void;
  /** Keep an invisible DOM mirror for screen readers (default true). */
  accessibility?: boolean;
  /** Accessible name for the whole canvas UI. */
  label?: string;
  /** Highlight behind selected text (nodes with `userSelect: 'text'`). */
  selectionColor?: ColorInput;
}

export interface FrameStats {
  backend: BackendKind;
  /** Rendered frames per second, averaged; only meaningful while something animates. */
  fps: number;
  frameMs: number;
  layoutMs: number;
  buildMs: number;
  submitMs: number;
  instances: number;
  drawCalls: number;
  frames: number;
  /** Whether layout ran this frame (false = paint-only frame). */
  didLayout: boolean;
}

async function createRenderer(canvas: HTMLCanvasElement, backend: AppOptions['backend'], atlasSize: number): Promise<Renderer> {
  if (backend !== 'webgl2') {
    const r = await createWebGPURenderer(canvas, atlasSize).catch((e) => {
      console.warn('vellum: WebGPU unavailable', e);
      return null;
    });
    if (r) return r;
    if (backend === 'webgpu') throw new Error('vellum: WebGPU was requested but is not available');
  }
  const r = createWebGL2Renderer(canvas, atlasSize);
  if (!r) throw new Error('vellum: neither WebGPU nor WebGL2 is available');
  return r;
}

/**
 * Mounts a node tree on a canvas and renders it on the GPU.
 * Frames are only produced when something changed (style, layout, scroll, hover, animation),
 * so an idle window costs no GPU time.
 */
export class App implements NodeHost {
  readonly root: UINode;
  readonly animator = new Animator();
  readonly input: InputManager;
  readonly atlas: GlyphAtlas;
  readonly drawList = new DrawList();
  readonly stats: FrameStats;
  private frameListeners = new Set<(stats: FrameStats) => void>();

  private renderer: Renderer;
  private width = 0;
  private height = 0;
  private dpr: number;
  private background: ColorInput;
  private layoutDirty = true;
  private scheduled = false;
  /** Something changed since the last rendered frame. */
  private dirty = false;
  private inFrame = false;
  private destroyed = false;
  private recreating = false;
  private lastFrameTime = 0;
  private canvasLeft = 0;
  private canvasTop = 0;
  private cleanup: (() => void)[] = [];
  readonly textBridge?: TextBridge;
  readonly a11y?: AccessibilityMirror;

  static async create(canvas: HTMLCanvasElement, opts: AppOptions = {}): Promise<App> {
    const atlasSize = opts.atlasSize ?? 2048;
    const renderer = await createRenderer(canvas, opts.backend ?? 'auto', atlasSize);
    return new App(canvas, renderer, opts);
  }

  private constructor(readonly canvas: HTMLCanvasElement, renderer: Renderer, private opts: AppOptions) {
    this.renderer = renderer;
    renderer.onLost = () => this.recover();
    this.dpr = opts.dpr ?? window.devicePixelRatio ?? 1;
    this.atlas = new GlyphAtlas(this.dpr, opts.atlasSize ?? 2048);
    this.background = opts.background ?? '#ffffff';
    this.root = new UINode('view', { width: '100%', height: '100%', ...opts.rootStyle });
    this.root.name = 'root';
    this.root._host = this;
    this.input = new InputManager(() => this.root);
    this.selection = new TextSelection(() => this.root, () => this.atlas);
    this.selection.onChange = () => this.requestFrame();
    this.input.selection = this.selection;
    this.input.writeClipboard = (t) => { void navigator.clipboard?.writeText(t).catch(() => {}); };
    this.selectionColor = parseColor(opts.selectionColor ?? 'rgba(124,140,255,0.38)');
    if (typeof document !== 'undefined') {
      this.textBridge = new TextBridge(canvas);
      if (opts.accessibility !== false) {
        this.a11y = new AccessibilityMirror(canvas, () => this.root, this.input, opts.label ?? document.title ?? 'Application');
      }
    }
    this.input.onFocusChange = (n) => { this.a11y?.focusChanged(n); this.requestFrame(); };
    this.stats = {
      backend: renderer.kind, fps: 0, frameMs: 0, layoutMs: 0, buildMs: 0, submitMs: 0,
      instances: 0, drawCalls: 0, frames: 0, didLayout: false,
    };
    this.attach();
    this.measure();
    this.requestFrame();
  }

  get backend(): BackendKind { return this.renderer.kind; }

  /** Selected text in `userSelect: 'text'` nodes: `app.selection.text()`, `.clear()`, `.selectNode(n)`. */
  readonly selection: TextSelection;
  private selectionColor: RGBA;
  /**
   * Subscribe to every rendered frame, in addition to `onFrame`. Listeners run after the frame is
   * submitted and must not change the tree synchronously (their changes land on the next frame).
   * Returns an unsubscribe function. Used by the devtools inspector.
   */
  onFrameStats(fn: (stats: FrameStats) => void): () => void {
    this.frameListeners.add(fn);
    return () => { this.frameListeners.delete(fn); };
  }

  /** Glyph metrics that match what gets drawn. */
  get measurer(): TextMeasurer { return this.atlas; }

  /** Move keyboard focus to a node (or clear it). */
  /** The node with keyboard focus, if any. */
  get focusedNode(): UINode | null { return this.input.focused; }

  focus(node: UINode | null): void {
    if (node) keyboardOwner = this;
    this.input.focus(node);
  }

  /** NodeHost hook: a subtree is leaving the tree. */
  detach(node: UINode): void {
    this.input.detach(node);
  }

  /** Text metrics changed under the whole tree (web font loaded, DPR change): rebuild glyphs and layout. */
  private textMetricsChanged(): void {
    this.atlas.clear();
    markTreeLayoutDirty(this.root);
    this.invalidate(true);
  }

  private unsettledFrames = 0;

  /** Replace what is mounted under the root. */
  mount(...nodes: UINode[]): void {
    // Open overlays (menus, dialogs, tooltips) stay on top of the new UI.
    this.root.setChildren([...nodes, ...this.root.children.filter(isOverlayLayer)]);
  }

  setBackground(c: ColorInput): void {
    this.background = c;
    this.invalidate(false);
  }

  animate(node: UINode, to: AnimatableStyle, opts?: AnimateOptions): Promise<boolean> {
    const p = this.animator.animate(node, to, opts);
    this.requestFrame();
    return p;
  }

  invalidate(needsLayout: boolean): void {
    if (needsLayout) this.layoutDirty = true;
    // Changes made while the frame is being built are picked up by that same frame.
    if (!this.inFrame) this.requestFrame();
  }

  /** Render a frame soon (on the next animation frame, or this one if a callback is already queued). */
  requestFrame(): void {
    this.dirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled || this.destroyed) return;
    this.scheduled = true;
    requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    this.scheduled = false;
    if (this.destroyed) return;
    if (this.renderer.lost) { this.recover(); return; }
    // A keep-alive callback (see the end of this method) that found nothing to do: go idle.
    if (!this.dirty && !this.animator.active) { this.lastFrameTime = 0; return; }
    this.dirty = false;
    const t0 = performance.now();
    this.inFrame = true;

    this.animator.tick(now, this.root);
    resolveStyles(this.root);
    // A focused node that was hidden (display: 'none' on it or an ancestor) or removed loses
    // focus, like the DOM, so keys stop reaching something nobody can see.
    const f = this.input.focused;
    if (f && !isShown(f, this.root)) {
      this.input.focus(null);
      resolveStyles(this.root); // blur handlers may have changed styles
    }

    let didLayout = false;
    // Resize/layout handlers may change styles (e.g. a virtual list adding rows): settle within this frame.
    for (let pass = 0; pass < 4 && (this.layoutDirty || this.root._layoutDirty); pass++) {
      didLayout = true;
      this.layoutDirty = false;
      if (pass > 0) resolveStyles(this.root);
      const ev = computeLayout(this.root, this.width, this.height, this.atlas);
      for (const n of ev.resized) dispatch(new UIEvent('resize', n), false);
      for (const n of ev.laidOut) dispatch(new UIEvent('layout', n), false);
      resolveStyles(this.root);
    }
    // Handlers kept changing layout: paint what we have and continue next frame rather than stall.
    const unsettled = this.layoutDirty || this.root._layoutDirty;
    if (unsettled && ++this.unsettledFrames === 30) {
      console.warn('vellum: layout did not settle for 30 frames; a resize/layout handler keeps changing sizes');
    } else if (!unsettled) {
      this.unsettledFrames = 0;
    }
    const t1 = performance.now();

    const sel = this.selection.isEmpty ? undefined : { rangeOf: (n: UINode) => this.selection.rangeOf(n), color: this.selectionColor };
    const buildOpts = { width: this.width, height: this.height, dpr: this.dpr, glyphs: this.atlas, selection: sel };
    this.atlas.beginFrame();
    // If the atlas overflowed mid-build (evicted, or grew), quads emitted earlier point at stale
    // texels: rebuild. The atlas evicts once, then grows, so this converges in a few passes.
    for (let i = 0; i < 4; i++) {
      const gen = this.atlas.generation;
      buildDrawList(this.root, this.drawList, buildOpts);
      if (this.atlas.generation === gen) break;
    }
    const t2 = performance.now();

    this.renderer.render(this.drawList, this.atlas, { width: this.width, height: this.height, dpr: this.dpr }, parseColor(this.background));
    this.textBridge?.afterPaint();
    const t3 = performance.now();
    this.inFrame = false;

    const s = this.stats;
    if (this.lastFrameTime > 0) {
      const dt = now - this.lastFrameTime;
      if (dt > 0 && dt < 250) s.fps = s.fps === 0 ? 1000 / dt : s.fps * 0.9 + (1000 / dt) * 0.1;
    }
    this.lastFrameTime = now;
    s.frameMs = t3 - t0;
    s.layoutMs = t1 - t0;
    s.buildMs = t2 - t1;
    s.submitMs = t3 - t2;
    s.instances = this.drawList.count;
    s.drawCalls = this.renderer.drawCalls;
    s.frames++;
    s.didLayout = didLayout;

    // Things may have moved under a still pointer.
    this.input.refreshHover();
    this.a11y?.schedule();
    this.canvas.style.cursor = this.input.cursor;
    if (this.animator.active || unsettled) this.requestFrame();
    // Stay queued for one more frame. App code that updates from its own requestAnimationFrame loop
    // invalidates inside a rAF callback; a request made there would land a frame late, so Vellum
    // would only draw every other frame. Already queued, the update renders in the same frame.
    // If nothing changes by then, that callback returns at once and the loop goes idle.
    else this.schedule();
    this.opts.onFrame?.(s);
    for (const fn of this.frameListeners) fn(s);
  };

  private recoverAttempts = 0;

  /** Rebuild the renderer after the GPU context is lost. Runs even if the UI is idle. */
  private recover(): void {
    if (this.recreating || this.destroyed) return;
    this.recreating = true;
    const old = this.renderer;
    (old.whenRestorable?.() ?? Promise.resolve())
      .then(() => createRenderer(this.canvas, old.kind, this.atlas.size))
      .then((r) => {
        this.recreating = false;
        if (this.destroyed) { r.destroy(); return; }
        this.renderer = r;
        r.onLost = () => this.recover();
        this.recoverAttempts = 0;
        this.stats.backend = r.kind;
        this.atlas.clear(); // re-upload every glyph to the new texture
        this.invalidate(false);
      }, (e) => {
        this.recreating = false;
        if (this.destroyed) return;
        if (++this.recoverAttempts <= 5) {
          console.warn('vellum: GPU context recovery failed, retrying', e);
          setTimeout(() => this.recover(), 500 * this.recoverAttempts);
        } else {
          console.error('vellum: could not recover the GPU context', e);
        }
      });
  }

  private measure(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.canvasLeft = rect.left;
    this.canvasTop = rect.top;
    if (rect.width !== this.width || rect.height !== this.height) {
      this.width = rect.width;
      this.height = rect.height;
      this.invalidate(true);
    }
  }

  private attach(): void {
    const c = this.canvas;
    const pos = (e: PointerEvent | WheelEvent) => ({ x: e.clientX - this.canvasLeft, y: e.clientY - this.canvasTop, native: e as Event });
    const listen = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, fn as EventListener, o);
      this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, o));
    };

    listen(c, 'pointermove', (e) => this.input.pointerMove({ ...pos(e), button: e.button, shiftKey: e.shiftKey }));
    listen(c, 'pointerdown', (e) => {
      keyboardOwner = this;
      c.setPointerCapture(e.pointerId);
      this.input.pointerDown({ ...pos(e), button: e.button, shiftKey: e.shiftKey });
    });
    // Keep the browser from moving DOM focus off the text bridge when the canvas is clicked.
    listen(c, 'mousedown', (e) => e.preventDefault());

    const keyInit = (e: KeyboardEvent) => ({
      key: e.key, code: e.code, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
      altKey: e.altKey, repeat: e.repeat, native: e as Event,
    });
    // Keys reach Vellum unless DOM focus sits in some other element of the page.
    const ours = () => {
      const ae = document.activeElement;
      // With DOM focus on the page itself, the app last pressed or focused takes the keys (two
      // apps on one page would otherwise both act on every key).
      if (!ae || ae === document.body) return keyboardOwner === null || keyboardOwner === this;
      return ae === c || !!this.textBridge?.owns(ae) || !!this.a11y?.root.contains(ae);
    };
    listen(window, 'keydown', (e) => {
      if (e.isComposing || !ours()) return;
      if (this.input.keyDown(keyInit(e))) e.preventDefault();
    });
    listen(window, 'keyup', (e) => {
      if (e.isComposing || !ours()) return;
      if (this.input.keyUp(keyInit(e))) e.preventDefault();
    });
    listen(c, 'pointerup', (e) => {
      if (c.hasPointerCapture(e.pointerId)) c.releasePointerCapture(e.pointerId);
      this.input.pointerUp({ ...pos(e), button: e.button });
    });
    listen(c, 'pointercancel', (e) => this.input.pointerCancel(pos(e)));
    listen(c, 'pointerleave', (e) => this.input.pointerLeave(pos(e)));
    // Edit > Copy (and any native copy) with selected canvas text and no text field focused.
    listen(window, 'copy', (e) => {
      if (!ours() || this.input.focused?.acceptsText || this.selection.isEmpty) return;
      e.clipboardData?.setData('text/plain', this.selection.text());
      e.preventDefault();
    });
    listen(c, 'wheel', (e) => {
      e.preventDefault();
      this.input.wheel({ ...pos(e), deltaX: e.deltaX, deltaY: e.deltaY }, this.height, e.deltaMode);
    }, { passive: false });

    const ro = new ResizeObserver(() => this.measure());
    ro.observe(c);
    this.cleanup.push(() => ro.disconnect());
    listen(window, 'scroll', () => this.measure(), { passive: true });

    // Follow DPR changes (moving between displays, zoom).
    if (this.opts.dpr === undefined) {
      let mq: MediaQueryList | null = null;
      const watch = () => {
        mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        mq.addEventListener('change', onDpr, { once: true });
      };
      const onDpr = () => {
        this.dpr = window.devicePixelRatio;
        this.atlas.dpr = this.dpr;
        this.textMetricsChanged();
        if (!this.destroyed) watch();
      };
      watch();
      this.cleanup.push(() => mq?.removeEventListener('change', onDpr));
    }

    // Web fonts change glyph shapes and advances once they arrive.
    if (typeof document !== 'undefined' && document.fonts) {
      const onFonts = () => this.textMetricsChanged();
      document.fonts.addEventListener('loadingdone', onFonts);
      this.cleanup.push(() => document.fonts.removeEventListener('loadingdone', onFonts));
    }
  }

  destroy(): void {
    // Blur first so widgets release the text bridge and their timers while still mounted.
    this.input.focus(null);
    this.destroyed = true;
    if (keyboardOwner === this) keyboardOwner = null;
    this.animator.stopAll();
    this.frameListeners.clear();
    for (const fn of this.cleanup) fn();
    this.root._host = null;
    this.textBridge?.destroy();
    this.a11y?.destroy();
    this.renderer.destroy();
  }
}

function isShown(n: UINode, root: UINode): boolean {
  let x: UINode | null = n;
  for (; x && x !== root; x = x.parent) if (x.computed.display === 'none') return false;
  return x === root;
}

/** The App that last got a pointer press or focus: it owns keys typed while the page body has DOM focus. */
let keyboardOwner: App | null = null;

/** Shorthand for App.create. */
export function createApp(canvas: HTMLCanvasElement, opts?: AppOptions): Promise<App> {
  return App.create(canvas, opts);
}
