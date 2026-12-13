import { text, view, type UINode } from '../core/node.js';
import type { ColorInput, Style } from '../core/style.js';
import { focusOrder, focusScopes, type UIEvent } from '../input/events.js';

export type Placement =
  | 'bottom-start' | 'bottom' | 'bottom-end'
  | 'top-start' | 'top' | 'top-end'
  | 'right-start' | 'right' | 'left-start' | 'left';

export interface OverlayOptions {
  /** Place the content next to this node (it flips to the other side when there is no room). */
  anchor?: UINode;
  /** Or at a point in canvas CSS px, e.g. where a context menu was requested. */
  at?: { x: number; y: number };
  /** Where, relative to the anchor. Default 'bottom-start'. */
  placement?: Placement;
  /** Gap between the anchor and the content, px. Default 6. */
  offset?: number;
  /** Modal: a backdrop blocks the rest of the UI, Tab stays inside, and the content is centred unless anchored. */
  modal?: boolean;
  /** Modal backdrop colour. Default 'rgba(0,0,0,0.45)'. */
  backdrop?: ColorInput;
  /** Escape closes it (default true). */
  closeOnEscape?: boolean;
  /** A press outside the content closes it (default true). */
  closeOnOutsideClick?: boolean;
  /** What gets focus on open. Default: the first focusable node for modals, nothing otherwise. */
  initialFocus?: UINode | 'first' | 'none';
  /** Accessible name (modals get role 'dialog' unless the content has a role). */
  label?: string;
  onClose?: () => void;
}

export interface Overlay {
  /** The full-size layer added to the root (the backdrop for modals). */
  readonly layer: UINode;
  readonly content: UINode;
  readonly isOpen: boolean;
  close(): void;
  /** Place it again (e.g. after the anchor moved). It also re-places itself on every layout. */
  reposition(): void;
}

const layers = new WeakSet<UINode>();
/** Open overlays per root, bottom to top: only the top one reacts to Escape. */
const stacks = new WeakMap<UINode, Overlay[]>();

/** Whether a node is an overlay layer (App.mount keeps these when replacing the UI). */
export function isOverlayLayer(n: UINode): boolean {
  return layers.has(n);
}

/**
 * Show `content` above everything else under `root` (usually `app.root`): popovers, dropdowns,
 * dialogs, menus. Overlays stack; the newest is on top. Returns a handle to close it.
 */
