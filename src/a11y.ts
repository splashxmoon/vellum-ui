import type { UINode } from './core/node.js';
import { dispatch, UIEvent, type InputManager } from './input/events.js';

/** Roles whose content is their name; anything else with a role is a container. */
const LEAF_ROLES = new Set(['button', 'link', 'textbox', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'heading', 'img', 'slider', 'progressbar']);

/** Make `parent`'s element children exactly `kids`, touching the DOM only if they differ. */
function reconcile(parent: HTMLElement, kids: HTMLElement[]): void {
  const cur = parent.children;
  let same = cur.length === kids.length;
  for (let i = 0; same && i < kids.length; i++) same = cur[i] === kids[i];
  if (!same) parent.replaceChildren(...kids);
}

const ROLE_ATTRS: Record<string, Record<string, string>> = {
  heading: { 'aria-level': '2' },
  textbox: { 'aria-multiline': 'false' },
};

/** Visible text inside a node, for accessible names of controls without a label. */
function collectText(n: UINode): string {
  if (n.kind === 'text') return n.text;
  return n.children.map(collectText).filter(Boolean).join(' ');
}

/**
 * Canvas pixels mean nothing to screen readers. This keeps an invisible DOM mirror of what is on
 * screen: nodes with a role or label become elements with that role and accessible name, and
 * plain text becomes text, each positioned over its pixels so screen reader highlights line up.
 * Activating a mirrored control (screen reader "click") clicks the node; Vellum focus moves the
 * DOM focus so the screen reader announces it. Only painted (on-screen) nodes are mirrored, and
 * syncing is debounced, so a 10,000-row list costs a few dozen elements.
 */
export class AccessibilityMirror {
  readonly root: HTMLDivElement;
  private els = new Map<UINode, HTMLElement>();
  private scheduled: ReturnType<typeof setTimeout> | null = null;

  constructor(private canvas: HTMLCanvasElement, private getRoot: () => UINode, private input: InputManager, label: string) {
    const r = document.createElement('div');
    r.setAttribute('role', 'application');
    r.setAttribute('aria-label', label);
    Object.assign(r.style, {
      position: 'fixed', overflow: 'hidden', pointerEvents: 'none', color: 'transparent',
      background: 'transparent', zIndex: '0', margin: '0', padding: '0',
    } satisfies Partial<CSSStyleDeclaration>);
    canvas.insertAdjacentElement('afterend', r);
    this.root = r;
  }

  private firstPending = 0;

  /**
   * Ask for a sync once things settle: debounced by 150 ms, but at most every 1 s while
   * something animates continuously, so the DOM work stays off the hot path.
   */
  schedule(): void {
    const now = performance.now();
    if (this.scheduled) {
      if (now - this.firstPending > 1000) return; // let the pending one fire
      clearTimeout(this.scheduled);
    } else {
      this.firstPending = now;
    }
    this.scheduled = setTimeout(() => { this.scheduled = null; this.sync(); }, 150);
  }

  sync(): void {
    const rect = this.canvas.getBoundingClientRect();
    Object.assign(this.root.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    const seen = new Set<UINode>();
    // Builds the element list for one DOM parent. Leaf controls (button, textbox...) take their
    // text as their name; container roles (list, group, navigation...) nest their children.
    const walk = (n: UINode, ox: number, oy: number, out: HTMLElement[]) => {
      const s = n.computed;
      if (!n._subtreePainted || s.display === 'none' || (s.opacity ?? 1) <= 0.001) return;
      const control = !!(n.role || n.label);
      const isText = n.kind === 'text' && n.text.trim() !== '';
      if (n.painted && (control || isText)) {
        const el = this.els.get(n) ?? this.create(n);
        const leaf = !n.role || LEAF_ROLES.has(n.role);
        this.update(n, el, control, leaf, ox, oy);
        out.push(el);
        seen.add(n);
        if (n.role && leaf) return;
        if (n.role) {
          const kids: HTMLElement[] = [];
          for (const c of n.children) walk(c, n.abs.x, n.abs.y, kids);
          reconcile(el, kids);
          return;
        }
      }
      for (const c of n.children) walk(c, ox, oy, out);
    };
    const top: HTMLElement[] = [];
    walk(this.getRoot(), 0, 0, top);
    for (const [n, el] of this.els) if (!seen.has(n)) { el.remove(); this.els.delete(n); }
    reconcile(this.root, top);
  }

  /** Mirror Vellum focus into the DOM so screen readers announce it. */
  focusChanged(node: UINode | null): void {
    if (!node || node.acceptsText) return; // the text bridge holds DOM focus for text fields
    this.sync();
    this.els.get(node)?.focus({ preventScroll: true });
  }

  private create(n: UINode): HTMLElement {
    const el = document.createElement(n.kind === 'text' && !n.role ? 'span' : 'div');
    el.style.position = 'absolute';
    el.style.whiteSpace = 'pre';
    el.style.overflow = 'hidden';
    el.style.font = '1px sans-serif';
    if (n.role) {
      el.setAttribute('role', n.role);
      for (const [k, v] of Object.entries(ROLE_ATTRS[n.role] ?? {})) el.setAttribute(k, v);
    }
    if (n.tabIndex !== undefined) {
      el.tabIndex = -1;
      el.addEventListener('focus', () => { if (this.input.focused !== n) this.input.focus(n); });
    }
    if (n.role === 'button' || n.role === 'link' || n.role === 'checkbox' || n.role === 'tab' || n.role === 'menuitem') {
      el.addEventListener('click', (e) => {
        // Real pointer clicks never reach here (pointer-events: none); this is assistive tech.
        e.preventDefault();
        const a = n.abs;
        dispatch(new UIEvent('click', n, { x: a.x + a.width / 2, y: a.y + a.height / 2 }));
      });
    }
    this.els.set(n, el);
    return el;
  }

  private update(n: UINode, el: HTMLElement, control: boolean, leaf: boolean, ox: number, oy: number): void {
    const a = n.abs;
    const st = el.style;
    const left = `${a.x - ox}px`, top = `${a.y - oy}px`, width = `${a.width}px`, height = `${a.height}px`;
    if (st.left !== left) st.left = left;
    if (st.top !== top) st.top = top;
    if (st.width !== width) st.width = width;
    if (st.height !== height) st.height = height;
    if (control && !leaf) {
      // Container: named only if labelled; its children are its content.
      if (n.label && el.getAttribute('aria-label') !== n.label) el.setAttribute('aria-label', n.label);
    } else if (control) {
      const name = n.label ?? collectText(n);
      if (el.getAttribute('aria-label') !== name) el.setAttribute('aria-label', name);
      if (n.role === 'textbox' && el.textContent !== collectText(n)) el.textContent = collectText(n);
    } else if (el.textContent !== n.text) {
      el.textContent = n.text;
    }
  }

  destroy(): void {
    if (this.scheduled) clearTimeout(this.scheduled);
    this.root.remove();
  }
}
