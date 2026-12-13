/**
 * Automatic JSX runtime (`"jsx": "react-jsx", "jsxImportSource": "vellum-ui"`).
 *
 * JSX builds real UINodes directly: no virtual DOM, nothing re-renders. Components are called
 * once (untracked); anything that should change is passed as a function and bound with an effect.
 */
import { UINode, type EventHandler, type ImageSource } from './core/node.js';
import type { Style } from './core/style.js';
import { bindProp, bindText, type MaybeAccessor, type StyleInput } from './reactive/bind.js';
import { untrack } from './reactive/signal.js';

type Primitive = string | number | boolean | null | undefined;
/** What can appear between the tags of a `<view>`. */
export type Child = UINode | Primitive | (() => Primitive) | readonly Child[];
/** What can appear between the tags of a `<text>`: strings, numbers, and functions returning them. */
export type TextChild = Primitive | (() => Primitive) | readonly TextChild[];

export type Component<P = Record<string, unknown>> = (props: P) => UINode;

interface EventProps {
  onClick?: EventHandler;
  onPointerDown?: EventHandler;
  onPointerUp?: EventHandler;
  onPointerMove?: EventHandler;
  onPointerEnter?: EventHandler;
  onPointerLeave?: EventHandler;
  onWheel?: EventHandler;
  onKeyDown?: EventHandler;
  onKeyUp?: EventHandler;
  onFocus?: EventHandler;
  onBlur?: EventHandler;
  onScroll?: EventHandler;
  onResize?: EventHandler;
  onLayout?: EventHandler;
}

/** Attributes every intrinsic element takes. Any value except handlers and `ref` may be a function. */
export interface BaseAttributes extends EventProps {
  /** A style object (values may be functions), or one function returning a partial style. */
  style?: StyleInput;
  name?: MaybeAccessor<string | undefined>;
  role?: MaybeAccessor<string | undefined>;
  label?: MaybeAccessor<string | undefined>;
  tabIndex?: MaybeAccessor<number | undefined>;
  hover?: MaybeAccessor<Partial<Style> | undefined>;
  /** Style while pressed. */
  active?: MaybeAccessor<Partial<Style> | undefined>;
  /** Style while keyboard-focused. */
  focus?: MaybeAccessor<Partial<Style> | undefined>;
  /** Called with the node once it is built. */
  ref?: (node: UINode) => void;
  key?: unknown;
}

export interface ViewAttributes extends BaseAttributes { children?: Child }
export interface TextAttributes extends BaseAttributes { children?: TextChild }
export interface ImageAttributes extends BaseAttributes {
  /** A URL (loaded in the background) or a decoded image. */
  src?: MaybeAccessor<string | ImageSource | null | undefined>;
  children?: never;
}

/** Nodes collected by `<>...</>`; spliced into the parent element, or used as a plain view at the root. */
const fragments = new WeakSet<UINode>();

function appendChildren(parent: UINode, c: unknown): void {
  if (c == null || typeof c === 'boolean') return;
  if (Array.isArray(c)) { for (const x of c) appendChildren(parent, x); return; }
  if (c instanceof UINode) {
    if (fragments.has(c) && !c.parent) {
      fragments.delete(c);
      for (const x of [...c.children]) parent.appendChild(x);
    } else {
      parent.appendChild(c);
    }
    return;
  }
  const t = new UINode('text');
  if (typeof c === 'function') {
    const fn = c as () => unknown;
    bindText(t, () => {
      const v = fn();
      if (v instanceof UINode) throw new Error('vellum: a function child must return text; use <Show> or <For> to swap nodes');
      return v;
    });
  } else {
    t.text = String(c);
  }
  parent.appendChild(t);
}

function textContent(c: unknown, parts: unknown[]): boolean {
  if (c == null || typeof c === 'boolean') return false;
  if (Array.isArray(c)) {
    let dynamic = false;
    for (const x of c) dynamic = textContent(x, parts) || dynamic;
    return dynamic;
  }
  if (c instanceof UINode) throw new Error('vellum: <text> takes strings, numbers and functions, not nodes; nest it in a <view>');
  parts.push(c);
  return typeof c === 'function';
}

function joinText(parts: unknown[]): string {
  let s = '';
  for (const p of parts) {
    const v = typeof p === 'function' ? (p as () => unknown)() : p;
    if (v != null && typeof v !== 'boolean') s += String(v);
  }
  return s;
}

function intrinsic(tag: string, props: Record<string, unknown>): UINode {
  let node: UINode;
  if (tag === 'view') {
    node = new UINode('view');
    appendChildren(node, props.children);
  } else if (tag === 'text') {
    node = new UINode('text');
    const parts: unknown[] = [];
    if (textContent(props.children, parts)) bindText(node, () => joinText(parts));
    else node.text = joinText(parts);
  } else if (tag === 'image') {
    node = new UINode('image');
    if (props.src != null) bindProp(node, 'src', props.src);
  } else {
    throw new Error(`vellum: unknown element <${tag}> (use view, text or image)`);
  }
  for (const k in props) {
    if (k === 'children' || k === 'ref' || k === 'key' || (k === 'src' && tag === 'image')) continue;
    if (!bindProp(node, k, props[k])) throw new Error(`vellum: <${tag}> has no attribute "${k}"`);
  }
  (props.ref as ((n: UINode) => void) | undefined)?.(node);
  return node;
}

/** `<>...</>`: its children join the enclosing element. */
export function Fragment(props: { children?: Child }): UINode {
  const n = new UINode('view');
  appendChildren(n, props.children);
  fragments.add(n);
  return n;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ElementType = string | ((props: any) => UINode);

export function jsx(type: ElementType, props: Record<string, unknown>, key?: unknown): UINode {
  if (typeof type === 'function') {
    // The transform lifts `key` out of props; components (like <For key={...}>) get it back.
    const p = key === undefined ? props : { ...props, key };
    return untrack(() => type(p));
  }
  return intrinsic(type, props);
}

export const jsxs = jsx;

export function jsxDEV(type: ElementType, props: Record<string, unknown>, key?: unknown): UINode {
  return jsx(type, props, key);
}

export declare namespace JSX {
  type Element = UINode;
  interface ElementChildrenAttribute { children: {} }
  interface IntrinsicAttributes { key?: unknown }
  interface IntrinsicElements {
    view: ViewAttributes;
    text: TextAttributes;
    image: ImageAttributes;
  }
}