export function openOverlay(root: UINode, content: UINode, opts: OverlayOptions = {}): Overlay {
  const modal = !!opts.modal;
  const anchored = !!(opts.anchor || opts.at);
  const layer = view({
    position: 'absolute', left: 0, top: 0, right: 0, bottom: 0,
    ...(modal ? { backgroundColor: opts.backdrop ?? 'rgba(0,0,0,0.45)' } : { pointerEvents: 'none' }),
    ...(modal && !anchored ? { alignItems: 'center', justifyContent: 'center' } : {}),
  } satisfies Style, [content]);
  layers.add(layer);
  if (anchored) content.setStyle({ position: 'absolute', left: 0, top: 0 });
  if (modal) {
    if (!content.role) content.role = 'dialog';
    content.label ??= opts.label;
  } else if (opts.label) content.label ??= opts.label;

  const host = () => root._host;
  const previousFocus = host()?.focusedNode ?? null;
  let open = true;
  const offs: (() => void)[] = [];

  const place = () => {
    if (!open || !anchored) return;
    const w = content.layout.width, h = content.layout.height;
    const W = root.layout.width, H = root.layout.height;
    const gap = opts.offset ?? 6;
    let x: number, y: number;
    if (opts.at) {
      x = opts.at.x; y = opts.at.y;
      if (x + w > W - 4) x = Math.max(4, x - w);
      if (y + h > H - 4) y = Math.max(4, y - h);
    } else {
      const a = opts.anchor!.abs;
      const p = opts.placement ?? 'bottom-start';
      const [side, align = 'center'] = p.split('-') as [string, string?];
      const vertical = side === 'bottom' || side === 'top';
      if (vertical) {
        const below = a.y + a.height + gap, above = a.y - gap - h;
        y = side === 'bottom' ? (below + h > H && above >= 0 ? above : below) : (above < 0 && below + h <= H ? below : above);
        x = align === 'start' ? a.x : align === 'end' ? a.x + a.width - w : a.x + (a.width - w) / 2;
      } else {
        const right = a.x + a.width + gap, left = a.x - gap - w;
        x = side === 'right' ? (right + w > W && left >= 0 ? left : right) : (left < 0 && right + w <= W ? right : left);
        y = align === 'start' ? a.y : a.y + (a.height - h) / 2;
      }
    }
    x = Math.round(Math.max(4, Math.min(x, W - w - 4)));
    y = Math.round(Math.max(4, Math.min(y, H - h - 4)));
    if (content.style.left !== x || content.style.top !== y) content.setStyle({ left: x, top: y });
  };

  const close = () => {
    if (!open) return;
    open = false;
    for (const off of offs) off();
    const stack = stacks.get(root);
    if (stack) {
      const i = stack.indexOf(handle);
      if (i >= 0) stack.splice(i, 1);
    }
    if (modal) {
      const scopes = focusScopes.get(root);
      const i = scopes ? scopes.indexOf(content) : -1;
      if (i >= 0) scopes!.splice(i, 1);
    }
    const hadFocus = (host()?.focusedNode && content.contains(host()!.focusedNode!)) || modal;
    layer.remove();
    if (hadFocus && previousFocus && root.contains(previousFocus)) previousFocus.focus();
    opts.onClose?.();
  };

  const handle: Overlay = {
    layer, content,
    get isOpen() { return open; },
    close,
    reposition: place,
  };

  root.appendChild(layer);
  let stack = stacks.get(root);
  if (!stack) stacks.set(root, (stack = []));
  stack.push(handle);
  const top = () => stack![stack!.length - 1] === handle;
  if (modal) {
    let scopes = focusScopes.get(root);
    if (!scopes) focusScopes.set(root, (scopes = []));
    scopes.push(content);
  }

  offs.push(content.on('layout', place));
  if (opts.closeOnEscape !== false) {
    offs.push(root.on('keydown', (e: UIEvent) => {
      if (e.key === 'Escape' && top()) { e.preventDefault(); close(); }
    }));
  }
  if (opts.closeOnOutsideClick !== false) {
    // Added after the current dispatch: the press that opened the overlay must not close it.
    queueMicrotask(() => {
      if (!open) return;
      offs.push(root.on('pointerdown', (e: UIEvent) => {
        if (top() && !content.contains(e.target)) close();
      }));
    });
  }

  const initial = opts.initialFocus ?? (modal ? 'first' : 'none');
  if (initial !== 'none') {
    // Focus once it is laid out and painted, so the focus ring and scrollIntoView see real rects.
    const target = initial === 'first' ? null : initial;
    let done = false;
    const off = content.on('layout', () => {
      if (done) return;
      done = true;
      queueMicrotask(() => {
        off();
        if (!open) return;
        (target ?? focusOrder(content)[0] ?? null)?.focus();
      });
    });
    offs.push(off);
  }
  return handle;
}

export interface TooltipOptions {
  /** Delay before showing, ms. Default 500. */
  delay?: number;
  placement?: Placement;
  style?: Style;
}

/**
 * Show a small label next to `node` while the pointer rests on it. Returns a function that
 * removes the tooltip behaviour.
 */
export function tooltip(node: UINode, content: string | (() => string), opts: TooltipOptions = {}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let current: Overlay | null = null;
  const hide = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    current?.close();
    current = null;
  };
  const show = () => {
    timer = null;
    const root = node.root();
    if (!root._host) return;
    const label = typeof content === 'function' ? content() : content;
    const bubble = view({
      padding: [5, 8, 5, 8], borderRadius: 6, backgroundColor: '#1d2230', borderWidth: 1, borderColor: '#323a50',
      shadowColor: 'rgba(0,0,0,0.4)', shadowBlur: 12, shadowOffsetY: 4, pointerEvents: 'none', maxWidth: 320,
      ...opts.style,
    }, [text(label, { color: '#e6e9f2', fontSize: 12, pointerEvents: 'none' })]);
    current = openOverlay(root, bubble, { anchor: node, placement: opts.placement ?? 'top', closeOnOutsideClick: false });
  };
  const offs = [
    node.on('pointerenter', () => { if (!timer && !current) timer = setTimeout(show, opts.delay ?? 500); }),
    node.on('pointerleave', hide),
    node.on('pointerdown', hide),
  ];
  return () => { hide(); for (const off of offs) off(); };
}

export type MenuItem =
  | { label: string; onSelect: () => void; shortcut?: string; disabled?: boolean }
  | 'separator';

