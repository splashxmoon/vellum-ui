import { paintCache, type ImageSource, type UINode } from '../core/node.js';
import { DEFAULT_FONT_SIZE, edges, parseColor, radii, type RGBA, type Style } from '../core/style.js';
import { fontOf, lineHeightOf } from '../layout/flex.js';
import { chars, type GlyphProvider } from '../text/text.js';

/**
 * One instance = one quad, 28 floats (112 bytes):
 *   0  rect        x, y, w, h            (CSS px)
 *   4  fill        r, g, b, a            (premultiplied, opacity applied)
 *   8  border      r, g, b, a            (premultiplied)
 *  12  radii       tl, tr, br, bl
 *  16  params      borderWidth, softness (blur), mode, unused
 *  20  uv          u0, v0, u1, v1
 *  24  clip        x0, y0, x1, y1        (CSS px, absolute)
 */
export const FLOATS_PER_INSTANCE = 28;
export const BYTES_PER_INSTANCE = FLOATS_PER_INSTANCE * 4;

export const MODE_SOLID = 0;
export const MODE_TEXT = 1;
export const MODE_IMAGE = 2;
/** Box shadow: blurred rounded rect with the box itself cut out (uv = box rect, border = box radii). */
export const MODE_SHADOW = 3;

/** A run of instances drawn with one texture bound. `null` means the glyph atlas. */
export interface Batch {
  texture: ImageSource | null;
  first: number;
  count: number;
}

export type ClipRect = [number, number, number, number];

export class DrawList {
  data = new Float32Array(FLOATS_PER_INSTANCE * 1024);
  count = 0;
  batches: Batch[] = [];
  /** The current batch accepts solid quads regardless of texture. */
  private current: Batch | null = null;

  reset(): void {
    this.count = 0;
    this.batches.length = 0;
    this.current = null;
  }

