import { describe, expect, it } from 'vitest';
import { parseColor, touchesLayout } from '../src/core/style.js';
import { breakLines, MonospaceMeasurer } from '../src/text/text.js';

describe('parseColor', () => {
  it('parses hex forms', () => {
    expect(parseColor('#fff')).toEqual([1, 1, 1, 1]);
    expect(parseColor('#ff000080')[3]).toBeCloseTo(128 / 255);
    expect(parseColor('#00ff00')).toEqual([0, 1, 0, 1]);
  });
  it('parses rgb() and rgba()', () => {
    expect(parseColor('rgb(255, 0, 0)')).toEqual([1, 0, 0, 1]);
    expect(parseColor('rgba(0,0,255,0.5)')).toEqual([0, 0, 1, 0.5]);
  });
  it('treats unknown input as transparent', () => {
    expect(parseColor('nonsense')).toEqual([0, 0, 0, 0]);
    expect(parseColor(undefined)).toEqual([0, 0, 0, 0]);
  });
  it('passes tuples through', () => {
    expect(parseColor([0.1, 0.2, 0.3, 0.4])).toEqual([0.1, 0.2, 0.3, 0.4]);
  });
});

describe('touchesLayout', () => {
  it('separates paint-only keys from geometry keys', () => {
    expect(touchesLayout({ backgroundColor: 'red', opacity: 0.5, translateX: 4 })).toBe(false);
    expect(touchesLayout({ width: 10 })).toBe(true);
    expect(touchesLayout({ fontSize: 20 })).toBe(true);
  });
});

describe('breakLines', () => {
  const m = new MonospaceMeasurer(0.5); // 14px => 7px per char
  const font = 'normal 14px sans';
  it('wraps at spaces', () => {
    const lines = breakLines('hello world again', font, 7 * 11, true, m);
    expect(lines.map((l) => l.text)).toEqual(['hello world', 'again']);
    expect(lines[0].width).toBe(77);
  });
  it('splits a word longer than the line', () => {
    const lines = breakLines('abcdefghij', font, 7 * 4, true, m);
    expect(lines.map((l) => l.text)).toEqual(['abcd', 'efgh', 'ij']);
  });
  it('honours newlines and nowrap', () => {
    expect(breakLines('a b\nc', font, 7, false, m).map((l) => l.text)).toEqual(['a b', 'c']);
  });
  it('keeps emoji whole', () => {
    const lines = breakLines('😀😀😀', font, 14, true, m);
    expect(lines.map((l) => l.text)).toEqual(['😀😀', '😀']);
  });
});