export interface MenuOptions extends Pick<OverlayOptions, 'anchor' | 'at' | 'placement' | 'offset' | 'onClose'> {
  style?: Style;
  /** Highlight colour of the active item. */
  activeColor?: ColorInput;
  label?: string;
}

/**
 * A dropdown or context menu: Up/Down/Home/End move, Enter/Space choose, Escape or a press
 * outside closes. Opens at `anchor` or `at` under `root` (usually `app.root`).
 */
export function menu(root: UINode, items: MenuItem[], opts: MenuOptions = {}): Overlay {
  const active = opts.activeColor ?? '#2b3350';
  const rows: { node: UINode; item: Exclude<MenuItem, 'separator'> }[] = [];
  let index = -1;
  let overlay: Overlay | null = null;

  const highlight = (i: number) => {
    if (index >= 0) rows[index].node.setStyle({ backgroundColor: 'transparent' });
    index = i;
    if (index >= 0) rows[index].node.setStyle({ backgroundColor: active });
  };
  const choose = (i: number) => {
    const r = rows[i];
    if (!r || r.item.disabled) return;
    overlay?.close();
    r.item.onSelect();
  };
  const step = (from: number, dir: 1 | -1) => {
    for (let k = 1; k <= rows.length; k++) {
      const i = (from + dir * k + rows.length * 2) % rows.length;
      if (!rows[i].item.disabled) return i;
    }
    return -1;
  };

  const children = items.map((it) => {
    if (it === 'separator') return view({ height: 1, margin: [4, 0, 4, 0], backgroundColor: '#2a3042' });
    const row = view(
      { flexDirection: 'row', alignItems: 'center', gap: 24, padding: [6, 10, 6, 10], borderRadius: 5, opacity: it.disabled ? 0.45 : 1, cursor: it.disabled ? 'default' : 'pointer' },
      [
        text(it.label, { color: '#e6e9f2', fontSize: 13, flexGrow: 1 }),
        ...(it.shortcut ? [text(it.shortcut, { color: '#7d859c', fontSize: 12 })] : []),
      ],
      { role: 'menuitem', label: it.label },
    );
    const i = rows.length;
    rows.push({ node: row, item: it });
    row.on('pointerenter', () => { if (!it.disabled) highlight(i); });
    row.on('click', () => choose(i));
    return row;
  });

  const box = view({
    padding: 4, minWidth: 160, borderRadius: 8, backgroundColor: '#161a24', borderWidth: 1, borderColor: '#2a3042',
    shadowColor: 'rgba(0,0,0,0.45)', shadowBlur: 18, shadowOffsetY: 6, ...opts.style,
  }, children, { role: 'menu', label: opts.label, tabIndex: -1 });
  box.on('keydown', (e: UIEvent) => {
    switch (e.key) {
      case 'ArrowDown': highlight(step(index < 0 ? -1 : index, 1)); break;
      case 'ArrowUp': highlight(step(index < 0 ? 0 : index, -1)); break;
      case 'Home': highlight(step(-1, 1)); break;
      case 'End': highlight(step(0, -1)); break;
      case 'Enter': case ' ': if (index >= 0) choose(index); break;
      case 'Tab': overlay?.close(); return;
      default: return;
    }
    e.preventDefault();
  });

  overlay = openOverlay(root, box, {
    anchor: opts.anchor, at: opts.at, placement: opts.placement, offset: opts.offset ?? 4,
    initialFocus: box, onClose: opts.onClose,
  });
  return overlay;
}

/**
 * Open a menu where `node` is right-clicked (or on Shift+F10 / the context-menu key while it has
 * focus). `items` can be a function to build the menu at that moment. Returns a remover.
 */
export function contextMenu(node: UINode, items: MenuItem[] | ((e: UIEvent) => MenuItem[]), opts: Omit<MenuOptions, 'anchor' | 'at'> = {}): () => void {
  const openAt = (e: UIEvent, at: { x: number; y: number }) => {
    e.preventDefault();
    menu(node.root(), typeof items === 'function' ? items(e) : items, { ...opts, at });
  };
  const offs = [
    node.on('pointerdown', (e: UIEvent) => { if (e.button === 2) openAt(e, { x: e.x, y: e.y }); }),
    node.on('keydown', (e: UIEvent) => {
      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        const a = node.abs;
        openAt(e, { x: a.x + 8, y: a.y + a.height });
      }
    }),
  ];
  return () => { for (const off of offs) off(); };
}
