import { INHERITED_KEYS, LAYOUT_KEYS, touchesLayout, type Style } from './style.js';
import type { Affine } from './affine.js';
import { UIEvent, type UIEventType } from '../input/events.js';
import type { AnimatableStyle, AnimateOptions } from '../anim/animator.js';
import type { TextMeasurer } from '../text/text.js';

export type NodeKind = 'view' | 'text' | 'image';
export type ImageSource = ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas;
export type EventHandler = (e: UIEvent) => void;

export interface Rect { x: number; y: number; width: number; height: number }
export interface TextLine { text: string; width: number }

/** Whatever owns a tree (normally the App). Nodes tell it when they need a new layout or paint. */
export interface NodeHost {
  invalidate(needsLayout: boolean): void;
  animate?(node: UINode, to: AnimatableStyle, opts?: AnimateOptions): Promise<boolean>;
  /** Text measurement matching what gets drawn (the App's glyph atlas). */
  readonly measurer?: TextMeasurer;
  /** Move keyboard focus (the App routes this through its InputManager). */
  focus?(node: UINode | null): void;
  /** A subtree is about to leave the tree: drop focus/hover/press state that points into it. */
  detach?(node: UINode): void;
  /** Hidden native text field used for typing, IME and clipboard while a text input is focused. */
  readonly textBridge?: TextBridgeLike;
  /** The node with keyboard focus, if any. */
  readonly focusedNode?: UINode | null;
}

/** What a text-editing widget needs from the platform text field. */
export interface TextBridgeLike {
  attach(client: TextBridgeClient): void;
  detach(client: TextBridgeClient): void;
  setSelection(start: number, end: number): void;
  setValue(value: string, start: number, end: number): void;
  /** Where IME popups should appear, in canvas CSS px. */
  setCaretRect(x: number, y: number, h: number): void;
}

export interface TextBridgeClient {
  /** Multi-line fields get a native <textarea> (Enter inserts a newline). */
  readonly multiline?: boolean;
  /** Single-line password field: the native field becomes type=password (secure input, no copy). */
  readonly password?: boolean;
  /** Native maxlength for typing. */
  readonly maxLength?: number;
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  /**
   * The native field changed (typing, paste, IME, keyboard selection). `direction` says which
   * end of a selection moves ('backward' = the start). Echoes of the client's own state arrive
   * too and should be ignored.
   */
  _bridgeSync(value: string, start: number, end: number, direction?: 'forward' | 'backward' | 'none'): void;
  /** The caret's on-screen rect after the last paint, so IME popups open at the caret. */
  caretRect?(): { x: number; y: number; h: number } | null;
}

let nextId = 1;

// Shared, read-only initial values: a fresh node allocates as little as possible.
/**
 * Zero stored as a double. Geometry fields hold fractions once laid out; a field that starts as a
 * small integer makes V8 change the representation and migrate every node's shape the first time
 * a fraction lands in it (measured on 70k nodes: first paint 4x slower). -0 === 0 everywhere else.
 */
const D0 = -0;
/**
 * The frozen defaults are compared by identity, so two copies of Vellum on one page (a bundler
 * pre-bundling one entry point late, npm link, a nested dependency) must share them: one copy
 * would otherwise write into the other's frozen object. Kept on a global registry slot.
 */
