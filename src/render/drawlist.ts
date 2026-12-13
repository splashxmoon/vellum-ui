import { NO_RECT, paintCache, type ImageSource, type UINode } from '../core/node.js';
import { DEFAULT_FONT_SIZE, edges, parseColor, radii, type Gradient, type RGBA, type Style } from '../core/style.js';
import { boundsOf, localTransform, multiply, type Affine } from '../core/affine.js';
import { fontOf, lineHeightOf } from '../layout/flex.js';
import { chars, lineStartOffsets, type GlyphProvider } from '../text/text.js';

/**
 * One instance = one quad, 36 floats (144 bytes):
 *   0  rect        x, y, w, h            (CSS px, layout space: before any scale/rotate)
 *   4  fill        r, g, b, a            (premultiplied, opacity applied)
 *   8  border      r, g, b, a            (premultiplied)
 *  12  radii       tl, tr, br, bl
 *  16  params      borderWidth, softness (blur), mode, gradient kind (1 linear, 2 radial)
 *  20  uv          u0, v0, u1, v1        (gradient: dir/center x, y, stop0, stop1)
 *  24  clip        x0, y0, x1, y1        (CSS px, screen space)
 *  28  xf          a, b, c, d            (2x2 part of the layout-to-screen transform)
 *  32  xt          e, f, gx, gy          (translation; radial gradient 1/rx, 1/ry)
 */
export const FLOATS_PER_INSTANCE = 36;
export const BYTES_PER_INSTANCE = FLOATS_PER_INSTANCE * 4;

