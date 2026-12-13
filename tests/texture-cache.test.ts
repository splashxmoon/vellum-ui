import { describe, expect, it } from 'vitest';
import { TextureCache } from '../src/render/renderer.js';

describe('TextureCache', () => {
  it('frees textures not drawn for a while, keeps ones in use, and frees all on clear', () => {
    const freed: string[] = [];
    const cache = new TextureCache<object, string>((t) => freed.push(t), 600);
    const a = {}, b = {};
    cache.get(a, () => 'A');
    cache.get(b, () => 'B');
    for (let f = 0; f < 1000; f++) {
      expect(cache.get(a, () => 'A2')).toBe('A'); // still drawn every frame: never re-created
      cache.endFrame();
    }
    expect(freed).toEqual(['B']);
    expect(cache.size).toBe(1);
    cache.clear();
    expect(freed).toEqual(['B', 'A']);
    expect(cache.size).toBe(0);
  });
});
