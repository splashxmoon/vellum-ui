import { describe, expect, it } from 'vitest';
import { computeLayout, dispatch, hitTest, resolveStyles, text, UIEvent, view, virtualGrid, type VirtualGridOptions } from '../src/index.js';
import { measurer, paint } from './helpers.js';

function setup(options: Partial<VirtualGridOptions> = {}) {
  let bindings = 0;
  const grid = virtualGrid({
    rows: 1_000_000, columns: 1000, rowHeight: 20, columnWidth: 50,
    createCell: () => view({}, [text('x')]),
    bindCell(cell, r, c) { bindings++; cell.name = r + ':' + c; },
    ...options,
  });
  const root = view({}, [grid.node]);
  const frame = (width = 200, height = 100) => {
    for (let pass = 0; pass < 4; pass++) {
      resolveStyles(root);
      const events = computeLayout(root, width, height, measurer);
      for (const n of events.laidOut) dispatch(new UIEvent('layout', n), false);
      if (!root._layoutDirty) break;
    }
    expect(root._layoutDirty).toBe(false);
    paint(root, width, height);
  };
  const at = (x: number, y: number) => grid.positionOf(hitTest(root, x, y)!);
  return { grid, frame, at, bindings: () => bindings };
}

describe('virtualGrid', () => {
  it('jumps to the billionth cell before mount and respects borders', () => {
    const { grid, frame, at } = setup({ style: { borderWidth: 2 } });
    grid.scrollToCell(999999, 999, 'end');
    frame(204, 104);
    expect(grid.node.children.length).toBe(1 + 8 * 7);
    expect(at(191, 94)).toEqual({ row: 999999, column: 999 });
    expect(at(3, 3)).toEqual({ row: 999995, column: 996 });
    expect(grid.node.scrollX).toBe(49800);
    expect(grid.node.scrollY).toBe(19999900);
  });

  it('keeps overlapping cells, rebinds entering strips, and skips subcell moves', () => {
    const { grid, frame, bindings } = setup();
    frame();
    const before = new Set(grid.node.children);
    expect(bindings()).toBe(56);
    grid.node.scrollTo(51, 21);
    expect(bindings()).toBe(56);
    grid.node.scrollTo(101, 41);
    expect(bindings()).toBe(56 + 7 + 8 - 1);
    expect(new Set(grid.node.children)).toEqual(before);
    expect(grid.node._layoutDirty).toBe(false);
    expect(grid.refreshCell(0, 0)).toBe(false);
    expect(grid.refreshCell(1, 1)).toBe(true);
    expect(bindings()).toBe(71);
    grid.refresh();
    expect(bindings()).toBe(127);
  });

  it('supports growing, shrinking, clearing and deferred center alignment', () => {
    const { grid, frame, at } = setup({ rows: 2, columns: 2 });
    frame();
    grid.setSize(1000, 1000);
    grid.scrollToCell(500, 700, 'center');
    frame();
    expect(at(100, 50)).toEqual({ row: 500, column: 700 });
    const cell = grid.node.children[4];
    grid.setSize(0, 1000);
    frame();
    expect(grid.node.children.length).toBe(1);
    expect(grid.positionOf(cell)).toBeNull();
    expect(grid.node.maxScroll()).toEqual({ x: 0, y: 0 });
    grid.setSize(3, 3);
    frame();
    expect(at(101, 41)).toEqual({ row: 2, column: 2 });
  });

  it('aligns against a pending resize and keeps a fully visible cell stationary', () => {
    const { grid, frame } = setup();
    frame();
    grid.node.setStyle({ width: 150, height: 60 });
    grid.scrollToCell(20, 10, 'end');
    frame();
    expect([grid.node.scrollX, grid.node.scrollY]).toEqual([400, 360]);
    grid.scrollToCell(19, 9);
    expect([grid.node.scrollX, grid.node.scrollY]).toEqual([400, 360]);
    grid.scrollToCell(0, 0);
    expect([grid.node.scrollX, grid.node.scrollY]).toEqual([0, 0]);
  });

  it('tracks descendants after repeated resizes and fractional scrolls', () => {
    const { grid, frame, at } = setup({ overscan: 0 });
    frame();
    for (let i = 1; i <= 60; i++) {
      const w = 100 + (37 * i % 199), h = 40 + (31 * i % 81);
      grid.node.scrollTo(i * 191.5, i * 23141.25);
      frame(w, h);
      for (const [x, y] of [[1, 1], [w - 1, h - 1], [w / 2, h / 2]]) {
        expect(at(x, y)).toEqual({ row: Math.floor((grid.node.scrollY + y) / 20), column: Math.floor((grid.node.scrollX + x) / 50) });
      }
    }
  });

  it('rejects invalid geometry before allocating cells', () => {
    expect(() => setup({ rows: -1 })).toThrow(RangeError);
    expect(() => setup({ columnWidth: 0 })).toThrow(RangeError);
    expect(() => setup({ overscan: Infinity })).toThrow(RangeError);
  });
});
