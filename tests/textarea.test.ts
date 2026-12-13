import { describe, expect, it } from 'vitest';
import { view, type NodeHost, type TextBridgeClient, type TextBridgeLike, type UINode } from '../src/core/node.js';
import { InputManager, UIEvent } from '../src/input/events.js';
import { resolveStyles } from '../src/core/node.js';
import { computeLayout } from '../src/layout/flex.js';
import { breakLines } from '../src/text/text.js';
import { textArea } from '../src/widgets/textArea.js';
import { measurer, paint } from './helpers.js';

class Bridge implements TextBridgeLike {
  client: TextBridgeClient | null = null;
  value = ''; start = 0; end = 0;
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
}

/** One App-like frame: styles, layout (+ layout/resize events, settling), paint. */
function frame(root: UINode) {
  for (let i = 0; i < 4; i++) {
    resolveStyles(root);
    const ev = computeLayout(root, 800, 600, measurer);
    for (const n of ev.resized) n._emit(new UIEvent('resize', n));
    for (const n of ev.laidOut) n._emit(new UIEvent('layout', n));
    if (!root._layoutDirty) break;
  }
  paint(root);
}

function setup(value = '') {
  // 14px monospace => 7px per char, 18px lines. Content width 140 - 2*10 pad - 2 border = 118 => 16 chars/line.
  const area = textArea({ value, style: { width: 140, height: 100 } });
  const root = view({ alignItems: 'start' }, [area.node]);
  const bridge = new Bridge();
  const input = new InputManager(() => root);
  const host: NodeHost = { invalidate() {}, measurer, textBridge: bridge, focus: (n) => input.focus(n), detach: (n) => input.detach(n) };
  root._host = host;
  frame(root);
  input.focus(area.node);
  frame(root);
  const caret = area.node.children[0].children[2];
  const label = area.node.children[0].children[1];
  return { area, root, bridge, input, caret, label };
}

describe('breakLines keeps every character recoverable', () => {
  it('preserves leading and repeated spaces', () => {
    expect(breakLines('  x  y', 'normal 14px m', 1000, true, measurer).map((l) => l.text)).toEqual(['  x  y']);
  });
});

describe('textArea', () => {
  it('uses the multi-line native field and inserts newlines', () => {
    const { area, bridge, root, label } = setup();
    expect(bridge.client?.multiline).toBe(true);
    bridge.type('first line');
    bridge.type('\nsecond');
    frame(root);
    expect(area.value).toBe('first line\nsecond');
    expect(label.textLines.map((l) => l.text)).toEqual(['first line', 'second']);
  });

  it('places the caret on the right wrapped line and column', () => {
    const { bridge, root, caret } = setup();
    bridge.type('aaaa bbbb cccc dddd eeee'); // wraps after 'cccc' (14 chars + space dropped)
    frame(root);
    // Caret at end: line 1 ('dddd eeee'), 9 chars in.
    expect(caret.style.translateY).toBe(18);
    expect(caret.style.translateX).toBe(63);
  });

  it('moves up and down by wrapped lines, keeping the column', () => {
    const { area, bridge, root, input } = setup();
    bridge.type('0123456789\nab\n0123456789');
    frame(root);
    area.select(8, 8); // line 0, col 8
    input.keyDown({ key: 'ArrowDown' });
    expect(area.selectionStart).toBe(13); // 'ab' is shorter: end of line 1 (11 + 2)
    input.keyDown({ key: 'ArrowDown' });
    expect(area.selectionStart).toBe(14 + 8); // back to column 8 on line 2
    input.keyDown({ key: 'ArrowUp', shiftKey: true });
    expect([area.selectionStart, area.selectionEnd]).toEqual([13, 22]);
    expect(bridge.start).toBe(13);
    input.keyDown({ key: 'Home' });
    expect(area.selectionStart).toBe(11);
    input.keyDown({ key: 'End' });
    expect(area.selectionStart).toBe(13);
    input.keyDown({ key: 'ArrowUp' });
    input.keyDown({ key: 'ArrowUp' });
    expect(area.selectionStart).toBe(0);
  });

  it('draws one selection rect per selected line', () => {
    const { area, bridge, root } = setup();
    bridge.type('one\ntwo\nthree');
    frame(root);
    area.select(1, 10);
    frame(root);
    const rects = area.node.children[0].children[0].children.filter((r) => r.style.display !== 'none');
    expect(rects.length).toBe(3);
    expect(rects.map((r) => r.style.translateY)).toEqual([0, 18, 36]);
  });

  it('scrolls to keep the caret visible as lines are added', () => {
    const { area, bridge, root } = setup();
    for (let i = 0; i < 10; i++) bridge.type(`line ${i}\n`);
    frame(root);
    // 11 lines * 18 = 198px of text in a 78px-tall view.
    expect(area.node.scrollY).toBe(11 * 18 - 78);
  });

  it('click and drag select across lines', () => {
    const { area, bridge, root, input } = setup('hello\nworld');
    frame(root);
    const c = area.node.children[0].abs;
    input.pointerDown({ x: c.x + 7 * 2, y: c.y + 5 });
    input.pointerMove({ x: c.x + 7 * 3, y: c.y + 18 + 5 });
    input.pointerUp({ x: c.x + 7 * 3, y: c.y + 18 + 5 });
    expect([area.selectionStart, area.selectionEnd]).toEqual([2, 9]);
    expect([bridge.start, bridge.end]).toEqual([2, 9]);
  });
});

