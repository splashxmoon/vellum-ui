import type { UINode } from '../core/node.js';
import { apply, invert } from '../core/affine.js';
import { isSelectable, type TextSelection } from '../text/selection.js';

export type UIEventType =
  | 'pointerdown' | 'pointerup' | 'pointermove' | 'pointerenter' | 'pointerleave' | 'click' | 'wheel'
  | 'keydown' | 'keyup' | 'focus' | 'blur' | 'scroll' | 'resize' | 'layout';

export interface PointerInit {
  x: number;
  y: number;
  button?: number;
  deltaX?: number;
  deltaY?: number;
  /** Clicks in quick succession at this spot (1 = single, 2 = double...). */
  detail?: number;
  native?: Event;
}

export interface KeyInit {
  key: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  native?: Event;
}

export class UIEvent {
  currentTarget: UINode | null = null;
  propagationStopped = false;
  immediateStopped = false;
  defaultPrevented = false;
  readonly x: number;
  readonly y: number;
  readonly button: number;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly detail: number;
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  readonly native?: Event;

  constructor(readonly type: UIEventType, readonly target: UINode, init: Partial<PointerInit & KeyInit> = {}) {
    this.x = init.x ?? 0;
    this.y = init.y ?? 0;
    this.button = init.button ?? 0;
    this.deltaX = init.deltaX ?? 0;
    this.deltaY = init.deltaY ?? 0;
    this.detail = init.detail ?? 0;
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.shiftKey = init.shiftKey ?? false;
    this.ctrlKey = init.ctrlKey ?? false;
    this.metaKey = init.metaKey ?? false;
    this.altKey = init.altKey ?? false;
    this.repeat = init.repeat ?? false;
    this.native = init.native;
  }

  /** Pointer position relative to the node currently handling the event (in its own, untransformed space). */
  get localX(): number { const n = this.currentTarget; return n ? toLayout(n, this.x, this.y)[0] - n.abs.x : this.x; }
  get localY(): number { const n = this.currentTarget; return n ? toLayout(n, this.x, this.y)[1] - n.abs.y : this.y; }

  stopPropagation(): void { this.propagationStopped = true; }
  stopImmediatePropagation(): void { this.propagationStopped = this.immediateStopped = true; }
  preventDefault(): void { this.defaultPrevented = true; }
}

/** Deliver an event to its target, then bubble up through the ancestors. */
export function dispatch(e: UIEvent, bubbles = true): UIEvent {
  for (let n: UINode | null = e.target; n; n = bubbles ? n.parent : null) {
    e.currentTarget = n;
    n._emit(e);
    if (e.propagationStopped) break;
  }
  e.currentTarget = null;
  return e;
}

/** Map a screen point into a node's layout space (undoing any scale/rotate above or on it). */
export function toLayout(n: UINode, x: number, y: number): [number, number] {
  const t = n._tf;
  if (!t) return [x, y];
  const inv = invert(t);
  return inv ? apply(inv, x, y) : [NaN, NaN];
}

function inside(n: UINode, x: number, y: number): boolean {
  const a = n.abs, c = n.clip;
  if (!(x >= c[0] && x < c[2] && y >= c[1] && y < c[3])) return false;
  if (n._tf) [x, y] = toLayout(n, x, y);
  return x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height;
}

/** Topmost painted node under (x, y), using rects from the last paint. */
export function hitTest(node: UINode, x: number, y: number): UINode | null {
  const s = node.computed;
  // Nothing in this subtree was drawn last frame (culled, hidden): nothing to hit.
  if (!node._subtreePainted || s.display === 'none' || (s.opacity ?? 1) <= 0.001) return null;
  for (let i = node.children.length - 1; i >= 0; i--) {
    const h = hitTest(node.children[i], x, y);
    if (h) return h;
  }
  if (node.painted && s.pointerEvents !== 'none' && inside(node, x, y)) return node;
  return null;
}

function chain(n: UINode | null): UINode[] {
  const out: UINode[] = [];
  for (; n; n = n.parent) out.push(n);
  return out;
}

