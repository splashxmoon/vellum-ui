/** A size: pixels, a percentage of the parent's content box, or 'auto' (fit content). */
export type Length = number | `${number}%` | 'auto';
export type Edges = number | [top: number, right: number, bottom: number, left: number];
/** Any CSS-like colour string ('#rgb', '#rrggbb', '#rrggbbaa', 'rgb()', 'rgba()', 'transparent') or an RGBA tuple in 0..1. */
export type ColorInput = string | RGBA;
export type RGBA = [r: number, g: number, b: number, a: number];

/**
 * Two-stop gradients. `linear`: `angle` in degrees like CSS (0 = bottom to top, 90 = left to right,
 * default 180 = top to bottom). `radial`: an ellipse from `center` (fractions of the box, default
 * [0.5, 0.5]) out to the farthest corner. Optional `stops` move where the two colours sit (0..1).
 */
export type Gradient =
  | { type: 'linear'; from: ColorInput; to: ColorInput; angle?: number; stops?: [number, number] }
  | { type: 'radial'; from: ColorInput; to: ColorInput; center?: [number, number]; stops?: [number, number] };

export interface Style {
  // ---- layout ----
  display?: 'flex' | 'none';
  position?: 'relative' | 'absolute';
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  width?: Length;
  height?: Length;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  flexDirection?: 'row' | 'column';
  justifyContent?: 'start' | 'center' | 'end' | 'space-between' | 'space-around' | 'space-evenly';
  alignItems?: 'start' | 'center' | 'end' | 'stretch';
  alignSelf?: 'auto' | 'start' | 'center' | 'end' | 'stretch';
  flexGrow?: number;
  flexShrink?: number;
  /** Starting main size before growing/shrinking. 0 with flexGrow: 1 splits space evenly, like CSS `flex: 1`. */
  flexBasis?: Length;
  /** Space between items and, when wrapping, between lines. `rowGap`/`columnGap` override it per axis. */
  gap?: number;
  /** Vertical space: between items of a column, or between the lines of a wrapping row. Defaults to `gap`. */
  rowGap?: number;
  /** Horizontal space: between items of a row, or between the lines of a wrapping column. Defaults to `gap`. */
  columnGap?: number;
  /** 'wrap' breaks items onto new lines when they overflow the main axis; 'wrap-reverse' stacks lines the other way. Default 'nowrap'. */
  flexWrap?: 'nowrap' | 'wrap' | 'wrap-reverse';
  /** How the lines of a wrapping container share its cross size. Default 'stretch'. No effect on 'nowrap'. */
  alignContent?: 'start' | 'center' | 'end' | 'stretch' | 'space-between' | 'space-around' | 'space-evenly';
  /** Width / height. Derives the auto dimension from the definite one (then clamps it by its min/max). */
  aspectRatio?: number;
  padding?: Edges;
  margin?: Edges;
  overflow?: 'visible' | 'hidden' | 'scroll';

  // ---- paint ----
  backgroundColor?: ColorInput;
  borderColor?: ColorInput;
  borderWidth?: number;
  /** One radius, or [topLeft, topRight, bottomRight, bottomLeft]. */
  borderRadius?: number | [number, number, number, number];
  opacity?: number;
  shadowColor?: ColorInput;
  shadowBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  shadowSpread?: number;
  /** Visual-only transforms: they move what is drawn and hit-tested, not the layout. */
  translateX?: number;
  translateY?: number;
  /** Uniform scale (multiplies scaleX/scaleY). Visual-only like translate: drawn and hit-tested, layout unchanged. */
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  /** Rotation in degrees, clockwise. */
  rotate?: number;
  /** Pivot for scale/rotate: px from the box's top-left, or percentages of its size. Default ['50%', '50%']. */
  transformOrigin?: [x: number | `${number}%`, y: number | `${number}%`];
  /** A gradient painted as the background (over backgroundColor). Colours interpolate in premultiplied space, like CSS. */
  backgroundGradient?: Gradient;

  // ---- text ----
  color?: ColorInput;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number | 'normal' | 'bold';
  lineHeight?: number;
  textAlign?: 'left' | 'center' | 'right';
  /** 'wrap' (default) breaks on spaces to fit the width; 'nowrap' keeps one line per paragraph. */
  whiteSpace?: 'wrap' | 'nowrap';

