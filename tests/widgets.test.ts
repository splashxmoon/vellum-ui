import { describe, expect, it } from 'vitest';
import { text, view, type NodeHost, type TextBridgeClient, type TextBridgeLike, type UINode } from '../src/core/node.js';
import { InputManager } from '../src/input/events.js';
import { computeLayout } from '../src/layout/flex.js';
import { resolveStyles } from '../src/core/node.js';
import { virtualList } from '../src/widgets/virtualList.js';
import { textInput } from '../src/widgets/textInput.js';
import { measurer, paint } from './helpers.js';

/** Stands in for the hidden native <input>: holds value + selection, can "type". */
class FakeBridge implements TextBridgeLike {
  client: TextBridgeClient | null = null;
  value = '';
  start = 0;
  end = 0;
  attach(c: TextBridgeClient) { this.client = c; this.value = c.value; this.start = c.selectionStart; this.end = c.selectionEnd; }
  detach(c: TextBridgeClient) { if (this.client === c) this.client = null; }
  setSelection(a: number, b: number) { this.start = Math.min(a, b); this.end = Math.max(a, b); }
  setValue(v: string, s: number, e: number) { this.value = v; this.start = s; this.end = e; }
  setCaretRect() {}
  type(s: string) {
    this.value = this.value.slice(0, this.start) + s + this.value.slice(this.end);
    this.start = this.end = this.start + s.length;
    this.client?._bridgeSync(this.value, this.start, this.end);
  }
  backspace() {
    const from = this.start === this.end ? Math.max(0, this.start - 1) : this.start;
    this.value = this.value.slice(0, from) + this.value.slice(this.end);
    this.start = this.end = from;
    this.client?._bridgeSync(this.value, this.start, this.end);
  }
}

function mount(...nodes: UINode[]) {
  const root = view({ alignItems: 'start', padding: 10, gap: 10 }, nodes);
  const bridge = new FakeBridge();
  const input = new InputManager(() => root);
  const host: NodeHost = { invalidate() {}, measurer, focus: (n) => input.focus(n), textBridge: bridge };
  root._host = host;
  const frame = () => paint(root);
  frame();
  return { root, bridge, input, frame };
}

describe('textInput', () => {
  it('shows a placeholder, mirrors typing, and fires onChange / onSubmit', () => {
    const changes: string[] = [];
    let submitted = '';
    const field = textInput({ placeholder: 'Search', style: { width: 200 }, onChange: (v) => changes.push(v), onSubmit: (v) => { submitted = v; } });
    const { bridge, input, frame } = mount(field.node);
    const label = field.node.children[0].children[1];
    expect(label.text).toBe('Search');

    input.keyDown({ key: 'Tab' });
    expect(field.node.focused).toBe(true);
    expect(bridge.client).not.toBeNull();
    bridge.type('gpu');
    bridge.type(' ui');
    expect(field.value).toBe('gpu ui');
    expect(label.text).toBe('gpu ui');
    expect(changes).toEqual(['gpu', 'gpu ui']);
    frame();
    // Caret sits after 6 chars of 7px.
    const caret = field.node.children[0].children[2];
    expect(caret.style.translateX).toBe(42);
    expect(caret.style.display).toBe('flex');

    // Enter submits and is claimed (not passed on to the page).
    expect(input.keyDown({ key: 'Enter' })).toBe(true);
    expect(submitted).toBe('gpu ui');
    // Typing keys are left to the native field.
    expect(input.keyDown({ key: 'a' })).toBe(false);
    expect(input.keyDown({ key: ' ' })).toBe(false);

    bridge.backspace();
    expect(field.value).toBe('gpu u');
    input.keyDown({ key: 'Escape' });
    expect(field.node.focused).toBe(false);
    expect(bridge.client).toBeNull();
    expect(caret.style.display).toBe('none');
  });

  it('places the caret where it is clicked and selects by dragging and double-click', () => {
    const field = textInput({ value: 'hello world', style: { width: 300, padding: 0, borderWidth: 0 } });
    const { bridge, input, frame } = mount(field.node);
    const x0 = field.node.abs.x, y = field.node.abs.y + 5;
    input.pointerDown({ x: x0 + 7 * 3 + 1, y });
    input.pointerUp({ x: x0 + 7 * 3 + 1, y });
    expect(field.node.focused).toBe(true);
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3]);
    expect([bridge.start, bridge.end]).toEqual([3, 3]);
    frame();
    input.pointerDown({ x: x0 + 7 * 1, y: y });
    input.pointerMove({ x: x0 + 7 * 8, y });
    input.pointerUp({ x: x0 + 7 * 8, y });
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 8]);
    const sel = field.node.children[0].children[0];
    expect(sel.style.display).toBe('flex');
    expect(sel.style.width).toBe(49);
    // Double click selects the word.
    input.pointerDown({ x: x0 + 7 * 8, y });
    input.pointerUp({ x: x0 + 7 * 8, y });
    input.pointerDown({ x: x0 + 7 * 8, y });
    input.pointerUp({ x: x0 + 7 * 8, y });
    expect([field.selectionStart, field.selectionEnd]).toEqual([6, 11]);
  });

  it('scrolls long text to keep the caret visible', () => {
    const field = textInput({ style: { width: 100, padding: 0, borderWidth: 0 } });
    const { bridge, input, frame } = mount(field.node);
    input.focus(field.node);
    frame();
    bridge.type('x'.repeat(40)); // 280px of text in a 100px field
    const content = field.node.children[0];
    expect(content.style.translateX).toBe(-(280 - 100 + 2));
    bridge.setSelection(0, 0);
    bridge.client!._bridgeSync(bridge.value, 0, 0);
    expect(content.style.translateX).toBe(-0);
  });
});