export const MODE_SOLID = 0;
export const MODE_TEXT = 1;
export const MODE_IMAGE = 2;
/** Box shadow: blurred rounded rect with the box itself cut out (uv = box rect, border = box radii). */
export const MODE_SHADOW = 3;
/** Gradient: fill = start colour, border = end colour, uv = geometry + stops. */
export const MODE_GRADIENT = 4;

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
  /** Transform applied to everything pushed from now on (null = identity). Set by the tree walk. */
  tf: Affine | null = null;

  reset(): void {
    this.count = 0;
    this.batches.length = 0;
    this.current = null;
    this.tf = null;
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
    const t = this.tf;
    if (t) {
      d[o + 28] = t[0]; d[o + 29] = t[1]; d[o + 30] = t[2]; d[o + 31] = t[3]; d[o + 32] = t[4]; d[o + 33] = t[5];
    } else {
      d[o + 28] = 1; d[o + 29] = 0; d[o + 30] = 0; d[o + 31] = 1; d[o + 32] = 0; d[o + 33] = 0;
    }
    d[o + 34] = 0; d[o + 35] = 0;
    this.batchFor(texture, mode === MODE_SOLID || mode === MODE_SHADOW || mode === MODE_GRADIENT);
  }

  /** A two-stop gradient filling the rounded rect (x, y, w, h). */
  pushGradient(x: number, y: number, w: number, h: number, g: Gradient, opacity: number, r: readonly number[], clip: ClipRect): void {
    const from = premul(parseColor(g.from), opacity), to = premul(parseColor(g.to), opacity);
    if (from[3] <= 0 && to[3] <= 0) return;
    const s0 = g.stops?.[0] ?? 0, s1 = g.stops?.[1] ?? 1;
    let gx = 0, gy = 0, ix = 0, iy = 0, kind = 1;
    if (g.type === 'radial') {
      kind = 2;
      const cx = (g.center?.[0] ?? 0.5) * w, cy = (g.center?.[1] ?? 0.5) * h;
      gx = cx - w / 2; gy = cy - h / 2;
      // CSS 'ellipse farthest-corner': the farthest-side ellipse's aspect ratio, grown to reach the farthest corner.
      const dx = Math.max(cx, w - cx), dy = Math.max(cy, h - cy);
      let rx: number, ry: number;
      if (dx > 0 && dy > 0) {
        const k = dx / dy;
        ry = Math.sqrt((dx / k) * (dx / k) + dy * dy);
        rx = k * ry;
      } else {
        rx = ry = Math.hypot(dx, dy);
      }
      ix = rx > 0 ? 1 / rx : 0; iy = ry > 0 ? 1 / ry : 0;
    } else {
      const a = ((g.angle ?? 180) * Math.PI) / 180;
      const dx = Math.sin(a), dy = -Math.cos(a);
      const len = Math.abs(w * dx) + Math.abs(h * dy);
      if (len > 0) { gx = dx / len; gy = dy / len; }
    }
    this.push(x, y, w, h, from, to, r, 0, 0, MODE_GRADIENT, [gx, gy, s0, s1], clip, null);
    const o = (this.count - 1) * FLOATS_PER_INSTANCE;
    this.data[o + 19] = kind;
    this.data[o + 34] = ix; this.data[o + 35] = iy;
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
      transform: [d[o + 28], d[o + 29], d[o + 30], d[o + 31], d[o + 32], d[o + 33]],
      extra: [d[o + 19], d[o + 34], d[o + 35]],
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

/** `overlaps` for a layout-space rect drawn through transform t (screen-space clip). */
function overlapsT(t: Affine | null, x: number, y: number, w: number, h: number, c: ClipRect): boolean {
  if (!t) return overlaps(x, y, w, h, c);
  const b = boundsOf(t, x, y, w, h);
  return overlaps(b[0], b[1], b[2] - b[0], b[3] - b[1], c);
}

export interface BuildOptions {
  width: number;
  height: number;
  dpr: number;
  glyphs: GlyphProvider;
  /** Selected text to highlight behind the glyphs (the App's TextSelection). */
  selection?: { rangeOf(node: UINode): [number, number] | null; color: RGBA };
}

/**
 * Walk a laid-out tree and emit quads in paint order (parents under children, siblings in order).
 * Also records each node's absolute rect and clip for hit-testing, and skips anything outside its clip.
 */
export function buildDrawList(root: UINode, list: DrawList, opts: BuildOptions): void {
  list.reset();
  walk(root, 0, 0, 1, [0, 0, opts.width, opts.height], null, list, opts);
}

/**
 * Coordinates: x/y/abs are layout space (scroll and translate applied, scale/rotate not). `tf` maps
 * this node's layout space to the screen (null = identity); `clip` is always in screen space.
 */
function walk(node: UINode, px: number, py: number, parentOpacity: number, clip: ClipRect, tf: Affine | null, list: DrawList, o: BuildOptions): void {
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
  const a = node.abs;
  if (a === NO_RECT) {
    // Fields start as doubles (-0) so later fractional values never migrate the shape.
    const r = { x: -0, y: -0, width: -0, height: -0 };
    r.x = x; r.y = y; r.width = w; r.height = h;
    node.abs = r;
  } else { a.x = x; a.y = y; a.width = w; a.height = h; }
  node.clip = clip;

  // Nothing in this subtree can reach the clip (bounds cached from an earlier build, still valid):
  // skip it without visiting its descendants. This is what keeps scrolling long content cheap.
  if (!node._inkDirty && node._inkEpoch === paintCache.inkEpoch
    && !overlapsT(tf, x + node._inkL, y + node._inkT, node._inkR - node._inkL, node._inkB - node._inkT, clip)) {
    markHidden(node);
    return;
  }

  // Scale/rotate apply to the node itself and everything below it.
  const lt = localTransform(s, x, y, w, h);
  const ntf = lt ? (tf ? multiply(tf, lt) : lt) : tf;
  node._tf = ntf;
  list.tf = ntf;
  node.painted = overlapsT(ntf, x, y, w, h, clip);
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
      if (overlapsT(ntf, sx - blur, sy - blur, sw + blur * 2, sh + blur * 2, clip)) {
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
    const grad = s.backgroundGradient;
    if (grad) {
      // CSS order: background colour, then the gradient, then the border over both.
      if (bg[3] > 0) list.push(x, y, w, h, premul(bg, opacity), NO_COLOR, r, 0, 0, MODE_SOLID, ZERO4, clip, null);
      list.pushGradient(x, y, w, h, grad, opacity, r, clip);
      if (bw > 0 && bc[3] > 0) list.push(x, y, w, h, NO_COLOR, premul(bc, opacity), r, bw, 0, MODE_SOLID, ZERO4, clip, null);
    } else if (bg[3] > 0 || (bw > 0 && bc[3] > 0)) {
      list.push(x, y, w, h, premul(bg, opacity), premul(bc, opacity), r, bw, 0, MODE_SOLID, ZERO4, clip, null);
    }
    if (node.kind === 'text') emitText(node, s, x, y, w, opacity, clip, ntf === null, list, o);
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
      // Under a rotation the clip is the inner box's screen bounds (an axis-aligned approximation).
      childClip = intersect(clip, ntf ? boundsOf(ntf, x + bw, y + bw, w - 2 * bw, h - 2 * bw) : [x + bw, y + bw, x + w - bw, y + h - bw]);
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
        walk(c, ox, oy, opacity, childClip, ntf, list, o);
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
    list.tf = ntf;
    if (s.overflow === 'scroll' && node.painted) emitScrollbars(node, s, x, y, w, h, bw, opacity, clip, list);
  }

  // Store the ink in the parent's layout space: through this node's own scale/rotate.
  if (lt) {
    const b = boundsOf(lt, x + inkL, y + inkT, inkR - inkL, inkB - inkT);
    inkL = b[0] - x; inkT = b[1] - y; inkR = b[2] - x; inkB = b[3] - y;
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

function emitText(node: UINode, s: Style, x: number, y: number, w: number, opacity: number, clip: ClipRect, cull: boolean, list: DrawList, o: BuildOptions): void {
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
  const sel = o.selection?.rangeOf(node) ?? null;
  const starts = sel ? lineStartOffsets(node.text, node.textLines) : null;
  const selColor = sel ? premul(o.selection!.color, opacity) : NO_COLOR;

  for (let i = 0; i < node.textLines.length; i++) {
    const lineTop = contentY + i * lh;
    if (cull && (lineTop > clip[3] || lineTop + lh < clip[1])) continue;
    const line = node.textLines[i];
    let pen = contentX;
    if (s.textAlign === 'center') pen += (contentW - line.width) / 2;
    else if (s.textAlign === 'right') pen += contentW - line.width;
    const baseline = snap(lineTop + baselineOffset);
    if (sel && starts) {
      // Highlight behind the glyphs; a selection running on past the line end shows a space's width.
      const ls = starts[i], le = ls + line.text.length;
      const a = Math.max(sel[0], ls), b = Math.min(sel[1], le);
      const past = sel[1] > le && sel[0] <= le && i + 1 < node.textLines.length;
      if (b > a || past) {
        let x0 = pen, x1 = pen, at = ls;
        for (const ch of chars(line.text)) {
          if (at >= b) break;
          const adv = o.glyphs.advance(ch, font);
          if (at < a) x0 += adv;
          x1 += adv;
          at += ch.length;
        }
        if (past) x1 += o.glyphs.advance(' ', font);
        if (x1 > x0) list.push(x0, lineTop, x1 - x0, lh, selColor, NO_COLOR, ZERO4, 0, 0, MODE_SOLID, ZERO4, clip, null);
      }
    }
    for (const ch of chars(line.text)) {
      const g = o.glyphs.glyph(ch, font);
      if (!g.empty) {
        const gx = snap(pen) + g.x0;
        const gy = baseline + g.y0;
        const gw = g.x1 - g.x0, gh = g.y1 - g.y0;
        if (!cull || overlaps(gx, gy, gw, gh, clip)) {
          list.push(gx, gy, gw, gh, color, NO_COLOR, ZERO4, 0, 0, MODE_TEXT, [g.u0, g.v0, g.u1, g.v1], clip, null);
        }
      }
      pen += g.advance;
    }
  }
}