interface Shared {
  copies: number;
  NO_LINES: TextLine[]; NO_CLIP: [number, number, number, number]; NO_NUMS: number[];
  NO_CHILDREN: UINode[]; NO_STYLE: Style; NO_RECT: Rect;
}
const registry = globalThis as unknown as Record<symbol, Shared | undefined>;
const SHARED_KEY = Symbol.for('vellum-ui.shared');
const shared: Shared = registry[SHARED_KEY] ??= {
  copies: 0,
  NO_LINES: Object.freeze([]) as unknown as TextLine[],
  NO_CLIP: Object.freeze([0, 0, 0, 0]) as unknown as [number, number, number, number],
  NO_NUMS: Object.freeze([]) as unknown as number[],
  NO_CHILDREN: Object.freeze([]) as unknown as UINode[],
  NO_STYLE: Object.freeze({}),
  NO_RECT: Object.freeze({ x: 0, y: 0, width: 0, height: 0 }) as Rect,
};
if (++shared.copies === 2) {
  console.warn('vellum: two copies of vellum-ui are loaded on this page. Dedupe it (e.g. Vite optimizeDeps.include: [\'vellum-ui\', \'vellum-ui/jsx-runtime\'], or resolve.dedupe) so both use one copy.');
}
const NO_LINES = shared.NO_LINES;
const NO_CLIP = shared.NO_CLIP;
const NO_NUMS = shared.NO_NUMS;
const NO_CHILDREN = shared.NO_CHILDREN;
const NO_STYLE = shared.NO_STYLE;
/** Shared until a node is first painted (most nodes in a long list never are). Never written. */
export const NO_RECT: Rect = shared.NO_RECT;

export class UINode {
  readonly id = nextId++;
  readonly kind: NodeKind;
  /** Optional name, shown in debugging and handy for tests. */
  name?: string;

  parent: UINode | null = null;
  /** Read-only for users: change it with appendChild/insertBefore/removeChild/setChildren. */
  children: UINode[] = NO_CHILDREN;

  private _style: Style;
  private _hoverStyle?: Partial<Style>;
  private _activeStyle?: Partial<Style>;
  private _focusStyle?: Partial<Style>;
  private _text = '';
  private _image: ImageSource | null = null;
  naturalWidth = 0;
  naturalHeight = 0;

  /** Set on the root by the App. */
  _host: NodeHost | null = null;
  /** Effective style: inherited text props + own style + hover/active overrides. Filled by resolveStyles(). */
  computed: Style = NO_STYLE;
  _computedFrom: Style | null = null;
  _styleDirty = true;
  /** Something below this node needs its style resolved (lets resolveStyles skip clean subtrees). */
  _styleDescDirty = false;

  // ---- layout output (relative to the parent's border box, before scroll and translate) ----
  readonly layout: Rect = { x: D0, y: D0, width: D0, height: D0 };
  contentWidth = D0;
  contentHeight = D0;
  textLines: TextLine[] = NO_LINES;

  // ---- incremental layout cache (owned by the layout engine) ----
  /** Set when this node or anything below it changed geometry since its last layout. */
  _layoutDirty = true;
  /**
   * Sizes measured for given inputs, valid while the subtree is clean. A flat array of
   * [fw, fh, aw, ah, pw, ph, w, h] records (NaN = undefined): a node rarely sees more than
   * two or three input sets, and a linear scan beats hashing string keys.
   */
  _measure: number[] = NO_NUMS;
  /** Inputs of the last final layout ([] = none), same encoding. Replaced, never grown. */
  _finalKey: number[] = NO_NUMS;

  // ---- scroll state (overflow: 'scroll') ----
  scrollX = 0;
  scrollY = 0;

  // ---- paint output (absolute, after scroll and translate), used for hit-testing ----
  abs: Rect = NO_RECT;
  /** Visible clip in absolute coords [x0, y0, x1, y1]. */
  clip: [number, number, number, number] = NO_CLIP;
  /** False when culled (outside its clip) or display: none in the last paint. */
  painted = false;
  /**
   * Screen transform from the last paint when this node or an ancestor is scaled/rotated (null: none).
   * `abs` is then in untransformed layout space; map screen points through its inverse.
   */
  _tf: Affine | null = null;

  // ---- paint cache (owned by the draw list builder) ----
  /** This node or something below it was painted in the last build (lets culled subtrees be skipped). */
  _subtreePainted = false;
  /** Bounds of everything this subtree can draw, relative to the node's own top-left. */
  _inkL = D0;
  _inkT = D0;
  _inkR = D0;
  _inkB = D0;
  /** paintCache.inkEpoch when the ink bounds were measured; stale after any layout. */
  _inkEpoch = -1;
  /** A paint-only geometry change (translate, shadow, opacity) happened here or below. */
  _inkDirty = true;

