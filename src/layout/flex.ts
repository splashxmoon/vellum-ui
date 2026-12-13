import { paintCache, type UINode } from '../core/node.js';
import { DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE, edges, fontString, type Length, type Style } from '../core/style.js';
import { breakLines, type TextMeasurer } from '../text/text.js';

interface Size { w: number; h: number }

/**
 * Lay out a tree whose styles have been resolved (see resolveStyles).
 *
 * A single-line flexbox: direction row/column (column by default, like React Native),
 * grow/shrink, gap, padding, margin, border, justify/align, min/max sizes,
 * absolute positioning, and scroll containers (whose main axis is unbounded).
 *
 * Each node is measured (sizes only, memoized) as often as its ancestors need, then placed
 * once in a final pass that writes `layout`, so the cost stays close to linear even for deep
 * trees of stretched boxes. Layout is incremental: measurements and placements are cached on
 * each node and only dropped for nodes whose subtree changed geometry (see _markLayoutDirty),
 * so editing one label re-lays out its ancestor chain, not the whole tree.
 */
/** Nodes to notify after a layout pass: 'resize' (size changed) and 'layout' (re-laid out at all). */
export interface LayoutEvents {
  resized: UINode[];
  laidOut: UINode[];
}

export function computeLayout(root: UINode, width: number, height: number, measurer: TextMeasurer): LayoutEvents {
  const pass = new LayoutPass(measurer);
  root.layout.x = 0;
  root.layout.y = 0;
  // The root fills the viewport unless it asks for its own size.
  const s = root.computed;
  const fw = s.width === undefined || s.width === 'auto' ? width : undefined;
  const fh = s.height === undefined || s.height === 'auto' ? height : undefined;
  const before = root._layoutDirty ? '' : root._finalKey.join();
  pass.run(root, fw, fh, width, height, width, height, true);
  // Anything that could have moved invalidates the draw list's cached subtree bounds.
  if (before === '' || before !== root._finalKey.join()) paintCache.inkEpoch++;
  return { resized: pass.resized, laidOut: pass.laidOut };
}

/** Equality where NaN (an unset forced size) equals NaN. */
function same(a: number, b: number): boolean {
  return a === b || (a !== a && b !== b);
}

function resolveLen(v: Length | undefined, base: number): number | undefined {
  if (v === undefined || v === 'auto') return undefined;
  if (typeof v === 'number') return v;
  const pct = parseFloat(v);
  return Number.isFinite(base) ? (base * pct) / 100 : undefined;
}

function clamp(v: number, min: number | undefined, max: number | undefined): number {
  if (max !== undefined && v > max) v = max;
  if (min !== undefined && v < min) v = min;
  return Math.max(0, v);
}

export function fontOf(s: Style): string {
  return fontString(s.fontWeight, s.fontSize ?? DEFAULT_FONT_SIZE, s.fontFamily ?? DEFAULT_FONT_FAMILY);
}

export function lineHeightOf(s: Style): number {
  const size = s.fontSize ?? DEFAULT_FONT_SIZE;
  return s.lineHeight ?? Math.round(size * 1.3);
}

interface Item {
  node: UINode;
  basis: number;
  main: number;
  cross: number;
  mStart: number; mEnd: number;     // margins on the main axis
  cStart: number; cEnd: number;     // margins on the cross axis
  align: 'start' | 'center' | 'end' | 'stretch';
  stretch: boolean;
  grow: number;
  shrink: number;
}

class LayoutPass {
  /** Nodes listening for 'resize' whose size changed in this pass. */
  readonly resized: UINode[] = [];
  /** Nodes listening for 'layout' that were laid out (not served from cache) in this pass. */
  readonly laidOut: UINode[] = [];
  constructor(private m: TextMeasurer) {}

