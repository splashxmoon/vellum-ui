import { view, type NodeProps, type UINode } from '../core/node.js';
import type { Style } from '../core/style.js';
import type { ScrollAlign } from './virtualList.js';

export interface GridPosition {
  readonly row: number;
  readonly column: number;
}

export interface VirtualGridOptions {
  rows: number;
  columns: number;
  rowHeight: number;
  columnWidth: number;
  /** Extra cells on each side of the viewport. Defaults to one. */
  overscan?: number;
  /** Give the viewport a bounded width and height. Put padding on cells. */
  style?: Style;
  props?: NodeProps;
  /** Create a reusable cell. Keep keyboard focus on the grid, not recycled cells. */
  createCell(): UINode;
  /** Replace all data-dependent cell state. Indices are zero-based. */
  bindCell(cell: UINode, row: number, column: number): void;
}

export interface VirtualGrid {
  readonly node: UINode;
  readonly rows: number;
  readonly columns: number;
  /** Change dimensions and rebind the window. An empty axis clears the grid. */
  setSize(rows: number, columns: number): void;
  scrollToCell(row: number, column: number, align?: ScrollAlign): void;
  /** Resolve a cell or any descendant at event time. */
  positionOf(target: UINode): GridPosition | null;
  refresh(): void;
  /** Returns false for an offscreen cell outside the recycled window. */
  refreshCell(row: number, column: number): boolean;
}

function checkCount(n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Expected a nonnegative integer grid count');
}

function offset(index: number, step: number, size: number, current: number, align: ScrollAlign): number {
  const start = index * step;
  const end = start + step - size;
  if (align === 'start') return start;
  if (align === 'end') return end;
  if (align === 'center') return (start + end) / 2;
  // A cell larger than the viewport can already cover the whole viewport.
  return Math.max(Math.min(start, end), Math.min(current, Math.max(start, end)));
}

/** Fixed-size, two-axis virtualization. No arrays or loops scale with the data dimensions. */
export function virtualGrid(opts: VirtualGridOptions): VirtualGrid {
  const { rowHeight: rh, columnWidth: cw, overscan = 1 } = opts;
  checkCount(overscan);
  if (![rh, cw].every(n => Number.isFinite(n) && n >= 1)) throw new RangeError('Grid cells must be at least 1px');
  let rows = opts.rows, columns = opts.columns;
  checkCount(rows);
  checkCount(columns);
  const extent = () => ({ width: rows ? columns * cw : 0, height: columns ? rows * rh : 0 });
  const spacer = view({ ...extent(), flexShrink: 0, alignSelf: 'start', pointerEvents: 'none' });
  const node = view({ ...opts.style, overflow: 'scroll', padding: 0, flexDirection: 'column', justifyContent: 'start' },
    [spacer], opts.props);
  const pool: UINode[] = [];
  const positions = new Map<UINode, GridPosition>();
  let height = 0, width = 0;
  let firstRow = -1, firstColumn = -1;
  let pending: (GridPosition & { align: ScrollAlign }) | null = null;

  // A contiguous window of height × width maps bijectively onto these slots.
  // Moving by one row changes only the recycled strip, even on a diagonal scroll.
  const slot = (r: number, c: number) => pool[(r % height) * width + c % width];
  const update = () => {
    const border = node.computed.borderWidth ?? 0;
    const h = node.layout.height - border * 2, w = node.layout.width - border * 2;
    if (pending && !node._layoutDirty && h > 0 && w > 0 && rows && columns) {
      const { row, column, align } = pending;
      pending = null;
      node.scrollTo(offset(Math.min(column, columns - 1), cw, w, node.scrollX, align),
        offset(Math.min(row, rows - 1), rh, h, node.scrollY, align));
    }
    const active = h > 0 && w > 0 && rows > 0 && columns > 0;
    const nr = active ? Math.min(rows, Math.ceil(h / rh) + 1 + 2 * overscan) : 0;
    const nc = active ? Math.min(columns, Math.ceil(w / cw) + 1 + 2 * overscan) : 0;
    const r0 = Math.max(0, Math.min(rows - nr, Math.floor(node.scrollY / rh) - overscan));
    const c0 = Math.max(0, Math.min(columns - nc, Math.floor(node.scrollX / cw) - overscan));
    if (r0 === firstRow && c0 === firstColumn && nr === height && nc === width) return;
    firstRow = r0;
    firstColumn = c0;
    height = nr;
    width = nc;
    while (pool.length > nr * nc) {
      const cell = pool.pop()!;
      positions.delete(cell);
      cell.remove();
    }
    while (pool.length < nr * nc) {
      const cell = opts.createCell();
      cell.setStyle({ position: 'absolute', top: 0, left: 0, width: cw, height: rh });
      pool.push(cell);
      node.appendChild(cell);
    }
    for (let row = r0; row < r0 + nr; row++) {
      for (let column = c0; column < c0 + nc; column++) {
        const cell = slot(row, column);
        const prev = positions.get(cell);
        if (prev?.row === row && prev.column === column) continue;
        positions.set(cell, { row, column });
        cell.setStyle({ translateX: column * cw, translateY: row * rh });
        opts.bindCell(cell, row, column);
      }
    }
  };
  node.on('layout', update);
  node.on('scroll', update);

  return {
    node,
    get rows() { return rows; },
    get columns() { return columns; },
    setSize(r, c) {
      checkCount(r);
      checkCount(c);
      rows = r;
      columns = c;
      if (!rows || !columns) pending = null;
      spacer.setStyle(extent());
      firstRow = -1;
      positions.clear();
      update();
    },
    scrollToCell(row, column, align = 'nearest') {
      if (!rows || !columns) return;
      if (!Number.isSafeInteger(row) || !Number.isSafeInteger(column)) throw new RangeError('Expected integer grid indices');
      pending = { row: Math.max(0, row), column: Math.max(0, column), align };
      // A pending resize or setSize must settle before alignment uses the viewport.
      if (!node._layoutDirty) update();
    },
    positionOf(target) {
      let cell = target;
      while (cell.parent && cell.parent !== node) cell = cell.parent;
      return positions.get(cell) ?? null;
    },
    refresh() {
      for (const [cell, { row, column }] of positions) opts.bindCell(cell, row, column);
    },
    refreshCell(row, column) {
      if (!height || !width) return false;
      const cell = slot(row, column);
      const p = positions.get(cell);
      if (p?.row !== row || p?.column !== column) return false;
      opts.bindCell(cell, row, column);
      return true;
    },
  };
}