/** Like the real native field: every selection change is echoed back (keyup/selectionchange). */
class EchoBridge extends Bridge {
  dir: 'forward' | 'backward' | 'none' = 'none';
  override setSelection(a: number, b: number) {
    super.setSelection(a, b);
    this.dir = b < a ? 'backward' : 'forward';
    this.client?._bridgeSync(this.value, this.start, this.end, this.dir);
  }
}

function setupEcho(value: string, width = 140) {
  const area = textArea({ value, style: { width, height: 200 } });
  const root = view({ alignItems: 'start' }, [area.node]);
  const bridge = new EchoBridge();
  const input = new InputManager(() => root);
  root._host = { invalidate() {}, measurer, textBridge: bridge, focus: (n) => input.focus(n), detach: (n) => input.detach(n) };
  frame(root);
  input.focus(area.node);
  frame(root);
  bridge.value = value;
  return { area, root, input, bridge, caret: area.node.children[0].children[2] };
}

describe('textArea with native echoes (review round 2)', () => {
  it('Shift+Up twice extends a backward selection instead of collapsing it', () => {
    const { area, input } = setupEcho('abcdef\nx\nabcdef');
    area.select(14, 14);
    input.keyDown({ key: 'ArrowUp', shiftKey: true });
    expect([area.selectionStart, area.selectionEnd]).toEqual([8, 14]);
    input.keyDown({ key: 'ArrowUp', shiftKey: true });
    expect([area.selectionStart, area.selectionEnd]).toEqual([5, 14]);
  });

  it('Down twice keeps the remembered column through echoes', () => {
    const { area, input } = setupEcho('abcdef\nx\nabcdef');
    area.select(5, 5);
    input.keyDown({ key: 'ArrowDown' });
    expect(area.selectionStart).toBe(8);
    input.keyDown({ key: 'ArrowDown' });
    expect(area.selectionStart).toBe(14);
  });

  it('End on a mid-word wrap keeps the caret on the upper line', () => {
    // Content width 57 - 22 = 35px => 5 chars per line: 'abcde' | 'fghij' | 'k'.
    const { area, input, root, caret } = setupEcho('abcdefghijk', 57);
    area.select(1, 1);
    input.keyDown({ key: 'End' });
    frame(root);
    expect(area.selectionStart).toBe(5);
    expect([caret.style.translateX, caret.style.translateY]).toEqual([35, 0]);
    input.keyDown({ key: 'Home' });
    expect(area.selectionStart).toBe(0);
  });

  it('assigning the same value keeps the selection and caret consistent', () => {
    const { area, root, caret } = setupEcho('hello');
    area.select(0, 0);
    area.value = 'hello';
    frame(root);
    expect(area.selectionStart).toBe(0);
    expect(caret.style.translateX).toBe(0);
  });
});