  private reserve(): number {
    if ((this.count + 1) * FLOATS_PER_INSTANCE > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    return this.count++ * FLOATS_PER_INSTANCE;
  }

  private batchFor(texture: ImageSource | null, solid: boolean): void {
    const cur = this.current;
    if (cur && (solid || cur.texture === texture)) { cur.count++; return; }
    const b: Batch = { texture, first: this.count - 1, count: 1 };
    this.batches.push(b);
    this.current = b;
  }

  push(
    x: number, y: number, w: number, h: number,
    fill: RGBA, border: RGBA, r: readonly number[], borderWidth: number, softness: number,
    mode: number, uv: readonly number[], clip: ClipRect, texture: ImageSource | null,
  ): void {
    const o = this.reserve();
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = w; d[o + 3] = h;
    d[o + 4] = fill[0]; d[o + 5] = fill[1]; d[o + 6] = fill[2]; d[o + 7] = fill[3];
    d[o + 8] = border[0]; d[o + 9] = border[1]; d[o + 10] = border[2]; d[o + 11] = border[3];
    d[o + 12] = r[0]; d[o + 13] = r[1]; d[o + 14] = r[2]; d[o + 15] = r[3];
    d[o + 16] = borderWidth; d[o + 17] = softness; d[o + 18] = mode; d[o + 19] = 0;
    d[o + 20] = uv[0]; d[o + 21] = uv[1]; d[o + 22] = uv[2]; d[o + 23] = uv[3];
    d[o + 24] = clip[0]; d[o + 25] = clip[1]; d[o + 26] = clip[2]; d[o + 27] = clip[3];
    this.batchFor(texture, mode === MODE_SOLID || mode === MODE_SHADOW);
  }

  /** Read back instance i as an object (tests, debugging). */
  instance(i: number) {
    const d = this.data, o = i * FLOATS_PER_INSTANCE;
    return {
      rect: [d[o], d[o + 1], d[o + 2], d[o + 3]],
      fill: [d[o + 4], d[o + 5], d[o + 6], d[o + 7]],
      border: [d[o + 8], d[o + 9], d[o + 10], d[o + 11]],
      radii: [d[o + 12], d[o + 13], d[o + 14], d[o + 15]],
      borderWidth: d[o + 16], softness: d[o + 17], mode: d[o + 18],
      uv: [d[o + 20], d[o + 21], d[o + 22], d[o + 23]],
      clip: [d[o + 24], d[o + 25], d[o + 26], d[o + 27]],
    };
  }
}

const ZERO4 = [0, 0, 0, 0] as const;
const NO_COLOR: RGBA = [0, 0, 0, 0];

function premul(c: RGBA, opacity: number): RGBA {
  const a = c[3] * opacity;
  return [c[0] * a, c[1] * a, c[2] * a, a];
}

function intersect(a: ClipRect, b: ClipRect): ClipRect {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

function overlaps(x: number, y: number, w: number, h: number, c: ClipRect): boolean {
  return x < c[2] && x + w > c[0] && y < c[3] && y + h > c[1] && c[2] > c[0] && c[3] > c[1];
}

export interface BuildOptions {
  width: number;
  height: number;
  dpr: number;
  glyphs: GlyphProvider;
}

/**
 * Walk a laid-out tree and emit quads in paint order (parents under children, siblings in order).
 * Also records each node's absolute rect and clip for hit-testing, and skips anything outside its clip.
 */
export function buildDrawList(root: UINode, list: DrawList, opts: BuildOptions): void {
  list.reset();
  walk(root, 0, 0, 1, [0, 0, opts.width, opts.height], list, opts);
}

function walk(node: UINode, px: number, py: number, parentOpacity: number, clip: ClipRect, list: DrawList, o: BuildOptions): void {
  const s = node.computed;
  const opacity = parentOpacity * (s.opacity ?? 1);
  if (s.display === 'none' || opacity <= 0.001) {
    markHidden(node);
    // Draws nothing; any change that makes it show again relayouts or dirties the ink.
    node._inkL = node._inkT = node._inkR = node._inkB = 0;
    node._inkEpoch = paintCache.inkEpoch;
    node._inkDirty = false;
    return;
  }

  const x = px + node.layout.x + (s.translateX ?? 0);
  const y = py + node.layout.y + (s.translateY ?? 0);
  const w = node.layout.width;
  const h = node.layout.height;
  node.abs.x = x; node.abs.y = y; node.abs.width = w; node.abs.height = h;
  node.clip = clip;

  // Nothing in this subtree can reach the clip (bounds cached from an earlier build, still valid):
  // skip it without visiting its descendants. This is what keeps scrolling long content cheap.
  if (!node._inkDirty && node._inkEpoch === paintCache.inkEpoch
    && !overlaps(x + node._inkL, y + node._inkT, node._inkR - node._inkL, node._inkB - node._inkT, clip)) {
    markHidden(node);
    return;
  }

  node.painted = overlaps(x, y, w, h, clip);
  let inkL = 0, inkT = 0, inkR = w, inkB = h;

  const r = radii(s.borderRadius);
  const bw = s.borderWidth ?? 0;

  // Shadow: a blurred rounded rect behind the box. Cull it on its own extent.
  if (s.shadowColor) {
    const sc = parseColor(s.shadowColor);
    if (sc[3] > 0) {
      const spread = s.shadowSpread ?? 0;
      const blur = s.shadowBlur ?? 0;
      const sx = x + (s.shadowOffsetX ?? 0) - spread;
      const sy = y + (s.shadowOffsetY ?? 0) - spread;
      const sw = w + spread * 2, sh = h + spread * 2;
      inkL = Math.min(inkL, sx - blur - x); inkT = Math.min(inkT, sy - blur - y);
      inkR = Math.max(inkR, sx + sw + blur - x); inkB = Math.max(inkB, sy + sh + blur - y);
      if (overlaps(sx - blur, sy - blur, sw + blur * 2, sh + blur * 2, clip)) {
        const sr = r.map((v) => (v > 0 ? v + spread : 0));
        // Like CSS box-shadow, nothing is drawn under the box itself, so a ring around a
        // transparent container stays a ring.
        list.push(sx, sy, sw, sh, premul(sc, opacity), r as RGBA, sr, 0, blur, MODE_SHADOW, [x, y, w, h], clip, null);
      }
    }
  }

  if (node.kind === 'text' && node.textLines.length > 0) {
    // Glyphs may spill past the box (nowrap text, overhanging glyphs): widen the bounds generously.
    const fs = s.fontSize ?? DEFAULT_FONT_SIZE;
    let widest = 0;
    for (const line of node.textLines) widest = Math.max(widest, line.width);
    const spill = Math.max(0, widest - w) + fs;
    inkL = Math.min(inkL, -spill); inkR = Math.max(inkR, w + spill);
    inkT = Math.min(inkT, -fs); inkB = Math.max(inkB, h + node.textLines.length * lineHeightOf(s) + fs);
  }

  if (node.painted) {
    const bg = parseColor(s.backgroundColor);
    const bc = bw > 0 ? parseColor(s.borderColor) : NO_COLOR;
    if (bg[3] > 0 || (bw > 0 && bc[3] > 0)) {
      list.push(x, y, w, h, premul(bg, opacity), premul(bc, opacity), r, bw, 0, MODE_SOLID, ZERO4, clip, null);
    }
    if (node.kind === 'text') emitText(node, s, x, y, w, opacity, clip, list, o);
    else if (node.kind === 'image' && node.image) {
      const [pt, pr, pb, pl] = edges(s.padding);
      list.push(
        x + pl + bw, y + pt + bw, w - pl - pr - 2 * bw, h - pt - pb - 2 * bw,
        [opacity, opacity, opacity, opacity], NO_COLOR, r, 0, 0, MODE_IMAGE, [0, 0, 1, 1], clip, node.image,
      );
    }
  }
  let anyPainted = node.painted;

  if (node.children.length > 0) {
    const clips = s.overflow === 'hidden' || s.overflow === 'scroll';
    let childClip = clip;
    let ox = x, oy = y;
    let skipChildren = false;
    if (clips) {
      childClip = intersect(clip, [x + bw, y + bw, x + w - bw, y + h - bw]);
      ox -= node.scrollX;
      oy -= node.scrollY;
      // Fully clipped away: nothing inside can show.
      if (childClip[2] <= childClip[0] || childClip[3] <= childClip[1]) {
        for (const c of node.children) markHidden(c);
        skipChildren = true;
      }
    }
    if (!skipChildren) {
      for (const c of node.children) {
        walk(c, ox, oy, opacity, childClip, list, o);
        if (c._subtreePainted) anyPainted = true;
        // A clipping node's ink is its own box: its children cannot draw outside it.
        if (!clips) {
          const cx = c.abs.x - x, cy = c.abs.y - y;
          if (c._inkR > c._inkL) {
            inkL = Math.min(inkL, cx + c._inkL); inkT = Math.min(inkT, cy + c._inkT);
            inkR = Math.max(inkR, cx + c._inkR); inkB = Math.max(inkB, cy + c._inkB);
          }
        }
      }
    }
    // Thumbs sit inside the box: nothing to draw when the box itself is culled.
    if (s.overflow === 'scroll' && node.painted) emitScrollbars(node, s, x, y, w, h, bw, opacity, clip, list);
  }

  node._subtreePainted = anyPainted;
  node._inkL = inkL; node._inkT = inkT; node._inkR = inkR; node._inkB = inkB;
  node._inkEpoch = paintCache.inkEpoch;
  node._inkDirty = false;
}

const DEFAULT_THUMB = 'rgba(140,146,166,0.45)';
export const SCROLLBAR_INSET = 3;

/** Overlay scrollbar thumbs, drawn above the content. Geometry matches InputManager's drag maths. */
function emitScrollbars(node: UINode, s: Style, x: number, y: number, w: number, h: number, bw: number, opacity: number, clip: ClipRect, list: DrawList): void {
  const size = s.scrollbarWidth ?? 6;
  if (size <= 0) return;
  const max = node.maxScroll();
  if (max.x <= 0 && max.y <= 0) return;
  const base = parseColor(s.scrollbarColor ?? DEFAULT_THUMB);
  const color = premul(node.hovered ? [base[0], base[1], base[2], Math.min(1, base[3] * 1.6)] : base, opacity);
  const r = size / 2;
  const rr = [r, r, r, r];
  if (max.y > 0) {
    const track = h - 2 * bw;
    const thumb = Math.max(24, (track * node.layout.height) / node.contentHeight);
    const top = y + bw + ((track - thumb) * node.scrollY) / max.y;
    const tx = x + w - bw - SCROLLBAR_INSET - size;
    list.push(tx, top + SCROLLBAR_INSET, size, Math.max(0, thumb - 2 * SCROLLBAR_INSET), color, NO_COLOR, rr, 0, 0, MODE_SOLID, ZERO4, clip, null);
  }
  if (max.x > 0) {
    const track = w - 2 * bw;
    const thumb = Math.max(24, (track * node.layout.width) / node.contentWidth);
    const left = x + bw + ((track - thumb) * node.scrollX) / max.x;
    const ty = y + h - bw - SCROLLBAR_INSET - size;
    list.push(left + SCROLLBAR_INSET, ty, Math.max(0, thumb - 2 * SCROLLBAR_INSET), size, color, NO_COLOR, rr, 0, 0, MODE_SOLID, ZERO4, clip, null);
  }
}

/** Clear `painted` in a subtree, visiting only the parts that were painted last time. */
function markHidden(n: UINode): void {
  n.painted = false;
  if (!n._subtreePainted) return;
  n._subtreePainted = false;
  for (const c of n.children) markHidden(c);
}

function emitText(node: UINode, s: Style, x: number, y: number, w: number, opacity: number, clip: ClipRect, list: DrawList, o: BuildOptions): void {
  const color = premul(parseColor(s.color ?? '#000'), opacity);
  if (color[3] <= 0) return;
  const [pt, pr, , pl] = edges(s.padding);
  const bw = s.borderWidth ?? 0;
  const font = fontOf(s);
  const lh = lineHeightOf(s);
  const m = o.glyphs.metrics(font, s.fontSize ?? DEFAULT_FONT_SIZE);
  const baselineOffset = (lh - (m.ascent + m.descent)) / 2 + m.ascent;
  const contentX = x + pl + bw;
  const contentY = y + pt + bw;
  const contentW = w - pl - pr - 2 * bw;
  const dpr = o.dpr;
  const snap = (v: number) => Math.round(v * dpr) / dpr;

  for (let i = 0; i < node.textLines.length; i++) {
    const lineTop = contentY + i * lh;
    if (lineTop > clip[3] || lineTop + lh < clip[1]) continue;
    const line = node.textLines[i];
    let pen = contentX;
    if (s.textAlign === 'center') pen += (contentW - line.width) / 2;
    else if (s.textAlign === 'right') pen += contentW - line.width;
    const baseline = snap(lineTop + baselineOffset);
    for (const ch of chars(line.text)) {
      const g = o.glyphs.glyph(ch, font);
      if (!g.empty) {
        const gx = snap(pen) + g.x0;
        const gy = baseline + g.y0;
        const gw = g.x1 - g.x0, gh = g.y1 - g.y0;
        if (overlaps(gx, gy, gw, gh, clip)) {
          list.push(gx, gy, gw, gh, color, NO_COLOR, ZERO4, 0, 0, MODE_TEXT, [g.u0, g.v0, g.u1, g.v1], clip, null);
        }
      }
      pen += g.advance;
    }
  }
}
