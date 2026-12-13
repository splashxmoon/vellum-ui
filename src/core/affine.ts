import type { Style } from './style.js';

/**
 * A 2D affine transform like CSS `matrix(a, b, c, d, e, f)`: x' = a·x + c·y + e, y' = b·x + d·y + f.
 * `null` stands for the identity everywhere, so untransformed trees pay nothing.
 */
export type Affine = [a: number, b: number, c: number, d: number, e: number, f: number];

/** p ∘ q: apply q first, then p. */
export function multiply(p: Affine, q: Affine): Affine {
  return [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4],
    p[1] * q[4] + p[3] * q[5] + p[5],
  ];
}

export function invert(m: Affine): Affine | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** Axis-aligned bounds [x0, y0, x1, y1] of a rect after the transform. */
export function boundsOf(m: Affine, x: number, y: number, w: number, h: number): [number, number, number, number] {
  const ax = m[0] * x, cx = m[2] * y, bx = m[1] * x, dy = m[3] * y;
  const aw = m[0] * w, ch = m[2] * h, bw = m[1] * w, dh = m[3] * h;
  const x0 = ax + cx + m[4], y0 = bx + dy + m[5];
  const xs0 = Math.min(0, aw) + Math.min(0, ch), xs1 = Math.max(0, aw) + Math.max(0, ch);
  const ys0 = Math.min(0, bw) + Math.min(0, dh), ys1 = Math.max(0, bw) + Math.max(0, dh);
  return [x0 + xs0, y0 + ys0, x0 + xs1, y0 + ys1];
}

function originIn(v: number | `${number}%` | undefined, size: number): number {
  if (v === undefined) return size / 2;
  if (typeof v === 'number') return v;
  return (parseFloat(v) / 100) * size;
}

/** A node's own scale/rotate about its transform origin, in layout coordinates; null when it has none. */
export function localTransform(s: Style, x: number, y: number, w: number, h: number): Affine | null {
  const k = s.scale ?? 1;
  const sx = k * (s.scaleX ?? 1), sy = k * (s.scaleY ?? 1);
  const deg = s.rotate ?? 0;
  if (sx === 1 && sy === 1 && deg === 0) return null;
  const o = s.transformOrigin;
  const ox = x + originIn(o?.[0], w), oy = y + originIn(o?.[1], h);
  const rad = (deg * Math.PI) / 180;
  const cos = deg === 0 ? 1 : Math.cos(rad), sin = deg === 0 ? 0 : Math.sin(rad);
  const a = cos * sx, b = sin * sx, c = -sin * sy, d = cos * sy;
  return [a, b, c, d, ox - (a * ox + c * oy), oy - (b * ox + d * oy)];
}
