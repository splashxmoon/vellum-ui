import type { TextLine } from '../core/node.js';

export interface FontMetrics {
  ascent: number;
  descent: number;
}

/** A glyph placed relative to the pen on the baseline, in CSS pixels, with its atlas UVs. */
export interface Glyph {
  advance: number;
  empty: boolean;
  x0: number; y0: number; x1: number; y1: number;
  u0: number; v0: number; u1: number; v1: number;
}

/** What layout needs to know about text. */
export interface TextMeasurer {
  advance(ch: string, font: string): number;
  metrics(font: string, fontSize: number): FontMetrics;
}

/** What painting needs: measuring plus rasterized glyphs. */
export interface GlyphProvider extends TextMeasurer {
  glyph(ch: string, font: string): Glyph;
}

/** Split into code points so emoji and astral characters stay whole. */
export function chars(s: string): string[] {
  return Array.from(s);
}

export function measureRun(s: string, font: string, m: TextMeasurer): number {
  let w = 0;
  for (const ch of chars(s)) w += m.advance(ch, font);
  return w;
}

/**
 * Break text into lines no wider than maxWidth (when wrapping), honouring '\n'.
 * Breaks at spaces; a single word wider than the line is split by character.
 * Widths are sums of glyph advances, so they match exactly what gets drawn.
 */
export function breakLines(content: string, font: string, maxWidth: number, wrap: boolean, m: TextMeasurer): TextLine[] {
  const out: TextLine[] = [];
  const spaceW = m.advance(' ', font);
  for (const paragraph of content.split('\n')) {
    if (!wrap || !Number.isFinite(maxWidth)) {
      out.push({ text: paragraph, width: measureRun(paragraph, font, m) });
      continue;
    }
    const words = paragraph.split(' ');
    let line = '';
    let lineW = 0;
    // `started` (not line === '') tracks whether a word was placed: empty words are runs of
    // spaces, which must survive so the lines map back onto the source text exactly.
    let started = false;
    const flush = () => { out.push({ text: line, width: lineW }); line = ''; lineW = 0; started = false; };
    for (const word of words) {
      const wordW = measureRun(word, font, m);
      if (!started) {
        if (wordW <= maxWidth) { line = word; lineW = wordW; started = true; continue; }
      } else if (lineW + spaceW + wordW <= maxWidth) {
        line += ' ' + word; lineW += spaceW + wordW; continue;
      } else {
        flush(); // the space between the lines is dropped (it is the break)
        if (wordW <= maxWidth) { line = word; lineW = wordW; started = true; continue; }
      }
      started = true;
      // The word alone does not fit: split it by character.
      for (const ch of chars(word)) {
        const cw = m.advance(ch, font);
        if (lineW + cw > maxWidth && line !== '') flush();
        line += ch; lineW += cw;
      }
      started = true;
    }
    flush();
  }
  return out;
}

/**
 * Offset in `content` where each line from breakLines starts. A paragraph break consumes its '\n',
 * a wrap consumes the one space it broke at, and a word split mid-word consumes nothing.
 */
export function lineStartOffsets(content: string, lines: readonly TextLine[]): number[] {
  if (content === '' || lines.length === 0) return [0];
  const starts: number[] = [];
  let off = 0;
  for (let i = 0; i < lines.length; i++) {
    starts.push(off);
    off += lines[i].text.length;
    if (i + 1 < lines.length) {
      const c = content[off];
      if (c === '\n' || c === ' ') off += 1;
    }
  }
  return starts;
}

/** A measurer with fixed-width glyphs, for tests and headless layout. */
export class MonospaceMeasurer implements GlyphProvider {
  constructor(private ratio = 0.5) {}
  advance(_ch: string, font: string): number {
    return fontSizeOf(font) * this.ratio;
  }
  metrics(_font: string, fontSize: number): FontMetrics {
    return { ascent: fontSize * 0.8, descent: fontSize * 0.2 };
  }
  glyph(ch: string, font: string): Glyph {
    const size = fontSizeOf(font);
    const advance = size * this.ratio;
    return {
      advance, empty: ch.trim() === '',
      x0: 0, y0: -size * 0.8, x1: advance, y1: size * 0.2,
      u0: 0, v0: 0, u1: 0, v1: 0,
    };
  }
}

const fontSizes = new Map<string, number>();

export function fontSizeOf(font: string): number {
  let v = fontSizes.get(font);
  if (v === undefined) {
    const m = /(\d+(?:\.\d+)?)px/.exec(font);
    v = m ? parseFloat(m[1]) : 14;
    // Animated font sizes would otherwise grow this without bound.
    if (fontSizes.size >= 1024) fontSizes.clear();
    fontSizes.set(font, v);
  }
  return v;
}
