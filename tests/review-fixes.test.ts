// Regression tests for issues found in code review and dogfooding.
import { describe, expect, it, vi } from 'vitest';
import { markTreeLayoutDirty, text, view, type NodeHost, type TextBridgeClient, type TextBridgeLike, type UINode } from '../src/core/node.js';
import { InputManager, keymap, UIEvent } from '../src/input/events.js';
import { textInput } from '../src/widgets/textInput.js';
import { resolveStyles } from '../src/core/node.js';
import { computeLayout } from '../src/layout/flex.js';
import { MonospaceMeasurer } from '../src/text/text.js';
import { paint } from './helpers.js';

class Bridge implements TextBridgeLike {
  client: TextBridgeClient | null = null;
  sel: [number, number] = [0, 0];
  attach(c: TextBridgeClient) { this.client = c; }
  detach(c: TextBridgeClient) { if (this.client === c) this.client = null; }
  setSelection(a: number, b: number) { this.sel = [a, b]; }
  setValue() {}
  setCaretRect() {}
}

function mount(...nodes: UINode[]) {
  const root = view({ alignItems: 'start', gap: 10, padding: 10 }, nodes);
  const bridge = new Bridge();
  const input = new InputManager(() => root);
  const host: NodeHost = {
    invalidate() {}, measurer: new MonospaceMeasurer(0.5), textBridge: bridge,
    focus: (n) => input.focus(n), detach: (n) => input.detach(n),
  };
  root._host = host;
  paint(root);
  return { root, bridge, input };
}

describe('review fixes', () => {
  it('text metrics changing under a clean tree relayouts it (web font load)', () => {
    let ratio = 0.5;
    const m = { advance: (_c: string, f: string) => parseFloat(/(\d+)px/.exec(f)![1]) * ratio, metrics: (_f: string, s: number) => ({ ascent: s * 0.8, descent: s * 0.2 }) };
    const t = text('abcd');
    const root = view({ alignItems: 'start' }, [t]);
    resolveStyles(root); computeLayout(root, 400, 400, m);
    expect(t.layout.width).toBe(28);
    ratio = 1; // the font loaded: glyphs are twice as wide
    markTreeLayoutDirty(root);
    resolveStyles(root); computeLayout(root, 400, 400, m);
    expect(t.layout.width).toBe(56);
  });

  it('the pressed node gets pointerup even when released elsewhere', () => {
    const a = view({ width: 50, height: 20 }, [], { name: 'a' });
    const b = view({ width: 50, height: 20 }, [], { name: 'b' });
    const { input } = mount(a, b);
    const ups: string[] = [];
    a.on('pointerup', () => ups.push('a'));
    b.on('pointerup', () => ups.push('b'));
    input.pointerDown({ x: 20, y: 15 });
    input.pointerUp({ x: 20, y: 45 });
    expect(ups).toEqual(['a']);
  });

  it('right-click and cancelled presses do not click', () => {
    const onClick = vi.fn();
    const a = view({ width: 50, height: 20 }, [], { onClick });
    const { input } = mount(a);
    input.pointerDown({ x: 20, y: 15, button: 2 });
    input.pointerUp({ x: 20, y: 15, button: 2 });
    input.pointerDown({ x: 20, y: 15 });
    input.pointerCancel({ x: 20, y: 15 });
    expect(a.pressed).toBe(false);
    input.pointerUp({ x: 20, y: 15 });
    expect(onClick).not.toHaveBeenCalled();
    input.pointerDown({ x: 20, y: 15 });
    input.pointerUp({ x: 20, y: 15 });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("selecting text in an unfocused field leaves the focused field's selection alone", () => {
    const A = textInput({ value: 'alpha', style: { width: 100 } });
    const B = textInput({ value: 'bravo', style: { width: 100 } });
    const { bridge, input } = mount(A.node, B.node);
    input.focus(A.node);
    A.select(1, 3);
    expect(bridge.sel).toEqual([1, 3]);
    B.select(0, 5);
    expect(bridge.sel).toEqual([1, 3]);
    expect([B.selectionStart, B.selectionEnd]).toEqual([0, 5]);
  });

  it('removing a focused field blurs it and releases the native text field', () => {
    const A = textInput({ value: 'alpha', style: { width: 100 } });
    const { root, bridge, input } = mount(A.node);
    input.focus(A.node);
    expect(bridge.client).not.toBeNull();
    root.removeChild(A.node);
    expect(input.focused).toBeNull();
    expect(bridge.client).toBeNull();
  });

  it('selectOnFocus and revertOnEscape', () => {
    const changes: string[] = [];
    const A = textInput({ value: 'draft', selectOnFocus: true, revertOnEscape: true, onChange: (v) => changes.push(v), style: { width: 100 } });
    const { bridge, input } = mount(A.node);
    input.keyDown({ key: 'Tab' });
    expect([A.selectionStart, A.selectionEnd]).toEqual([0, 5]);
    bridge.client!._bridgeSync('edited', 6, 6);
    input.keyDown({ key: 'Escape' });
    expect(A.value).toBe('draft');
    expect(changes).toEqual(['edited', 'draft']);
    expect(input.focused).toBeNull();
  });

  it('keymap matches shortcuts with Mod = Cmd on mac, Ctrl elsewhere', () => {
    const hits: string[] = [];
    const node = view();
    const ev = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) => new UIEvent('keydown', node, { key, ...mods });
    const mac = keymap({ 'Mod+N': () => hits.push('new'), 'Mod+Shift+K': () => hits.push('kill'), '?': () => hits.push('help') }, true);
    const e1 = ev('n', { metaKey: true });
    mac(e1);
    mac(ev('n', { ctrlKey: true })); // not Mod on mac
    mac(ev('K', { metaKey: true, shiftKey: true }));
    mac(ev('k', { metaKey: true })); // missing shift
    mac(ev('?', { shiftKey: true })); // shift needed to type '?'
    expect(hits).toEqual(['new', 'kill', 'help']);
    expect(e1.defaultPrevented).toBe(true);
    const win = keymap({ 'Mod+N': () => hits.push('win') }, false);
    win(ev('n', { ctrlKey: true }));
    expect(hits.at(-1)).toBe('win');
  });

  it('the accessibility-relevant role/label/tabIndex props are applied', () => {
    const b = view({}, [text('Save')], { role: 'button', label: 'Save file', tabIndex: 0 });
    expect([b.role, b.label, b.tabIndex]).toEqual(['button', 'Save file', 0]);
  });
});
