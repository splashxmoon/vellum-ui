import type { UINode } from '../core/node.js';
import { edges } from '../core/style.js';
import { fontOf, lineHeightOf } from '../layout/flex.js';
import { toLayout } from '../input/events.js';
import { chars, lineStartOffsets, type TextMeasurer } from './text.js';

/** A caret position: a UTF-16 offset into a text node's `text`. */
export interface TextPoint { node: UINode; index: number }

export function isSelectable(n: UINode | null): n is UINode {
  return !!n && n.kind === 'text' && n.computed.userSelect === 'text';
}

/** Negative when a comes before b in tree (reading) order. */
export function compareTreeOrder(a: UINode, b: UINode): number {
  if (a === b) return 0;
  const pa: UINode[] = [], pb: UINode[] = [];
  for (let n: UINode | null = a; n; n = n.parent) pa.push(n);
  for (let n: UINode | null = b; n; n = n.parent) pb.push(n);
  let i = pa.length - 1, j = pb.length - 1;
  if (pa[i] !== pb[j]) return 0; // different trees
  while (i > 0 && j > 0 && pa[i - 1] === pb[j - 1]) { i--; j--; }
  if (i === 0) return -1; // a is an ancestor of b
  if (j === 0) return 1;
  const parent = pa[i];
  return parent.children.indexOf(pa[i - 1]) - parent.children.indexOf(pb[j - 1]);
}

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Text selection across selectable text nodes (style `userSelect: 'text'`), like a DOM selection:
 * an anchor where it started and a focus that follows the pointer, possibly in another node.
 * Owned by the App; the draw list paints `rangeOf(node)` behind the glyphs.
 */
export class TextSelection {
  anchor: TextPoint | null = null;
  focus: TextPoint | null = null;
  /** Called whenever the selection changes (the App schedules a frame). */
  onChange?: () => void;

  constructor(private getRoot: () => UINode, private getMeasurer: () => TextMeasurer) {}

  get isEmpty(): boolean {
    const a = this.anchor, f = this.focus;
    return !a || !f || (a.node === f.node && a.index === f.index);
  }

  set(anchor: TextPoint | null, focus: TextPoint | null = anchor): void {
    const a = this.anchor, f = this.focus;
    if (a?.node === anchor?.node && a?.index === anchor?.index && f?.node === focus?.node && f?.index === focus?.index) return;
    this.anchor = anchor;
    this.focus = focus;
    this.onChange?.();
  }

  clear(): void { this.set(null); }

  /** Move the focus end, keeping the anchor. */
  extend(to: TextPoint): void {
    if (!this.anchor) this.set(to);
    else this.set(this.anchor, to);
  }

  /** [start, end] in reading order. */
  range(): [TextPoint, TextPoint] | null {
    const a = this.anchor, f = this.focus;
    if (!a || !f || this.isEmpty) return null;
    const c = a.node === f.node ? a.index - f.index : compareTreeOrder(a.node, f.node);
    return c <= 0 ? [a, f] : [f, a];
  }

  /** The selected slice [start, end) of one node's text, or null. Used by the draw list. */
  rangeOf(node: UINode): [number, number] | null {
    const r = this.range();
    if (!r || !isSelectable(node)) return null;
    const [s, e] = r;
    const len = node.text.length;
    if (s.node === node && e.node === node) return [s.index, e.index];
    if (s.node === node) return s.index < len ? [s.index, len] : null;
    if (e.node === node) return e.index > 0 ? [0, e.index] : null;
    if (compareTreeOrder(s.node, node) < 0 && compareTreeOrder(node, e.node) < 0) return len > 0 ? [0, len] : null;
    return null;
  }