function commonAncestor(a: UINode, b: UINode): UINode | null {
  const set = new Set(chain(a));
  for (let n: UINode | null = b; n; n = n.parent) if (set.has(n)) return n;
  return null;
}

/**
 * Focus scopes per root, innermost last (open modal dialogs): Tab cycles inside the last one.
 * Kept here, outside the nodes, so a node pays nothing for it.
 */
export const focusScopes = new WeakMap<UINode, UINode[]>();

/** Focusable nodes in tree order, skipping hidden subtrees. */
export function focusOrder(root: UINode): UINode[] {
  const out: UINode[] = [];
  const walk = (n: UINode) => {
    const s = n.computed;
    if (s.display === 'none' || (s.opacity ?? 1) <= 0.001) return;
    if (n.tabIndex !== undefined && n.tabIndex >= 0) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

/** Scroll every scroll container above `node` just enough to bring it into view. */
export function scrollIntoView(node: UINode, margin = 8): void {
  // Offset of node within each ancestor, accumulated from layout (before scroll).
  let x = 0, y = 0;
  for (let n: UINode = node; n.parent; n = n.parent) {
    x += n.layout.x + (n.computed.translateX ?? 0);
    y += n.layout.y + (n.computed.translateY ?? 0);
    const p = n.parent;
    if (p.computed.overflow === 'scroll') {
      const h = p.layout.height, w = p.layout.width;
      let sy = p.scrollY, sx = p.scrollX;
      if (y - margin < sy) sy = y - margin;
      else if (y + node.layout.height + margin > sy + h) sy = y + node.layout.height + margin - h;
      if (x - margin < sx) sx = x - margin;
      else if (x + node.layout.width + margin > sx + w) sx = x + node.layout.width + margin - w;
      p.scrollTo(sx, sy);
      // Coordinates within the next ancestor are relative to its scrolled content.
      x -= p.scrollX;
      y -= p.scrollY;
    }
  }
}

const LINE_HEIGHT_PX = 40;
/** Width of the strip along a scroll container's edge that grabs its scrollbar. */
export const SCROLLBAR_HIT = 12;

interface ScrollDrag {
  node: UINode;
  axis: 'x' | 'y';
  startPointer: number;
  startScroll: number;
  /** Scroll pixels per pointer pixel. */
  ratio: number;
}

/**
 * Turns raw pointer and keyboard input into UI events: hover/active/focus state, enter/leave,
 * click, keyboard activation and Tab navigation, wheel and keyboard scrolling (with scroll
 * chaining), and scrollbar dragging. Coordinates are CSS pixels relative to the canvas.
 */
export class InputManager {
  private hoverChain: UINode[] = [];
  private pressedNode: UINode | null = null;
  private pressButton = 0;
  private pressChain: UINode[] = [];
  private focusedNode: UINode | null = null;
  private drag: ScrollDrag | null = null;
  /** CSS cursor for whatever is under the pointer. */
  cursor = 'default';
  private lastX = -1;
  private lastY = -1;
  /** Called after focus moves (the App uses it for text input and accessibility). */
  onFocusChange?: (node: UINode | null) => void;
  /** Text selection driven by pointer drags over `userSelect: 'text'` nodes (set by the App). */
  selection: TextSelection | null = null;
  private selecting = false;
  /** Write text to the clipboard (the App supplies the platform call). */
  writeClipboard?: (text: string) => void;

  constructor(private getRoot: () => UINode) {}

  get hovered(): UINode | null { return this.hoverChain[0] ?? null; }
  get pressed(): UINode | null { return this.pressedNode; }
  get focused(): UINode | null { return this.focusedNode; }

  // ---------------- pointer ----------------

  pointerMove(init: PointerInit & { shiftKey?: boolean }): void {
    this.lastX = init.x; this.lastY = init.y;
    if (this.selecting && this.selection) {
      const p = this.selection.pointAt(init.x, init.y);
      if (p) this.selection.extend(p);
    }
    if (this.drag) {
      const d = this.drag;
      const p = d.axis === 'y' ? init.y : init.x;
      const v = d.startScroll + (p - d.startPointer) * d.ratio;
      if (d.axis === 'y') d.node.scrollTo(d.node.scrollX, v);
      else d.node.scrollTo(v, d.node.scrollY);
      return;
    }
    const target = this.updateHover(init);
    const dest = this.pressedNode ?? target;
    if (dest) dispatch(new UIEvent('pointermove', dest, init));
  }

  private lastDown = { t: -Infinity, x: 0, y: 0, n: 0 };

  pointerDown(init: PointerInit & { shiftKey?: boolean }): void {
    // Click counting (pointer events do not report it reliably).
    const now = performance.now(), ld = this.lastDown;
    ld.n = now - ld.t < 450 && Math.abs(init.x - ld.x) < 5 && Math.abs(init.y - ld.y) < 5 ? ld.n + 1 : 1;
    ld.t = now; ld.x = init.x; ld.y = init.y;
    init = { ...init, detail: init.detail ?? ld.n };
    const target = this.updateHover(init);
    if (!target) return;
    if (init.button === undefined || init.button === 0) {
      if (this.startScrollbarDrag(target, init)) return;
    }
    this.pressedNode = target;
    this.pressButton = init.button ?? 0;
    // Only the primary button gets :active styling (and can click).
    this.setPressChain(this.pressButton === 0 ? chain(target) : []);
    const e = dispatch(new UIEvent('pointerdown', target, init));
    // A handler may have removed the target: don't focus or select inside a detached subtree.
    if (!e.defaultPrevented && this.getRoot().contains(target)) {
      let f: UINode | null = target;
      while (f && f.tabIndex === undefined) f = f.parent;
      this.focus(f);
      if (this.pressButton === 0) this.startSelection(target, init);
    }
  }

  /** Like the DOM: press on selectable text to place/extend a selection, elsewhere to clear it. */
  private startSelection(target: UINode, init: PointerInit & { shiftKey?: boolean }): void {
    const sel = this.selection;
    if (!sel) return;
    if (!isSelectable(target)) {
      if (!init.shiftKey) sel.clear();
      return;
    }
    const p = sel.pointIn(target, init.x, init.y);
    const clicks = init.detail ?? 1;
    if (clicks >= 3) sel.selectNode(target);
    else if (clicks === 2) sel.selectWord(p);
    else if (init.shiftKey && sel.anchor) sel.extend(p);
    else sel.set(p);
    this.selecting = clicks === 1;
  }

  pointerUp(init: PointerInit): void {
    this.selecting = false;
    if (this.drag) { this.drag = null; this.updateHover(init); return; }
    const target = this.updateHover(init);
    const down = this.pressedNode;
    const primary = this.pressButton === 0 && (init.button ?? 0) === 0;
    this.pressedNode = null;
    this.setPressChain([]);
    // The press owner always hears the release (implicit capture), even when it ends elsewhere.
    const upTarget = down ?? target;
    if (upTarget) dispatch(new UIEvent('pointerup', upTarget, init));
    if (primary && down && target) {
      const clickTarget = commonAncestor(down, target);
      if (clickTarget) dispatch(new UIEvent('click', clickTarget, init));
    }
  }

  /** The pointer was taken away (touch cancel, lost capture): end the press without a click. */
  pointerCancel(init: PointerInit): void {
    this.drag = null;
    this.selecting = false;
    const down = this.pressedNode;
    this.pressedNode = null;
    this.setPressChain([]);
    if (down) dispatch(new UIEvent('pointerup', down, init));
  }

  /** Forget nodes that left the tree (hover/press state, focus). Call before detaching `subtree`. */
  detach(subtree: UINode): void {
    if (this.focusedNode && subtree.contains(this.focusedNode)) this.focus(null);
    if (this.pressedNode && subtree.contains(this.pressedNode)) { this.pressedNode = null; this.setPressChain([]); }
    if (this.drag && subtree.contains(this.drag.node)) this.drag = null;
    const sel = this.selection;
    if (sel && ((sel.anchor && subtree.contains(sel.anchor.node)) || (sel.focus && subtree.contains(sel.focus.node)))) {
      this.selecting = false;
      sel.clear();
    }
    if (this.hoverChain.some((n) => subtree.contains(n))) {
      for (const n of this.hoverChain) if (subtree.contains(n)) n._setInteractionState(false, false);
      this.hoverChain = this.hoverChain.filter((n) => !subtree.contains(n));
    }
  }

  pointerLeave(init: PointerInit): void {
    if (this.drag || this.pressedNode) return; // captured: keep tracking
    this.lastX = this.lastY = -1;
    this.setHoverChain([], init);
    this.cursor = 'default';
  }

  wheel(init: PointerInit, viewportHeight = 0, deltaMode = 0): void {
    const scale = deltaMode === 1 ? LINE_HEIGHT_PX : deltaMode === 2 ? viewportHeight : 1;
    const dx = (init.deltaX ?? 0) * scale;
    const dy = (init.deltaY ?? 0) * scale;
    const target = hitTest(this.getRoot(), init.x, init.y);
    if (!target) return;
    const e = dispatch(new UIEvent('wheel', target, { ...init, deltaX: dx, deltaY: dy }));
    if (e.defaultPrevented) return;
    scrollChain(target, dx, dy);
  }

  /** Grab a scrollbar if the pointer is on one; a click on the track pages towards the pointer. */
  private startScrollbarDrag(target: UINode, init: PointerInit): boolean {
    for (let n: UINode | null = target; n; n = n.parent) {
      if (n.computed.overflow !== 'scroll' || n.computed.scrollbarWidth === 0) continue;
      const a = n.abs, max = n.maxScroll();
      const bw = n.computed.borderWidth ?? 0;
      if (max.y > 0 && init.x >= a.x + a.width - bw - SCROLLBAR_HIT && init.x < a.x + a.width && init.y >= a.y && init.y < a.y + a.height) {
        const track = a.height - 2 * bw;
        const thumb = Math.max(24, (track * n.layout.height) / n.contentHeight);
        const thumbTop = a.y + bw + ((track - thumb) * n.scrollY) / max.y;
        if (init.y < thumbTop || init.y > thumbTop + thumb) {
          // Jump so the thumb centres on the pointer, then keep dragging from there.
          n.scrollTo(n.scrollX, ((init.y - a.y - bw - thumb / 2) / (track - thumb)) * max.y);
        }
        this.drag = { node: n, axis: 'y', startPointer: init.y, startScroll: n.scrollY, ratio: max.y / Math.max(1, track - thumb) };
        return true;
      }
      if (max.x > 0 && init.y >= a.y + a.height - bw - SCROLLBAR_HIT && init.y < a.y + a.height && init.x >= a.x && init.x < a.x + a.width) {
        const track = a.width - 2 * bw;
        const thumb = Math.max(24, (track * n.layout.width) / n.contentWidth);
        const thumbLeft = a.x + bw + ((track - thumb) * n.scrollX) / max.x;
        if (init.x < thumbLeft || init.x > thumbLeft + thumb) {
          n.scrollTo(((init.x - a.x - bw - thumb / 2) / (track - thumb)) * max.x, n.scrollY);
        }
        this.drag = { node: n, axis: 'x', startPointer: init.x, startScroll: n.scrollX, ratio: max.x / Math.max(1, track - thumb) };
        return true;
      }
    }
    return false;
  }

  /** Re-run hover after a repaint moved things (scroll, animation, layout). */
  refreshHover(): void {
    if (this.lastX < 0 || this.drag) return;
    this.updateHover({ x: this.lastX, y: this.lastY });
  }

  // ---------------- keyboard & focus ----------------

  /** Move focus to `node` (or clear it). Fires blur/focus, which do not bubble. */
  focus(node: UINode | null): void {
    if (node === this.focusedNode) return;
    const prev = this.focusedNode;
    this.focusedNode = node;
    if (prev) {
      prev._setFocused(false, false);
      dispatch(new UIEvent('blur', prev), false);
    }
    if (node) {
      node._setFocused(true, this.keyboardFocus);
      dispatch(new UIEvent('focus', node), false);
    }
    this.onFocusChange?.(node);
  }

  private keyboardFocus = false;

  /** Returns true when Vellum handled the key, so the caller should prevent the native default. */
  keyDown(init: KeyInit): boolean {
    const root = this.getRoot();
    if (this.focusedNode && !root.contains(this.focusedNode)) this.focus(null);
    const target = this.focusedNode ?? root;
    const e = dispatch(new UIEvent('keydown', target, init));
    if (e.defaultPrevented) return true;

    if (init.key === 'Tab' && !init.ctrlKey && !init.metaKey && !init.altKey) {
      const scopes = focusScopes.get(root);
      const order = focusOrder(scopes?.length ? scopes[scopes.length - 1] : root);
      if (order.length === 0) return scopes?.length ? true : false;
      const i = this.focusedNode ? order.indexOf(this.focusedNode) : -1;
      const next = init.shiftKey
        ? order[i <= 0 ? order.length - 1 : i - 1]
        : order[(i + 1) % order.length];
      this.keyboardFocus = true;
      this.focus(next);
      this.keyboardFocus = false;
      scrollIntoView(next);
      return true;
    }
    if (init.key === 'Escape' && this.focusedNode) {
      this.focus(null);
      return true;
    }
    const f = this.focusedNode;
    // Copy selected (non-editable) text; text fields keep their own native clipboard.
    if (!f?.acceptsText && (init.metaKey || init.ctrlKey) && !init.altKey && init.key.toLowerCase() === 'c'
      && this.selection && !this.selection.isEmpty) {
      this.writeClipboard?.(this.selection.text());
      return true;
    }
    if (f && (init.key === 'Enter' || init.key === ' ') && f.hasHandlers('click') && !f.acceptsText) {
      const a = f.abs;
      dispatch(new UIEvent('click', f, { x: a.x + a.width / 2, y: a.y + a.height / 2 }));
      return true;
    }
    // Keyboard scrolling of the nearest scroll container (around focus, else under the pointer).
    if (f?.acceptsText) return false;
    const from = f ?? (this.lastX >= 0 ? hitTest(root, this.lastX, this.lastY) : null) ?? root;
    let dy = 0, dx = 0;
    const page = (n: UINode | null) => Math.max(40, (n?.layout.height ?? 400) - 40);
    const sc = nearestScroll(from);
    switch (init.key) {
      case 'ArrowDown': dy = LINE_HEIGHT_PX; break;
      case 'ArrowUp': dy = -LINE_HEIGHT_PX; break;
      case 'ArrowRight': dx = LINE_HEIGHT_PX; break;
      case 'ArrowLeft': dx = -LINE_HEIGHT_PX; break;
      case 'PageDown': dy = page(sc); break;
      case 'PageUp': dy = -page(sc); break;
      case ' ': dy = init.shiftKey ? -page(sc) : page(sc); break;
      case 'Home': if (sc) { sc.scrollTo(sc.scrollX, 0); return true; } return false;
      case 'End': if (sc) { sc.scrollTo(sc.scrollX, sc.maxScroll().y); return true; } return false;
      default: return false;
    }
    return scrollChain(from, dx, dy);
  }

  keyUp(init: KeyInit): boolean {
    const root = this.getRoot();
    const target = this.focusedNode && root.contains(this.focusedNode) ? this.focusedNode : root;
    return dispatch(new UIEvent('keyup', target, init)).defaultPrevented;
  }

  // ---------------- hover / press bookkeeping ----------------

  private updateHover(init: PointerInit): UINode | null {
    const target = hitTest(this.getRoot(), init.x, init.y);
    this.setHoverChain(chain(target), init);
    let cursor = 'default';
    for (const n of this.hoverChain) if (n.computed.cursor) { cursor = n.computed.cursor; break; }
    if (cursor === 'default' && isSelectable(target)) cursor = 'text';
    this.cursor = cursor;
    return target;
  }

  private setHoverChain(next: UINode[], init: PointerInit): void {
    const prev = this.hoverChain;
    if (prev.length === next.length && prev.every((n, i) => n === next[i])) return;
    const nextSet = new Set(next);
    const prevSet = new Set(prev);
    this.hoverChain = next;
    for (const n of prev) {
      if (!nextSet.has(n)) {
        n._setInteractionState(false, n.pressed);
        dispatch(new UIEvent('pointerleave', n, init), false);
      }
    }
    const root = this.getRoot();
    let detached = false;
    for (let i = next.length - 1; i >= 0; i--) {
      const n = next[i];
      // An enter handler further up may have removed this node from the tree.
      if (!root.contains(n)) { detached = true; continue; }
      if (!prevSet.has(n)) {
        n._setInteractionState(true, n.pressed);
        dispatch(new UIEvent('pointerenter', n, init), false);
      }
    }
    if (detached) this.hoverChain = this.hoverChain.filter((n) => root.contains(n));
  }

  private setPressChain(next: UINode[]): void {
    const nextSet = new Set(next);
    for (const n of this.pressChain) if (!nextSet.has(n)) n._setInteractionState(n.hovered, false);
    for (const n of next) n._setInteractionState(n.hovered, true);
    this.pressChain = next;
  }
}

function nearestScroll(n: UINode | null): UINode | null {
  for (; n; n = n.parent) if (n.computed.overflow === 'scroll') return n;
  return null;
}

/** Scroll from `start` outwards, passing leftover delta to outer containers. Returns true if anything moved. */
export function scrollChain(start: UINode, dx: number, dy: number): boolean {
  let remX = dx, remY = dy, moved = false;
  for (let n: UINode | null = start; n && (remX !== 0 || remY !== 0); n = n.parent) {
    if (n.computed.overflow !== 'scroll') continue;
    const max = n.maxScroll();
    const nx = Math.min(Math.max(0, n.scrollX + remX), max.x);
    const ny = Math.min(Math.max(0, n.scrollY + remY), max.y);
    if (nx !== n.scrollX || ny !== n.scrollY) moved = true;
    remX -= nx - n.scrollX;
    remY -= ny - n.scrollY;
    n.scrollTo(nx, ny);
  }
  return moved;
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/**
 * Keyboard shortcuts as a keydown handler: `root.on('keydown', keymap({ 'Mod+N': newNote, 'Escape': close }))`.
 * `Mod` is Cmd on macOS and Ctrl elsewhere. Keys match `KeyboardEvent.key` case-insensitively.
 * Ctrl/Meta/Alt must match exactly; Shift must match for letters and named keys, and is ignored
 * for symbols (which often need it to be typed). A matched shortcut calls preventDefault.
 */
export function keymap(bindings: Record<string, (e: UIEvent) => void>, mac = IS_MAC): (e: UIEvent) => void {
  const parsed = Object.entries(bindings).map(([combo, fn]) => {
    const parts = combo.split('+').map((p) => p.trim());
    let key = parts.pop()!.toLowerCase();
    if (key === '' ) key = '+'; // 'Mod++'
    const mods = new Set(parts.map((p) => p.toLowerCase()));
    const want = {
      ctrl: mods.has('ctrl') || (mods.has('mod') && !mac),
      meta: mods.has('meta') || mods.has('cmd') || (mods.has('mod') && mac),
      alt: mods.has('alt') || mods.has('option'),
      shift: mods.has('shift'),
    };
    const shiftMatters = key.length > 1 || /[a-z0-9]/.test(key);
    return { key, want, shiftMatters, fn };
  });
  return (e: UIEvent) => {
    const k = e.key.toLowerCase();
    for (const b of parsed) {
      if (b.key !== k) continue;
      if (b.want.ctrl !== e.ctrlKey || b.want.meta !== e.metaKey || b.want.alt !== e.altKey) continue;
      if (b.shiftMatters && b.want.shift !== e.shiftKey) continue;
      e.preventDefault();
      b.fn(e);
      return;
    }
  };
}