  hovered = false;
  pressed = false;
  focused = false;
  /** Focused via the keyboard (like CSS :focus-visible): when the focus style shows. */
  focusVisible = false;

  /** Focusable when set: >= 0 joins the Tab order, -1 takes focus only by click or code. */
  tabIndex: number | undefined;
  /** Text-editing nodes keep Enter/Space/arrows for themselves. */
  acceptsText = false;
  /** Accessibility role exposed to screen readers ('button', 'link', 'textbox', 'list', 'heading'...). */
  role?: string;
  /** Accessible name; text nodes use their text when unset. */
  label?: string;

  /** Created on the first on(): most nodes never get a handler. */
  private handlers: Map<UIEventType, Set<EventHandler>> | null = null;

  constructor(kind: NodeKind, style: Style = {}) {
    this.kind = kind;
    this._style = style;
  }

  // ---------------- style ----------------

  get style(): Readonly<Style> {
    return this._style;
  }

  /** Merge new style values. Only relayouts when a geometry key changed. */
  setStyle(partial: Partial<Style>): this {
    let changed = false;
    for (const k in partial) {
      const key = k as keyof Style;
      if (this._style[key] !== partial[key]) { changed = true; break; }
    }
    if (!changed) return this;
    this._style = { ...this._style, ...partial };
    this._markStyleDirty();
    this.invalidate(touchesLayout(partial));
    return this;
  }

  /** Style applied while the pointer is over this node. */
  setHoverStyle(partial: Partial<Style> | undefined): this {
    this._hoverStyle = partial;
    this._markStyleDirty();
    this.invalidate(!!partial && touchesLayout(partial));
    return this;
  }

  /** Style applied while the pointer is pressed on this node. */
  setActiveStyle(partial: Partial<Style> | undefined): this {
    this._activeStyle = partial;
    this._markStyleDirty();
    this.invalidate(!!partial && touchesLayout(partial));
    return this;
  }

  /** Style applied while focused from the keyboard (a focus ring). */
  setFocusStyle(partial: Partial<Style> | undefined): this {
    this._focusStyle = partial;
    this._markStyleDirty();
    this.invalidate(!!partial && touchesLayout(partial));
    return this;
  }

  get hoverStyle() { return this._hoverStyle; }
  get activeStyle() { return this._activeStyle; }
  get focusStyle() { return this._focusStyle; }

  /** Called by the input system when focus moves. */
  _setFocused(focused: boolean, visible: boolean): void {
    const vis = focused && visible;
    if (focused === this.focused && vis === this.focusVisible) return;
    const relevant = vis !== this.focusVisible && this._focusStyle;
    this.focused = focused;
    this.focusVisible = vis;
    if (relevant) {
      this._markStyleDirty();
      this.invalidate(touchesLayout(this._focusStyle!));
    }
  }

  /** Give this node keyboard focus (it must have a tabIndex). */
  focus(): void {
    this.root()._host?.focus?.(this);
  }

  blur(): void {
    if (this.focused) this.root()._host?.focus?.(null);
  }

  /** Called by the input system when hover/press state flips. */
  _setInteractionState(hovered: boolean, pressed: boolean): void {
    if (hovered === this.hovered && pressed === this.pressed) return;
    const relevant = (hovered !== this.hovered && this._hoverStyle) || (pressed !== this.pressed && this._activeStyle);
    this.hovered = hovered;
    this.pressed = pressed;
    if (relevant) {
      this._markStyleDirty();
      const layout = (this._hoverStyle && touchesLayout(this._hoverStyle)) || (this._activeStyle && touchesLayout(this._activeStyle));
      this.invalidate(!!layout);
    }
  }

  /**
   * Tween or spring style values. Resolves true when finished, false if interrupted.
   * Outside a mounted App the values are applied immediately.
   */
  animate(to: AnimatableStyle, opts?: AnimateOptions): Promise<boolean> {
    const host = this.root()._host;
    if (host?.animate) return host.animate(this, to, opts);
    this.setStyle(to);
    return Promise.resolve(true);
  }

