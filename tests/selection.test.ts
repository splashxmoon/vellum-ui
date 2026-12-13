import { describe, expect, it } from 'vitest';
import { text, view, type UINode } from '../src/core/node.js';
import { InputManager } from '../src/input/events.js';
import { buildDrawList, DrawList, MODE_SOLID, MODE_TEXT } from '../src/render/drawlist.js';
import { compareTreeOrder, TextSelection } from '../src/text/selection.js';
import { layout, measurer } from './helpers.js';

// MonospaceMeasurer(0.5): 7 px per character at 14 px, 18 px lines.
function setup(root: UINode) {
  layout(root);
  const sel = new TextSelection(() => root, () => measurer);
  const input = new InputManager(() => root);
  input.selection = sel;
  const copied: string[] = [];
  input.writeClipboard = (t) => copied.push(t);
  const list = new DrawList();
  const paint = () => buildDrawList(root, list, { width: 800, height: 600, dpr: 1, glyphs: measurer, selection: { rangeOf: (n) => sel.rangeOf(n), color: [0, 0, 1, 0.5] } });
  paint();
  return { sel, input, copied, list, paint };
}

describe('text selection', () => {
  it('maps points to caret offsets, honouring alignment and line wraps', () => {
    const t = text('hello world foo', { width: 77, userSelect: 'text' }); // 11 chars per line
    const root = view({ alignItems: 'start' }, [t]);
    const { sel } = setup(root);
    expect(t.textLines.map((l) => l.text)).toEqual(['hello world', 'foo']);
    expect(sel.pointIn(t, 15, 5).index).toBe(2);
    expect(sel.pointIn(t, 18, 5).index).toBe(3);
    expect(sel.pointIn(t, 8, 20).index).toBe(13); // second line starts after the consumed space
    expect(sel.pointIn(t, 500, 20).index).toBe(15);
    expect(sel.pointIn(t, 5, -10).index).toBe(0);
  });

  it('drags across nodes in reading order and copies with line breaks', () => {
    const a = text('first line', {}), b = text('second', {}), c = text('third one', {});
    const root = view({ alignItems: 'start', userSelect: 'text' }, [a, view({}, [b]), c]);
    const { sel, input, copied } = setup(root);
    input.pointerDown({ x: 7 * 6 + 1, y: 5, detail: 1 }); // after "first "
    input.pointerMove({ x: 7 * 5 + 1, y: 36 + 5 }); // after "third"
    expect(sel.text()).toBe('line\nsecond\nthird');
    expect(sel.rangeOf(b)).toEqual([0, 6]);
    input.pointerUp({ x: 0, y: 0 });
    // Dragging backwards gives the same text.
    input.pointerDown({ x: 7 * 5 + 1, y: 36 + 5, detail: 1 });
    input.pointerMove({ x: 7 * 6 + 1, y: 5 });
    expect(sel.text()).toBe('line\nsecond\nthird');
    expect(input.keyDown({ key: 'c', metaKey: true })).toBe(true);
    expect(copied).toEqual(['line\nsecond\nthird']);
  });

  it('double-click selects a word, triple-click the whole node, shift-click extends', () => {
    const t = text('alpha beta-gamma', { userSelect: 'text' });
    const root = view({ alignItems: 'start' }, [t]);
    const { sel, input } = setup(root);
    input.pointerDown({ x: 7 * 7, y: 5, detail: 2 });
    expect(sel.text()).toBe('beta');
    input.pointerUp({ x: 0, y: 0 });
    input.pointerDown({ x: 7 * 7, y: 5, detail: 3 });
    expect(sel.text()).toBe('alpha beta-gamma');
    input.pointerUp({ x: 0, y: 0 });
    input.pointerDown({ x: 1, y: 5, detail: 1 });
    input.pointerUp({ x: 1, y: 5 });
    input.pointerDown({ x: 7 * 5 + 1, y: 5, detail: 1, shiftKey: true });
    expect(sel.text()).toBe('alpha');
  });

  it('only selects userSelect text, and a press elsewhere clears it', () => {
    const plain = text('not selectable');
    const sel1 = text('pick me', { userSelect: 'text' });
    const root = view({ alignItems: 'start', padding: [0, 0, 100, 0] }, [plain, sel1]);
    const { sel, input } = setup(root);
    input.pointerDown({ x: 3, y: 5, detail: 1 });
    expect(sel.anchor).toBeNull();
    input.pointerDown({ x: 1, y: 18 + 5, detail: 3 });
    expect(sel.text()).toBe('pick me');
    input.pointerUp({ x: 0, y: 0 });
    input.pointerDown({ x: 300, y: 300, detail: 1 });
    expect(sel.isEmpty).toBe(true);
    expect(input.keyDown({ key: 'c', metaKey: true })).toBe(false);
  });

  it('paints one highlight per selected line, behind the glyphs', () => {
    const t = text('hello world foo', { width: 77, userSelect: 'text', color: '#fff' });
    const root = view({ alignItems: 'start' }, [t]);
    const { sel, list, paint } = setup(root);
    sel.set({ node: t, index: 6 }, { node: t, index: 14 }); // "world foo" minus the last char
    paint();
    const quads = Array.from({ length: list.count }, (_, i) => list.instance(i));
    const hl = quads.filter((q) => q.mode === MODE_SOLID);
    expect(hl.map((q) => q.rect)).toEqual([[42, 0, 42, 18], [0, 18, 14, 18]]); // "world" + the wrapped space, then "fo"
    expect(hl[0].fill).toEqual([0, 0, 0.5, 0.5]);
    const firstGlyph = quads.findIndex((q) => q.mode === MODE_TEXT);
    expect(quads.indexOf(hl[0])).toBeLessThan(firstGlyph);
  });

  it('orders nodes like a document', () => {
    const a = text('a'), b = text('b'), inner = view({}, [b]), c = text('c');
    const root = view({}, [a, inner, c]);
    expect(compareTreeOrder(a, b)).toBeLessThan(0);
    expect(compareTreeOrder(c, b)).toBeGreaterThan(0);
    expect(compareTreeOrder(inner, b)).toBeLessThan(0);
    expect(compareTreeOrder(root, root)).toBe(0);
  });
});
