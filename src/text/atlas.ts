import type { FontMetrics, Glyph, GlyphProvider } from './text.js';
import { fontSizeOf } from './text.js';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface DirtyRegion { x: number; y: number; width: number; height: number }

/**
 * Rasterizes glyphs on demand with Canvas2D into a single-channel atlas the GPU samples.
 * Glyphs are drawn at device-pixel resolution; positions come back in CSS pixels.
 * Packing is shelf-based; when the atlas fills up it is cleared and `generation` bumps
 * so the renderer knows to rebuild the frame.
 */
export class GlyphAtlas implements GlyphProvider {
  /** Edge length in texels. Grows (and the GPU texture with it) if one frame needs more glyphs than fit. */
  size: number;
  /** Alpha coverage, one byte per texel, mirrored to the GPU. */
  pixels: Uint8Array;
  readonly maxSize: number;
  private clearedThisFrame = false;
  generation = 0;
  private dirty: DirtyRegion | null = null;

  private canvas: OffscreenCanvas | HTMLCanvasElement;
  private ctx: Ctx2D;
  private scratch: OffscreenCanvas | HTMLCanvasElement;
  private scratchCtx: Ctx2D;
  private glyphs = new Map<string, Map<string, Glyph>>();
  private advances = new Map<string, Map<string, number>>();
  private ctxFont = '';
  private fontMetricsCache = new Map<string, FontMetrics>();
  private shelfX = 1;
  private shelfY = 1;
  private shelfH = 0;
  private _dpr: number;