  // ---------------- content ----------------

  get text(): string { return this._text; }
  set text(value: string) {
    if (value === this._text) return;
    this._text = value;
    this.invalidate(true);
  }

  get image(): ImageSource | null { return this._image; }
  set image(src: ImageSource | null) {
    this._image = src;
    if (src) {
      const anySrc = src as { naturalWidth?: number; naturalHeight?: number; width: number; height: number };
      this.naturalWidth = anySrc.naturalWidth || anySrc.width;
      this.naturalHeight = anySrc.naturalHeight || anySrc.height;
    } else {
      this.naturalWidth = this.naturalHeight = 0;
    }
    this.invalidate(true);
  }

  // ---------------- tree ----------------

  appendChild(child: UINode): this {
    return this.insertBefore(child, null);
  }

  insertBefore(child: UINode, before: UINode | null): this {
    if (child === this || child.contains(this)) throw new Error('vellum: cannot insert a node into itself');
    if (before === child) return this; // already in place (DOM semantics)
    child.parent?.removeChild(child);
    if (this.children === NO_CHILDREN) this.children = [];
    const i = before ? this.children.indexOf(before) : -1;
    if (i >= 0) this.children.splice(i, 0, child);
    else this.children.push(child);
    child.parent = this;
    child._markStyleDirty();
    this.invalidate(true);
    return this;
  }

  removeChild(child: UINode): this {
    if (child.parent !== this) return this;
    // Detaching runs blur handlers, which may edit this parent: find the index afterwards.
    this.root()._host?.detach?.(child);
    const i = this.children.indexOf(child);
    if (i < 0) return this;
    this.children.splice(i, 1);
    child.parent = null;
    this.invalidate(true);
    return this;
  }

  /** Replace all children at once (one invalidation). */
  setChildren(children: readonly UINode[]): this {
    // Copy first: `children` may be this node's own array, and blur handlers may edit the tree.
    const next = children.slice();
    for (const c of next) {
      if (c === this || c.contains(this)) throw new Error('vellum: cannot insert a node into itself');
    }
    const keep = new Set(next);
    const host = this.root()._host;
    const old = this.children.slice();
    for (const c of old) if (!keep.has(c)) host?.detach?.(c);
    for (const c of this.children) c.parent = null;
    if (this.children === NO_CHILDREN) this.children = [];
    this.children.length = 0;
    for (const c of next) {
      if (c.parent === this) continue; // listed twice
      c.parent?.removeChild(c);
      c.parent = this;
      c._markStyleDirty();
      this.children.push(c);
    }
    this.invalidate(true);
    return this;
  }

  remove(): void {
    this.parent?.removeChild(this);
  }

  contains(other: UINode | null): boolean {
    for (let n = other; n; n = n.parent) if (n === this) return true;
    return false;
  }

  root(): UINode {
    let n: UINode = this;
    while (n.parent) n = n.parent;
    return n;
  }

  /** Depth-first search by name. */
  find(name: string): UINode | undefined {
    if (this.name === name) return this;
    for (const c of this.children) {
      const f = c.find(name);
      if (f) return f;
    }
    return undefined;
  }

  // ---------------- scrolling ----------------

  /** Largest scroll offsets for this node, from the last layout. */
  maxScroll(): { x: number; y: number } {
    return {
      x: Math.max(0, this.contentWidth - this.layout.width),
      y: Math.max(0, this.contentHeight - this.layout.height),
    };
  }

  scrollTo(x: number, y: number): void {
    const max = this.maxScroll();
    const nx = Math.min(Math.max(0, x), max.x);
    const ny = Math.min(Math.max(0, y), max.y);
    if (nx === this.scrollX && ny === this.scrollY) return;
    this.scrollX = nx;
    this.scrollY = ny;
    this.invalidate(false);
    this._emit(new UIEvent('scroll', this));
  }

  // ---------------- events ----------------