describe('virtualList', () => {
  function build(count: number) {
    const bound: number[] = [];
    const list = virtualList({
      count,
      rowHeight: 20,
      overscan: 2,
      style: { height: 100 },
      createRow: () => view({ flexDirection: 'row' }, [text('')]),
      bindRow: (row, i) => { bound.push(i); row.children[0].text = `row ${i}`; },
    });
    const root = view({}, [list.node]);
    const frame = () => {
      resolveStyles(root);
      const ev = computeLayout(root, 800, 600, measurer);
      for (const n of ev.resized) n._emit(new (require_UIEvent())('resize', n));
      for (const n of ev.laidOut) n._emit(new (require_UIEvent())('layout', n));
      return paint(root);
    };
    return { list, root, bound, frame };
  }

  it('materializes only the rows in view, whatever the count', () => {
    const { list, frame } = build(1_000_000);
    frame();
    frame();
    // 100px / 20px = 5 visible + 1 + overscan 2 on each side.
    expect(list.node.children.length - 1).toBe(10); // pool only, nothing for the other 999,990
    expect(list.node.contentHeight).toBe(20_000_000);
    expect(list.visibleRange()).toEqual([0, 9]);
  });

  it('rebinds recycled rows on scroll, moving them with paint-only translateY', () => {
    const { list, bound, frame } = build(1000);
    frame(); frame();
    bound.length = 0;
    list.node.scrollTo(0, 500); // row 25 at top
    expect(list.visibleRange()).toEqual([23, 32]);
    const rows = list.node.children.slice(1).filter((r) => r.style.display !== 'none');
    const shown = rows.map((r) => r.children[0].text).sort();
    expect(shown).toContain('row 25');
    expect(bound.length).toBe(10); // nothing overlapped the old window [0, 9]
    const r25 = rows.find((r) => r.children[0].text === 'row 25')!;
    expect(r25.style.translateY).toBe(500);
    frame();
    expect(r25.abs.y).toBe(0);
    // A small scroll only binds the rows that came into range.
    bound.length = 0;
    list.node.scrollTo(0, 540);
    expect(bound).toEqual([33, 34]);
  });

  it('jumps to an index and handles shrinking the count', () => {
    const { list, frame } = build(1000);
    frame(); frame();
    list.scrollToIndex(900, 'start');
    expect(list.node.scrollY).toBe(18000);
    list.setCount(3);
    frame(); frame();
    expect(list.node.scrollY).toBe(0);
    const visible = list.node.children.slice(1).filter((r) => r.style.display !== 'none');
    expect(visible.length).toBe(3);
  });
});

describe('virtualList scrolling', () => {
  function build(count: number) {
    const list = virtualList({
      count, rowHeight: 20, style: { height: 100 },
      createRow: () => view({}, [text('')]),
      bindRow: (row, i) => { row.children[0].text = `row ${i}`; },
    });
    const root = view({}, [list.node]);
    const frame = () => {
      resolveStyles(root);
      const ev = computeLayout(root, 800, 600, measurer);
      for (const n of ev.resized) n._emit(new UIEvent('resize', n));
      for (const n of ev.laidOut) n._emit(new UIEvent('layout', n));
      return paint(root);
    };
    return { list, frame };
  }

  it("'nearest' moves only as far as needed", () => {
    const { list, frame } = build(1000);
    frame(); frame();
    list.scrollToIndex(3); // already visible
    expect(list.node.scrollY).toBe(0);
    list.scrollToIndex(10); // just below: bring it to the bottom edge
    expect(list.node.scrollY).toBe(10 * 20 + 20 - 100);
    list.scrollToIndex(2); // above: bring it to the top edge
    expect(list.node.scrollY).toBe(40);
  });

  it('applies a scroll requested before layout, or right after the count grew', () => {
    const { list, frame } = build(100);
    list.scrollToIndex(10, 'center'); // not laid out yet
    frame(); frame();
    expect(list.node.scrollY).toBe(10 * 20 - (100 - 20) / 2);
    list.setCount(2001);
    list.scrollToIndex(2000, 'center'); // contentHeight is still the old one
    frame(); frame();
    expect(list.node.scrollY).toBe(2001 * 20 - 100); // clamped to the true end: last row fully visible
    const last = list.node.children.find((r) => r.children[0]?.text === 'row 2000')!;
    expect(list.indexOf(last)).toBe(2000);
    expect(last.abs.y + last.abs.height).toBeLessThanOrEqual(list.node.abs.y + 100);
  });
});

import { UIEvent } from '../src/input/events.js';
function require_UIEvent() { return UIEvent; }