  /**
   * fw/fh: sizes forced by the parent. aw/ah: space available (after margins).
   * pw/ph: what percentages resolve against (the parent's content box). final: write layout output.
   */
  run(node: UINode, fw: number | undefined, fh: number | undefined, aw: number, ah: number, pw: number, ph: number, final: boolean): Size {
    const kw = fw ?? NaN, kh = fh ?? NaN;
    if (final) {
      // Clean subtree laid out with the same inputs last time: its layout is still valid.
      const k = node._finalKey;
      if (!node._layoutDirty && k.length === 6 && same(k[0], kw) && same(k[1], kh) && k[2] === aw && k[3] === ah && k[4] === pw && k[5] === ph) {
        return node._finalSize;
      }
      const prev = node._finalSize;
      const size = this.compute(node, fw, fh, aw, ah, pw, ph, true);
      if ((size.w !== prev.w || size.h !== prev.h) && node.hasHandlers('resize')) this.resized.push(node);
      if (node.hasHandlers('layout')) this.laidOut.push(node);
      k.length = 6;
      k[0] = kw; k[1] = kh; k[2] = aw; k[3] = ah; k[4] = pw; k[5] = ph;
      node._finalSize = size;
      node._layoutDirty = false;
      return size;
    }
    const c = node._measure;
    for (let i = 0; i < c.length; i += 8) {
      if (same(c[i], kw) && same(c[i + 1], kh) && c[i + 2] === aw && c[i + 3] === ah && c[i + 4] === pw && c[i + 5] === ph) {
        return { w: c[i + 6], h: c[i + 7] };
      }
    }
    const size = this.compute(node, fw, fh, aw, ah, pw, ph, false);
    if (c.length >= 8 * 8) c.length = 0; // e.g. during a window resize drag
    c.push(kw, kh, aw, ah, pw, ph, size.w, size.h);
    return size;
  }

  private compute(node: UINode, fw: number | undefined, fh: number | undefined, aw: number, ah: number, pw: number, ph: number, final: boolean): Size {
    const s = node.computed;
    if (s.display === 'none') {
      if (final) { node.layout.width = node.layout.height = 0; node.textLines = node.textLines.length ? [] : node.textLines; }
      return { w: 0, h: 0 };
    }
    const [pt, pr, pb, pl] = edges(s.padding);
    const bw = s.borderWidth ?? 0;
    const padL = pl + bw, padR = pr + bw, padT = pt + bw, padB = pb + bw;
    const padH = padL + padR, padV = padT + padB;

    let w = fw ?? resolveLen(s.width, pw);
    let h = fh ?? resolveLen(s.height, ph);
    if (fw === undefined && w !== undefined) w = clamp(w, s.minWidth, s.maxWidth);
    if (fh === undefined && h !== undefined) h = clamp(h, s.minHeight, s.maxHeight);

    const finish = (cw: number, ch: number): Size => {
      const outW = w ?? clamp(cw, s.minWidth, s.maxWidth);
      const outH = h ?? clamp(ch, s.minHeight, s.maxHeight);
      if (final) {
        node.layout.width = outW;
        node.layout.height = outH;
      }
      return { w: outW, h: outH };
    };

    if (node.kind === 'text') {
      const font = fontOf(s);
      const limit = Math.min(w ?? aw, s.maxWidth ?? Infinity) - padH;
      const lines = breakLines(node.text, font, Math.max(0, limit), s.whiteSpace !== 'nowrap', this.m);
      let tw = 0;
      for (const l of lines) tw = Math.max(tw, l.width);
      const th = lines.length * lineHeightOf(s);
      if (final) {
        node.textLines = lines;
        node.contentWidth = tw + padH;
        node.contentHeight = th + padV;
      }
      return finish(Math.ceil(tw) + padH, th + padV);
    }

    if (node.kind === 'image') {
      const nw = node.naturalWidth, nh = node.naturalHeight;
      let iw = nw, ih = nh;
      if (w !== undefined && h === undefined && nw > 0) ih = ((w - padH) * nh) / nw;
      if (h !== undefined && w === undefined && nh > 0) iw = ((h - padV) * nw) / nh;
      return finish(iw + padH, ih + padV);
    }

    return this.container(node, s, w, h, aw, ah, padL, padR, padT, padB, final, finish);
  }