  on(type: UIEventType, handler: EventHandler): () => void {
    const handlers = (this.handlers ??= new Map());
    let set = handlers.get(type);
    if (!set) handlers.set(type, (set = new Set()));
    set.add(handler);
    return () => set!.delete(handler);
  }

  hasHandlers(type: UIEventType): boolean {
    return (this.handlers?.get(type)?.size ?? 0) > 0;
  }

  _emit(e: UIEvent): void {
    const set = this.handlers?.get(e.type);
    if (!set) return;
    for (const h of [...set]) {
      h(e);
      if (e.immediateStopped) break;
    }
  }

  // ---------------- invalidation ----------------

  invalidate(needsLayout: boolean): void {
    if (needsLayout) this._markLayoutDirty();
    this.root()._host?.invalidate(needsLayout);
  }

  /** Mark this node's style for re-resolution and flag the path to the root. */
  _markStyleDirty(): void {
    this._styleDirty = true;
    for (let n = this.parent; n && !n._styleDescDirty; n = n.parent) n._styleDescDirty = true;
  }

  /** A paint-only geometry change here: the cached ink bounds of this node and every ancestor are stale. */
  _markInkDirty(): void {
    for (let n: UINode | null = this; n; n = n.parent) n._inkDirty = true;
  }

  /** Drop cached layout for this node and every ancestor (their sizes may depend on it). */
  _markLayoutDirty(): void {
    for (let n: UINode | null = this; n; n = n.parent) {
      n._layoutDirty = true;
      n._finalKey = NO_NUMS;
      n._measure = NO_NUMS;
    }
  }
}

/** Drop every cached layout in a tree (fonts or text metrics changed underneath it). */
export function markTreeLayoutDirty(node: UINode): void {
  node._layoutDirty = true;
  node._finalKey = NO_NUMS;
  node._measure = NO_NUMS;
  for (const c of node.children) markTreeLayoutDirty(c);
}

/** Recompute `computed` styles top-down, reusing results whose inputs did not change. */
export function resolveStyles(node: UINode, parentComputed: Style | null = null): void {
  const prevComputed = node.computed;
  if (node._styleDirty || node._computedFrom !== parentComputed) {
    const own = node.style;
    const state = (node.hovered && node.hoverStyle) || (node.pressed && node.activeStyle) || (node.focusVisible && node.focusStyle);
    let c: Style;
    // Share instead of copying when nothing would be merged in: most nodes of a big tree either
    // override every inherited value they get, or have no style of their own. (computed is never mutated.)
    if (!state && overridesInherited(own, parentComputed)) c = own;
    else if (!state && isEmptyStyle(own)) c = inheritedOf(parentComputed!);
    else {
      c = {};
      if (parentComputed) {
        for (const k of INHERITED_KEYS) {
          const v = parentComputed[k];
          if (v !== undefined) (c as Record<string, unknown>)[k] = v;
        }
      }
      Object.assign(c, own);
      if (node.hovered && node.hoverStyle) Object.assign(c, node.hoverStyle);
      if (node.pressed && node.activeStyle) Object.assign(c, node.activeStyle);
      if (node.focusVisible && node.focusStyle) Object.assign(c, node.focusStyle);
    }
    const prev = node.computed;
    if (c !== prev) {
      for (const k of LAYOUT_KEYS) {
        if (prev[k] !== c[k]) { node._markLayoutDirty(); break; }
      }
      for (const k of INK_KEYS) {
        if (prev[k] !== c[k]) { node._markInkDirty(); break; }
      }
    }
    node.computed = c;
    node._computedFrom = parentComputed;
    node._styleDirty = false;
  }
  // A clean subtree under an unchanged parent style has nothing to resolve.
  if (!node._styleDescDirty && node.computed === prevComputed) return;
  node._styleDescDirty = false;
  const pc = node.computed;
  for (const child of node.children) {
    if (child._styleDirty || child._styleDescDirty || child._computedFrom !== pc) resolveStyles(child, pc);
  }
}

/** True when the parent passes down no inherited value that `own` doesn't set itself. */
function overridesInherited(own: Style, parent: Style | null): boolean {
  if (!parent) return true;
  for (const k of INHERITED_KEYS) if (parent[k] !== undefined && own[k] === undefined) return false;
  return true;
}

