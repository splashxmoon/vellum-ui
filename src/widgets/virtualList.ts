import { view, type NodeProps, type UINode } from '../core/node.js';
import type { Style } from '../core/style.js';

export interface VirtualListOptions {
  /** Number of rows. */
  count: number;
  /** Fixed row height in px. */
  rowHeight: number;
  /** Build an empty row; rows are recycled, so keep per-row state in bindRow. */
  createRow: () => UINode;
  /** Fill a recycled row with the data for `index`. */
  bindRow: (row: UINode, index: number) => void;
  /** Extra rows kept above and below the visible window. Default 4. */
  overscan?: number;
  /** Style for the scroll container (give it a size, or flexGrow). */
  style?: Style;
  /** Props for the container: e.g. { tabIndex: 0, role: 'list', label, focus: ringStyle } for a keyboard-navigable list. */
  props?: NodeProps;
}

export type ScrollAlign = 'start' | 'center' | 'end' | 'nearest';

export interface VirtualList {
  readonly node: UINode;
  readonly count: number;
  setCount(count: number): void;
  /** Re-bind every visible row (after the data behind them changed). */
  refresh(): void;
  /** Re-bind just the row showing `index`, if it is materialized (e.g. after a selection change). */
  refreshIndex(index: number): void;
  /**
   * Scroll so row `index` shows. 'nearest' (default) moves only as far as needed: right for
   * keyboard selection. If layout is pending (e.g. right after setCount), it applies once laid out.
   */
  scrollToIndex(index: number, align?: ScrollAlign): void;
  /** Which data index a (recycled) row currently shows, or -1. Handy in event handlers. */
  indexOf(row: UINode): number;
  /** Indices currently bound, for tests and debugging. */
  visibleRange(): [first: number, last: number];
}

/**
 * A scroll container that only materializes the rows in view. Rows are absolutely positioned
 * and moved with translateY, so scrolling is paint-only: no layout, and node count stays at
 * roughly (viewport / rowHeight + 2 * overscan) regardless of how many rows there are.
 */
export function virtualList(opts: VirtualListOptions): VirtualList {
  const overscan = opts.overscan ?? 4;
  let count = opts.count;
  const spacer = view({ height: count * opts.rowHeight, flexShrink: 0 });
  const container = view({ overflow: 'scroll', ...opts.style }, [spacer], opts.props);
  const pool: UINode[] = [];
  const boundIndex = new Map<UINode, number>();
  let first = 0, last = -1;

  const update = (force = false) => {
    // Before the first layout the height is unknown: build nothing yet. The 'resize' after
    // layout calls back in, and the App settles the new rows within the same frame.
    const viewH = container.layout.height;
    const want = viewH > 0 ? Math.min(count, Math.ceil(viewH / opts.rowHeight) + 1 + overscan * 2) : 0;
    while (pool.length < want) {
      const row = opts.createRow();
      row.setStyle({ position: 'absolute', left: 0, right: 0, top: 0, height: opts.rowHeight });
      pool.push(row);
      container.appendChild(row);
    }
    const start = Math.max(0, Math.min(count - want, Math.floor(container.scrollY / opts.rowHeight) - overscan));
    first = start;
    last = start + want - 1;
    // Keep rows that are still in range where they are; hand the rest the new indices.
    const free: UINode[] = [];
    const taken = new Set<number>();
    for (let i = 0; i < pool.length; i++) {
      const row = pool[i];
      const idx = boundIndex.get(row);
      if (i >= want) {
        if (row.style.display !== 'none') row.setStyle({ display: 'none' });
        boundIndex.delete(row);
        continue;
      }
      if (!force && idx !== undefined && idx >= first && idx <= last && !taken.has(idx)) taken.add(idx);
      else free.push(row);
    }
    for (let idx = first; idx <= last; idx++) {
      if (taken.has(idx)) continue;
      const row = free.pop()!;
      boundIndex.set(row, idx);
      if (row.style.display === 'none') row.setStyle({ display: 'flex' });
      row.setStyle({ translateY: idx * opts.rowHeight });
      opts.bindRow(row, idx);
    }
  };

  let pending: { index: number; align: ScrollAlign } | null = null;

  const applyScroll = (index: number, align: ScrollAlign) => {
    const h = container.layout.height;
    const top = index * opts.rowHeight;
    let y = container.scrollY;
    if (align === 'start') y = top;
    else if (align === 'end') y = top + opts.rowHeight - h;
    else if (align === 'center') y = top - (h - opts.rowHeight) / 2;
    else if (top < y) y = top;
    else if (top + opts.rowHeight > y + h) y = top + opts.rowHeight - h;
    container.scrollTo(0, y);
  };

  container.on('scroll', () => update());
  container.on('resize', () => update());
  // Runs after every real layout of the container: sizes are fresh, so pending scrolls are exact.
  container.on('layout', () => {
    if (pending && container.layout.height > 0) {
      const p = pending;
      pending = null;
      applyScroll(p.index, p.align);
    }
    update();
  });
  update();

  return {
    node: container,
    get count() { return count; },
    setCount(n: number) {
      count = n;
      spacer.setStyle({ height: n * opts.rowHeight });
      update(true);
    },
    refresh() { update(true); },
    refreshIndex(index: number) {
      for (const [row, i] of boundIndex) if (i === index) opts.bindRow(row, index);
    },
    scrollToIndex(index: number, align: ScrollAlign = 'nearest') {
      index = Math.max(0, Math.min(count - 1, index));
      // Sizes are stale until the next layout (never laid out, or the count just changed).
      const stale = container.layout.height === 0 || Math.abs(spacer.layout.height - count * opts.rowHeight) > 0.5;
      if (stale) {
        pending = { index, align };
        container.invalidate(false);
        return;
      }
      applyScroll(index, align);
    },
    indexOf(row: UINode) {
      return boundIndex.get(row) ?? -1;
    },
    visibleRange: () => [first, last],
  };
}
