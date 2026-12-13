import { describe, expect, it, vi } from 'vitest';

describe('two copies of vellum-ui on one page', () => {
  it('share the frozen defaults and warn once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = await import('../src/core/node.js');
    vi.resetModules();
    const b = await import('../src/core/node.js');
    expect(b).not.toBe(a); // really a second module instance
    expect(b.NO_RECT).toBe(a.NO_RECT);
    // A node from one copy painted by the other's draw list must not hit a frozen object.
    const { buildDrawList, DrawList } = await import('../src/render/drawlist.js');
    const { resolveStyles } = b;
    const { computeLayout } = await import('../src/layout/flex.js');
    const { measurer } = await import('./helpers.js');
    const root = a.view({ width: 100, height: 100 }, [a.view({ width: 10, height: 10, backgroundColor: '#f00' })]);
    resolveStyles(root);
    computeLayout(root, 200, 200, measurer);
    expect(() => buildDrawList(root, new DrawList(), { width: 200, height: 200, dpr: 1, glyphs: measurer })).not.toThrow();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('two copies')).length).toBe(1);
    warn.mockRestore();
  });
});