function isEmptyStyle(s: Style): boolean {
  for (const _ in s) return false;
  return true;
}

/** The inherited part of a computed style, shared by every unstyled child of it. */
const inheritedCache = new WeakMap<Style, Style>();
function inheritedOf(parent: Style): Style {
  let v = inheritedCache.get(parent);
  if (!v) {
    const c: Style = {};
    for (const k of INHERITED_KEYS) {
      const x = parent[k];
      if (x !== undefined) (c as Record<string, unknown>)[k] = x;
    }
    v = c;
    inheritedCache.set(parent, v);
  }
  return v;
}

/** Paint-only keys that move or grow what a node draws (layout keys are covered by the layout epoch). */
const INK_KEYS = [
  'translateX', 'translateY', 'opacity', 'shadowColor', 'shadowBlur', 'shadowSpread', 'shadowOffsetX', 'shadowOffsetY',
  'scale', 'scaleX', 'scaleY', 'rotate', 'transformOrigin',
] as const;

/** Shared paint-cache state. Layout bumps the epoch, which invalidates every cached ink bound. */
export const paintCache = { inkEpoch: 0 };

// ---------------- factories ----------------

export interface NodeProps {
  name?: string;
  hover?: Partial<Style>;
  active?: Partial<Style>;
  /** Style while keyboard-focused. */
  focus?: Partial<Style>;
  /** Makes the node focusable; 0 puts it in Tab order. */
  tabIndex?: number;
  role?: string;
  label?: string;
  onClick?: EventHandler;
  onKeyDown?: EventHandler;
  onPointerDown?: EventHandler;
  onPointerUp?: EventHandler;
  onPointerMove?: EventHandler;
  onPointerEnter?: EventHandler;
  onPointerLeave?: EventHandler;
}

function applyProps(n: UINode, props?: NodeProps): UINode {
  if (!props) return n;
  if (props.name) n.name = props.name;
  if (props.hover) n.setHoverStyle(props.hover);
  if (props.active) n.setActiveStyle(props.active);
  if (props.focus) n.setFocusStyle(props.focus);
  if (props.tabIndex !== undefined) n.tabIndex = props.tabIndex;
  if (props.role) n.role = props.role;
  if (props.label) n.label = props.label;
  if (props.onClick) n.on('click', props.onClick);
  if (props.onKeyDown) n.on('keydown', props.onKeyDown);
  if (props.onPointerDown) n.on('pointerdown', props.onPointerDown);
  if (props.onPointerUp) n.on('pointerup', props.onPointerUp);
  if (props.onPointerMove) n.on('pointermove', props.onPointerMove);
  if (props.onPointerEnter) n.on('pointerenter', props.onPointerEnter);
  if (props.onPointerLeave) n.on('pointerleave', props.onPointerLeave);
  return n;
}

/** A box. Lays out its children with flexbox. */
export function view(style: Style = {}, children: UINode[] = [], props?: NodeProps): UINode {
  const n = new UINode('view', style);
  for (const c of children) n.appendChild(c);
  return applyProps(n, props);
}

/** A run of text. Wraps to its width unless whiteSpace is 'nowrap'. */
export function text(content: string, style: Style = {}, props?: NodeProps): UINode {
  const n = new UINode('text', style);
  n.text = content;
  return applyProps(n, props);
}

/** An image. Takes a decoded source, or a URL that loads in the background. */
export function image(src: ImageSource | string, style: Style = {}, props?: NodeProps): UINode {
  const n = new UINode('image', style);
  if (typeof src === 'string') {
    loadImage(src).then((bmp) => { n.image = bmp; }, (err) => console.warn('vellum: image failed to load', src, err));
  } else {
    n.image = src;
  }
  return applyProps(n, props);
}

export async function loadImage(url: string): Promise<ImageBitmap> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return createImageBitmap(await res.blob(), { premultiplyAlpha: 'premultiply' });
}