  private container(
    node: UINode, s: Style,
    w: number | undefined, h: number | undefined, aw: number, ah: number,
    padL: number, padR: number, padT: number, padB: number,
    final: boolean, finish: (cw: number, ch: number) => Size,
  ): Size {
    const padH = padL + padR, padV = padT + padB;
    const isRow = s.flexDirection === 'row';
    const scroll = s.overflow === 'scroll';
    const gap = s.gap ?? 0;
    const alignItems = s.alignItems ?? 'stretch';

    const availInnerW = Math.max(0, Math.min(w ?? aw, s.maxWidth ?? Infinity) - padH);
    const availInnerH = Math.max(0, Math.min(h ?? ah, s.maxHeight ?? Infinity) - padV);
    const innerMain = (isRow ? w : h) !== undefined ? Math.max(0, (isRow ? w! : h!) - (isRow ? padH : padV)) : undefined;
    let innerCross = (isRow ? h : w) !== undefined ? Math.max(0, (isRow ? h! : w!) - (isRow ? padV : padH)) : undefined;
    const availMain = scroll ? Infinity : isRow ? availInnerW : availInnerH;
    const availCross = isRow ? availInnerH : availInnerW;

    const flow: UINode[] = [];
    const absolute: UINode[] = [];
    for (const c of node.children) {
      if (c.computed.display === 'none') {
        if (final) { this.compute(c, 0, 0, 0, 0, 0, 0, true); c.layout.x = c.layout.y = 0; }
        continue;
      }
      (c.computed.position === 'absolute' ? absolute : flow).push(c);
    }

    // Percentages resolve against this box's content size (or the space it has, while that is unknown).
    let baseW = w !== undefined ? Math.max(0, w - padH) : availInnerW;
    let baseH = h !== undefined ? Math.max(0, h - padV) : availInnerH;
    // Child sizes are passed to run() as (width, height); these helpers map main/cross onto that.
    const measure = (c: UINode, main: number | undefined, cross: number | undefined, aMain: number, aCross: number, fin: boolean) =>
      isRow ? this.run(c, main, cross, aMain, aCross, baseW, baseH, fin) : this.run(c, cross, main, aCross, aMain, baseW, baseH, fin);
    const mainOf = (sz: Size) => (isRow ? sz.w : sz.h);
    const crossOf = (sz: Size) => (isRow ? sz.h : sz.w);

    // 1. Hypothetical sizes.
    const items: Item[] = flow.map((c) => {
      const cs = c.computed;
      const [mt, mr, mb, ml] = edges(cs.margin);
      const mStart = isRow ? ml : mt, mEnd = isRow ? mr : mb;
      const cStart = isRow ? mt : ml, cEnd = isRow ? mb : mr;
      const align = cs.alignSelf && cs.alignSelf !== 'auto' ? cs.alignSelf : alignItems;
      const crossLen = isRow ? cs.height : cs.width;
      const stretch = align === 'stretch' && (crossLen === undefined || crossLen === 'auto');
      const forcedCross = stretch && innerCross !== undefined ? Math.max(0, innerCross - cStart - cEnd) : undefined;
      const flexBasis = resolveLen(cs.flexBasis, isRow ? baseW : baseH);
      const sz = measure(c, flexBasis, forcedCross, availMain - mStart - mEnd, availCross - cStart - cEnd, false);
      return {
        node: c, basis: mainOf(sz), main: mainOf(sz), cross: crossOf(sz),
        mStart, mEnd, cStart, cEnd, align, stretch,
        grow: cs.flexGrow ?? 0,
        shrink: scroll ? 0 : cs.flexShrink ?? 1,
      };
    });

    // 2. Resolve flexible lengths against the container's main size.
    const gaps = gap * Math.max(0, items.length - 1);
    const used = () => items.reduce((a, it) => a + it.main + it.mStart + it.mEnd, 0) + gaps;
    if (innerMain !== undefined) {
      const free = innerMain - used();
      if (free > 0) {
        const totalGrow = items.reduce((a, it) => a + it.grow, 0);
        if (totalGrow > 0) for (const it of items) it.main += (free * it.grow) / totalGrow;
      } else if (free < 0) {
        const totalShrink = items.reduce((a, it) => a + it.shrink * it.basis, 0);
        if (totalShrink > 0) for (const it of items) it.main = Math.max(0, it.main + (free * it.shrink * it.basis) / totalShrink);
      }
      for (const it of items) {
        const cs = it.node.computed;
        it.main = clamp(it.main, isRow ? cs.minWidth : cs.minHeight, isRow ? cs.maxWidth : cs.maxHeight);
      }
    }

    // 3. Items whose main size changed re-measure their cross size (e.g. text re-wraps).
    for (const it of items) {
      if (Math.abs(it.main - it.basis) > 1e-6) {
        const forcedCross = it.stretch && innerCross !== undefined ? Math.max(0, innerCross - it.cStart - it.cEnd) : undefined;
        it.cross = crossOf(measure(it.node, it.main, forcedCross, it.main, availCross - it.cStart - it.cEnd, false));
      }
    }

    // 4. Container size.
    const contentMain = used();
    const contentCross = items.reduce((a, it) => Math.max(a, it.cross + it.cStart + it.cEnd), 0);
    const size = isRow ? finish(contentMain + padH, contentCross + padV) : finish(contentCross + padH, contentMain + padV);
    if (innerCross === undefined) innerCross = Math.max(0, isRow ? size.h - padV : size.w - padH);

    // 5. Stretch items now that the cross size is known.
    for (const it of items) {
      if (it.stretch) it.cross = Math.max(0, innerCross - it.cStart - it.cEnd);
    }

    if (!final) return size;

    baseW = Math.max(0, size.w - padH);
    baseH = Math.max(0, size.h - padV);

    // 6. Place children (and lay each out for real, exactly once).
    const finalMain = isRow ? size.w - padH : size.h - padV;
    const mainStart = isRow ? padL : padT;
    const crossStart = isRow ? padT : padL;
    const free = Math.max(0, finalMain - contentMain);
    const n = items.length;
    let offset = 0, between = 0;
    switch (s.justifyContent ?? 'start') {
      case 'center': offset = free / 2; break;
      case 'end': offset = free; break;
      case 'space-between': between = n > 1 ? free / (n - 1) : 0; break;
      case 'space-around': between = n > 0 ? free / n : 0; offset = between / 2; break;
      case 'space-evenly': between = free / (n + 1); offset = between; break;
    }
    let pos = mainStart + offset;
    let extentMain = 0, extentCross = 0;
    for (const it of items) {
      const cross = crossOf(measure(it.node, it.main, it.cross, it.main, it.cross, true));
      const mainPos = pos + it.mStart;
      let crossPos: number;
      switch (it.align) {
        case 'center': crossPos = crossStart + it.cStart + (innerCross - it.cStart - it.cEnd - cross) / 2; break;
        case 'end': crossPos = crossStart + innerCross - it.cEnd - cross; break;
        default: crossPos = crossStart + it.cStart;
      }
      if (isRow) { it.node.layout.x = mainPos; it.node.layout.y = crossPos; }
      else { it.node.layout.x = crossPos; it.node.layout.y = mainPos; }
      pos = mainPos + it.main + it.mEnd + gap + between;
      extentMain = Math.max(extentMain, mainPos + it.main + it.mEnd);
      extentCross = Math.max(extentCross, crossPos + cross + it.cEnd);
    }

    // 7. Absolutely positioned children, against the padding box.
    const bw = s.borderWidth ?? 0;
    const boxW = size.w - 2 * bw, boxH = size.h - 2 * bw;
    for (const c of absolute) {
      const cs = c.computed;
      let cw = resolveLen(cs.width, boxW);
      let ch = resolveLen(cs.height, boxH);
      if (cw === undefined && cs.left !== undefined && cs.right !== undefined) cw = Math.max(0, boxW - cs.left - cs.right);
      if (ch === undefined && cs.top !== undefined && cs.bottom !== undefined) ch = Math.max(0, boxH - cs.top - cs.bottom);
      const sz = this.run(c, cw, ch, boxW, boxH, boxW, boxH, true);
      c.layout.x = cs.left !== undefined ? bw + cs.left : cs.right !== undefined ? size.w - bw - cs.right - sz.w : padL;
      c.layout.y = cs.top !== undefined ? bw + cs.top : cs.bottom !== undefined ? size.h - bw - cs.bottom - sz.h : padT;
    }

    // Scrollable extent, including trailing padding.
    const endMain = extentMain + (isRow ? padR : padB);
    const endCross = extentCross + (isRow ? padB : padR);
    node.contentWidth = Math.max(size.w, isRow ? endMain : endCross);
    node.contentHeight = Math.max(size.h, isRow ? endCross : endMain);
    if (scroll) {
      const max = node.maxScroll();
      node.scrollX = Math.min(node.scrollX, max.x);
      node.scrollY = Math.min(node.scrollY, max.y);
    }
    return size;
  }
}