  /** The selected text, with a line break between nodes. */
  text(): string {
    const r = this.range();
    if (!r) return '';
    const [s, e] = r;
    if (s.node === e.node) return s.node.text.slice(s.index, e.index);
    const parts: string[] = [];
    let on = false;
    const walk = (n: UINode): boolean => {
      if (n === s.node) { on = true; parts.push(n.text.slice(s.index)); }
      else if (n === e.node) { parts.push(n.text.slice(0, e.index)); return true; }
      else if (on && isSelectable(n) && n.computed.display !== 'none') parts.push(n.text);
      for (const c of n.children) if (walk(c)) return true;
      return false;
    };
    walk(this.getRoot());
    return parts.join('\n');
  }

  /** Select the whole text of a node. */
  selectNode(node: UINode): void {
    this.set({ node, index: 0 }, { node, index: node.text.length });
  }

  /** Select the word (or run of spaces/punctuation) around a point. Steps by code point, so astral letters count. */
  selectWord(p: TextPoint): void {
    const t = p.node.text;
    if (t.length === 0) return;
    let i = Math.min(p.index, t.length - 1);
    if (i > 0 && isLowSurrogate(t.charCodeAt(i))) i--; // never start inside a surrogate pair
    const at = (k: number) => String.fromCodePoint(t.codePointAt(k)!);
    const isWord = WORD.test(at(i));
    const same = (c: string) => (isWord ? WORD.test(c) : !WORD.test(c) && c !== '\n');
    let s = i, e = i + at(i).length;
    while (s > 0) {
      const prev = s >= 2 && isLowSurrogate(t.charCodeAt(s - 1)) && isHighSurrogate(t.charCodeAt(s - 2)) ? s - 2 : s - 1;
      if (!same(at(prev))) break;
      s = prev;
    }
    while (e < t.length && same(at(e))) e += at(e).length;
    this.set({ node: p.node, index: s }, { node: p.node, index: e });
  }

  /** Caret position in `node` closest to the screen point (x, y). */
  pointIn(node: UINode, x: number, y: number): TextPoint {
    const [lx, ly] = toLayout(node, x, y);
    const s = node.computed;
    const [pt, pr, , pl] = edges(s.padding);
    const bw = s.borderWidth ?? 0;
    const cx = lx - (node.abs.x + pl + bw), cy = ly - (node.abs.y + pt + bw);
    const content = node.text;
    const lines = node.textLines;
    if (cy < 0) return { node, index: 0 };
    const lh = lineHeightOf(s);
    if (lines.length === 0 || cy >= lines.length * lh) return { node, index: content.length };
    const starts = lineStartOffsets(content, lines);
    const i = Math.min(lines.length - 1, Math.floor(cy / lh));
    const line = lines[i];
    const contentW = node.layout.width - pl - pr - 2 * bw;
    let pos = s.textAlign === 'center' ? (contentW - line.width) / 2 : s.textAlign === 'right' ? contentW - line.width : 0;
    const m = this.getMeasurer(), font = fontOf(s);
    let idx = starts[i];
    for (const ch of chars(line.text)) {
      const a = m.advance(ch, font);
      if (cx < pos + a / 2) return { node, index: idx };
      pos += a;
      idx += ch.length;
    }
    return { node, index: idx };
  }

  /** The caret position nearest (x, y) among the painted selectable text nodes (used while dragging). */
  pointAt(x: number, y: number): TextPoint | null {
    let best: UINode | null = null, bestDy = Infinity, bestDx = Infinity;
    const visit = (n: UINode) => {
      if (!n._subtreePainted) return;
      if (n.painted && isSelectable(n)) {
        const [lx, ly] = toLayout(n, x, y);
        const a = n.abs;
        const dy = Math.max(a.y - ly, 0, ly - (a.y + a.height));
        const dx = Math.max(a.x - lx, 0, lx - (a.x + a.width));
        if (dy < bestDy || (dy === bestDy && dx < bestDx)) { best = n; bestDy = dy; bestDx = dx; }
      }
      for (const c of n.children) visit(c);
    };
    visit(this.getRoot());
    return best ? this.pointIn(best, x, y) : null;
  }
}