  // ---- scrolling ----
  /** Thumb colour for overflow: 'scroll' containers. */
  scrollbarColor?: ColorInput;
  /** Thumb thickness in px; 0 hides the scrollbar. Default 6. */
  scrollbarWidth?: number;

  // ---- interaction ----
  cursor?: string;
  /** 'text' lets people select (drag, double/triple-click) and copy text inside. Inherited. Default 'none'. */
  userSelect?: 'none' | 'text';
  pointerEvents?: 'auto' | 'none';
}

/** Keys that change geometry. Changing anything else only needs a repaint. */
export const LAYOUT_KEYS: ReadonlySet<keyof Style> = new Set<keyof Style>([
  'display', 'position', 'left', 'top', 'right', 'bottom', 'width', 'height',
  'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'flexDirection', 'justifyContent',
  'alignItems', 'alignSelf', 'flexGrow', 'flexShrink', 'flexBasis', 'gap', 'padding', 'margin', 'overflow',
  'rowGap', 'columnGap', 'flexWrap', 'alignContent', 'aspectRatio',
  'borderWidth', 'fontSize', 'fontFamily', 'fontWeight', 'lineHeight', 'whiteSpace',
]);

/** Text properties a child inherits from its parent when it does not set them. */
export const INHERITED_KEYS = ['color', 'fontSize', 'fontFamily', 'fontWeight', 'lineHeight', 'textAlign', 'whiteSpace', 'userSelect'] as const;

export function touchesLayout(partial: Partial<Style>): boolean {
  for (const k in partial) if (LAYOUT_KEYS.has(k as keyof Style)) return true;
  return false;
}

/** Shared zero edges/radii (callers only read them): avoids an allocation per node per frame. */
const ZERO_EDGES = Object.freeze([0, 0, 0, 0]) as unknown as [number, number, number, number];

export function edges(e: Edges | undefined): [number, number, number, number] {
  if (e === undefined || e === 0) return ZERO_EDGES;
  if (typeof e === 'number') return [e, e, e, e];
  return e;
}

export function radii(r: Style['borderRadius']): [number, number, number, number] {
  if (r === undefined || r === 0) return ZERO_EDGES;
  if (typeof r === 'number') return [r, r, r, r];
  return r;
}

const colorCache = new Map<string, RGBA>();
const TRANSPARENT: RGBA = [0, 0, 0, 0];

/** Parse a colour into straight (not premultiplied) RGBA in 0..1. Unknown strings become transparent. */
export function parseColor(input: ColorInput | undefined): RGBA {
  if (input === undefined) return TRANSPARENT;
  if (typeof input !== 'string') return input;
  const cached = colorCache.get(input);
  if (cached) return cached;
  const c = parseColorString(input.trim().toLowerCase());
  // Animated string colours would otherwise grow the cache without bound.
  if (colorCache.size >= 2048) colorCache.clear();
  colorCache.set(input, c);
  return c;
}

function parseColorString(s: string): RGBA {
  if (s === 'transparent') return TRANSPARENT;
  if (s === 'white') return [1, 1, 1, 1];
  if (s === 'black') return [0, 0, 0, 1];
  if (s.startsWith('#')) {
    const h = s.slice(1);
    const n = (i: number, len: number) => parseInt(len === 1 ? h[i] + h[i] : h.slice(i, i + 2), 16) / 255;
    if (h.length === 3 || h.length === 4) {
      return [n(0, 1), n(1, 1), n(2, 1), h.length === 4 ? n(3, 1) : 1];
    }
    if (h.length === 6 || h.length === 8) {
      return [n(0, 2), n(2, 2), n(4, 2), h.length === 8 ? n(6, 2) : 1];
    }
    return TRANSPARENT;
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some(Number.isNaN)) return TRANSPARENT;
    return [parts[0] / 255, parts[1] / 255, parts[2] / 255, parts[3] ?? 1];
  }
  return TRANSPARENT;
}

export function fontString(fontWeight: Style['fontWeight'], fontSize: number, fontFamily: string): string {
  return `${fontWeight ?? 'normal'} ${fontSize}px ${fontFamily}`;
}

export const DEFAULT_FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const DEFAULT_FONT_SIZE = 14;