  constructor(dpr = 1, size = 2048, maxSize = 8192) {
    this.size = size;
    this.maxSize = Math.max(size, maxSize);
    this._dpr = dpr;
    this.pixels = new Uint8Array(size * size);
    this.canvas = makeCanvas(64, 64);
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true }) as Ctx2D;
    this.scratch = makeCanvas(256, 256);
    this.scratchCtx = this.scratch.getContext('2d', { willReadFrequently: true }) as Ctx2D;
  }

  get dpr(): number { return this._dpr; }
  set dpr(v: number) {
    if (v === this._dpr) return;
    this._dpr = v;
    this.clear();
  }

  /** Drop every glyph (e.g. after a web font finishes loading or the DPR changes). */
  clear(): void {
    this.glyphs.clear();
    this.advances.clear();
    this.fontMetricsCache.clear();
    this.pixels.fill(0);
    this.shelfX = this.shelfY = 1;
    this.shelfH = 0;
    this.dirty = { x: 0, y: 0, width: this.size, height: this.size };
    this.generation++;
  }

  /** Call at the start of each frame's draw-list build. */
  beginFrame(): void {
    this.clearedThisFrame = false;
  }

  /** Region changed since the last call, for partial GPU uploads. */
  takeDirty(): DirtyRegion | null {
    const d = this.dirty;
    this.dirty = null;
    return d;
  }

  advance(ch: string, font: string): number {
    // Two-level map: no string building per character on the hot path.
    let perFont = this.advances.get(font);
    if (!perFont) {
      // Animating fontSize makes a new font string per frame: keep the per-font tables bounded.
      if (this.advances.size >= 256) this.advances.clear();
      this.advances.set(font, (perFont = new Map()));
    }
    let a = perFont.get(ch);
    if (a === undefined) {
      if (this.ctxFont !== font) { this.ctx.font = font; this.ctxFont = font; }
      a = this.ctx.measureText(ch).width;
      perFont.set(ch, a);
    }
    return a;
  }

  metrics(font: string, fontSize: number): FontMetrics {
    let m = this.fontMetricsCache.get(font);
    if (!m) {
      this.ctx.font = font;
      this.ctxFont = font;
      const t = this.ctx.measureText('Hg');
      m = {
        ascent: t.fontBoundingBoxAscent ?? fontSize * 0.8,
        descent: t.fontBoundingBoxDescent ?? fontSize * 0.2,
      };
      if (this.fontMetricsCache.size >= 256) this.fontMetricsCache.clear();
      this.fontMetricsCache.set(font, m);
    }
    return m;
  }

  glyph(ch: string, font: string): Glyph {
    let perFont = this.glyphs.get(font);
    if (!perFont) this.glyphs.set(font, (perFont = new Map()));
    const cached = perFont.get(ch);
    if (cached) return cached;
    const g = this.rasterize(ch, font);
    // rasterize() may have cleared the atlas (full); re-fetch the map it now lives in.
    let after = this.glyphs.get(font);
    if (!after) this.glyphs.set(font, (after = new Map()));
    after.set(ch, g);
    return g;
  }

  private rasterize(ch: string, font: string): Glyph {
    const dpr = this._dpr;
    const advance = this.advance(ch, font);
    const empty: Glyph = { advance, empty: true, x0: 0, y0: 0, x1: 0, y1: 0, u0: 0, v0: 0, u1: 0, v1: 0 };
    if (ch.trim() === '') return empty;

    const deviceFont = scaleFont(font, dpr);
    const ctx = this.scratchCtx;
    ctx.font = deviceFont;
    const m = ctx.measureText(ch);
    const left = Math.floor(-m.actualBoundingBoxLeft) - 1;
    const right = Math.ceil(m.actualBoundingBoxRight) + 1;
    const top = Math.ceil(m.actualBoundingBoxAscent) + 1;
    const bottom = Math.ceil(m.actualBoundingBoxDescent) + 1;
    const w = right - left;
    const h = top + bottom;
    if (w <= 2 || h <= 2) return empty;

    if (w > this.scratch.width || h > this.scratch.height) {
      this.scratch.width = Math.max(this.scratch.width, w);
      this.scratch.height = Math.max(this.scratch.height, h);
    }
    const slot = this.allocate(w, h);
    if (!slot) {
      // Atlas full. First time this frame: evict everything (glyphs from old frames are probably
      // unused). Already evicted this frame: this frame alone needs more room, so grow.
      // Either way the bumped generation tells the App to rebuild the frame's quads.
      if (this.clearedThisFrame && this.size < this.maxSize) {
        this.size *= 2;
        this.pixels = new Uint8Array(this.size * this.size);
      } else if (this.clearedThisFrame) {
        console.warn('vellum: glyph atlas is at its maximum size; some text may render incorrectly');
      }
      this.clearedThisFrame = true;
      this.clear();
      return this.rasterize(ch, font);
    }

    ctx.font = deviceFont; // resizing the canvas resets its state
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(ch, -left, top);
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y++) {
      const row = (slot.y + y) * this.size + slot.x;
      for (let x = 0; x < w; x++) this.pixels[row + x] = data[(y * w + x) * 4 + 3];
    }
    this.markDirty(slot.x, slot.y, w, h);

    const s = this.size;
    return {
      advance,
      empty: false,
      x0: left / dpr, y0: -top / dpr, x1: right / dpr, y1: bottom / dpr,
      u0: slot.x / s, v0: slot.y / s, u1: (slot.x + w) / s, v1: (slot.y + h) / s,
    };
  }

  private allocate(w: number, h: number): { x: number; y: number } | null {
    if (this.shelfX + w + 1 > this.size) {
      this.shelfX = 1;
      this.shelfY += this.shelfH + 1;
      this.shelfH = 0;
    }
    if (this.shelfY + h + 1 > this.size) return null;
    const slot = { x: this.shelfX, y: this.shelfY };
    this.shelfX += w + 1;
    this.shelfH = Math.max(this.shelfH, h);
    return slot;
  }

  private markDirty(x: number, y: number, w: number, h: number): void {
    const d = this.dirty;
    if (!d) { this.dirty = { x, y, width: w, height: h }; return; }
    const x0 = Math.min(d.x, x), y0 = Math.min(d.y, y);
    const x1 = Math.max(d.x + d.width, x + w), y1 = Math.max(d.y + d.height, y + h);
    this.dirty = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
}

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function scaleFont(font: string, dpr: number): string {
  const size = fontSizeOf(font);
  return font.replace(/(\d+(?:\.\d+)?)px/, `${size * dpr}px`);
}
