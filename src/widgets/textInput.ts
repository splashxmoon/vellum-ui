import { text, view, type TextBridgeClient, type TextBridgeLike, type UINode } from '../core/node.js';
import { edges, type ColorInput, type Style } from '../core/style.js';
import { fontOf } from '../layout/flex.js';
import { MonospaceMeasurer, type TextMeasurer } from '../text/text.js';
import type { UIEvent } from '../input/events.js';

export interface TextInputOptions {
  value?: string;
  placeholder?: string;
  /** Style for the field's box. Text styles (color, fontSize...) apply to the typed text. */
  style?: Style;
  placeholderColor?: ColorInput;
  selectionColor?: ColorInput;
  caretColor?: ColorInput;
  /** Style while focused (merged over `style`). */
  focusStyle?: Partial<Style>;
  /** Accessible name. */
  label?: string;
  /** Select all text when the field gains focus. */
  selectOnFocus?: boolean;
  /** Escape restores the value the field had when it gained focus (then blurs). */
  revertOnEscape?: boolean;
  onChange?: (value: string) => void;
  onSubmit?: (value: string) => void;
}

export interface TextInput {
  readonly node: UINode;
  value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  focus(): void;
  blur(): void;
  /** Select [start, end). */
  select(start: number, end: number): void;
}

const fallbackMeasurer = new MonospaceMeasurer(0.55);
const BLINK_MS = 530;

/**
 * A single-line text field drawn on the GPU. Typing, IME, clipboard and undo come from the
 * App's hidden native field (TextBridge); this widget mirrors its value and selection and draws
 * text, selection and caret, scrolling horizontally to keep the caret in view.
 */
export function textInput(opts: TextInputOptions = {}): TextInput {
  const userStyle = opts.style ?? {};
  const textColor = userStyle.color ?? '#e6e9f2';
  const label = text('', { whiteSpace: 'nowrap', pointerEvents: 'none' });
  const selection = view({ position: 'absolute', top: 0, bottom: 0, left: 0, width: 0, display: 'none', pointerEvents: 'none', backgroundColor: opts.selectionColor ?? 'rgba(124,140,255,0.35)' });
  const caret = view({ position: 'absolute', top: 0, bottom: 0, left: 0, width: 1.5, display: 'none', pointerEvents: 'none', backgroundColor: opts.caretColor ?? textColor });
  const content = view({ flexDirection: 'row', alignItems: 'center', flexShrink: 0, pointerEvents: 'none' }, [selection, label, caret]);
  const box = view(
    {
      flexDirection: 'row', alignItems: 'center', overflow: 'hidden', cursor: 'text',
      padding: [8, 10, 8, 10], borderRadius: 8, borderWidth: 1, borderColor: '#2a3042', backgroundColor: '#10131a',
      ...userStyle,
    },
    [content],
    { tabIndex: 0, role: 'textbox', label: opts.label ?? opts.placeholder },
  );
  box.acceptsText = true;

  let value = opts.value ?? '';
  let selStart = value.length, selEnd = value.length;
  let anchor = selStart;
  let scroll = 0;
  let dragging = false;
  let blink: ReturnType<typeof setInterval> | null = null;
  let caretOn = true;

  const host = () => box.root()._host;
  const measurer = (): TextMeasurer => host()?.measurer ?? fallbackMeasurer;
  const font = () => fontOf(label.computed);
  const xAt = (i: number) => {
    const m = measurer(), f = font();
    let w = 0;
    for (const ch of Array.from(value.slice(0, i))) w += m.advance(ch, f);
    return w;
  };
  const indexAt = (x: number): number => {
    const m = measurer(), f = font();
    let pos = 0, idx = 0;
    for (const ch of Array.from(value)) {
      const a = m.advance(ch, f);
      if (x < pos + a / 2) return idx;
      pos += a;
      idx += ch.length;
    }
    return value.length;
  };
  const padLeft = () => edges(box.computed.padding)[3] + (box.computed.borderWidth ?? 0);
  const innerWidth = () => {
    const [, pr, , pl] = edges(box.computed.padding);
    return box.layout.width - pl - pr - 2 * (box.computed.borderWidth ?? 0);
  };

  const render = () => {
    const empty = value === '';
    label.text = empty ? (opts.placeholder ?? '') : value;
    label.setStyle({ color: empty ? (opts.placeholderColor ?? '#6b7280') : textColor });
    if (!box.focused) {
      selection.setStyle({ display: 'none' });
      caret.setStyle({ display: 'none' });
      if (scroll !== 0) { scroll = 0; content.setStyle({ translateX: 0 }); }
      return;
    }
    const caretX = empty ? 0 : xAt(selEnd);
    const w = innerWidth();
    if (w > 0) {
      if (caretX - scroll > w - 2) scroll = caretX - w + 2;
      if (caretX - scroll < 0) scroll = caretX;
      const full = empty ? 0 : xAt(value.length);
      scroll = Math.max(0, Math.min(scroll, Math.max(0, full - w + 2)));
    }
    content.setStyle({ translateX: -scroll });
    if (selStart !== selEnd) {
      const a = xAt(selStart), b = xAt(selEnd);
      selection.setStyle({ display: 'flex', translateX: Math.min(a, b), width: Math.abs(b - a) });
    } else {
      selection.setStyle({ display: 'none' });
    }
    caret.setStyle({ display: 'flex', translateX: caretX, opacity: caretOn ? 1 : 0 });
  };

  /** The bridge we attached to on focus, kept so blur can release it even after unmounting. */
  let bridge: TextBridgeLike | null = null;
  let valueAtFocus = value;

  const restartBlink = () => {
    if (!box.focused) return;
    caretOn = true;
    if (blink) clearInterval(blink);
    blink = setInterval(() => {
      caretOn = !caretOn;
      caret.setStyle({ opacity: caretOn ? 1 : 0 });
    }, BLINK_MS);
  };

  const client: TextBridgeClient = {
    get value() { return value; },
    get selectionStart() { return Math.min(selStart, selEnd); },
    get selectionEnd() { return Math.max(selStart, selEnd); },
    caretRect: () => (caret.painted ? { x: caret.abs.x, y: box.abs.y, h: box.abs.height } : null),
    _bridgeSync(v: string, start: number, end: number, direction?: 'forward' | 'backward' | 'none') {
      if (dragging) return; // the pointer owns the selection while dragging
      // Echo of our own state: keep which end is the anchor.
      if (v === value && start === Math.min(selStart, selEnd) && end === Math.max(selStart, selEnd)) return;
      const changed = v !== value;
      value = v;
      if (direction === 'backward') { selStart = end; selEnd = start; }
      else { selStart = start; selEnd = end; }
      anchor = selStart;
      restartBlink();
      render();
      if (changed) opts.onChange?.(v);
    },
  };

  const setSelection = (a: number, b: number) => {
    selStart = a;
    selEnd = b;
    // Only the focused field owns the native selection (and the caret timer).
    if (box.focused) {
      bridge?.setSelection(a, b);
      restartBlink();
    }
    render();
  };

  const wordAt = (i: number): [number, number] => {
    let s = i, e = i;
    while (s > 0 && !/\s/.test(value[s - 1])) s--;
    while (e < value.length && !/\s/.test(value[e])) e++;
    return [s, e];
  };

  box.on('pointerdown', (e: UIEvent) => {
    const i = indexAt(e.localX - padLeft() + scroll);
    if (e.detail === 2) {
      const [s, end] = wordAt(i);
      anchor = s;
      selStart = s; selEnd = end;
    } else if (e.detail >= 3) {
      anchor = 0;
      selStart = 0; selEnd = value.length;
    } else {
      anchor = e.shiftKey ? anchor : i;
      selStart = anchor; selEnd = i;
    }
    dragging = e.detail < 2;
    if (box.focused) setSelection(selStart, selEnd);
    // Otherwise focusing attaches the bridge with this selection.
  });
  box.on('pointermove', (e: UIEvent) => {
    if (!dragging || !box.pressed) return;
    const i = indexAt(e.localX - padLeft() + scroll);
    if (i !== selEnd) setSelection(anchor, i);
  });
  box.on('pointerup', () => { dragging = false; });
  box.on('focus', () => {
    valueAtFocus = value;
    if (opts.selectOnFocus && !box.pressed) { anchor = selStart = 0; selEnd = value.length; }
    bridge = host()?.textBridge ?? null;
    bridge?.attach(client);
    bridge?.setSelection(selStart, selEnd);
    if (opts.focusStyle) box.setStyle(opts.focusStyle);
    restartBlink();
    render();
  });
  box.on('blur', () => {
    bridge?.detach(client);
    bridge = null;
    if (blink) { clearInterval(blink); blink = null; }
    if (opts.focusStyle) {
      const restore: Record<string, unknown> = {};
      for (const k in opts.focusStyle) restore[k] = (userStyle as Record<string, unknown>)[k];
      box.setStyle(restore as Partial<Style>);
    }
    dragging = false;
    render();
  });
  box.on('keydown', (e: UIEvent) => {
    if (e.key === 'Enter') {
      opts.onSubmit?.(value);
      e.preventDefault();
    } else if (e.key === 'Escape' && opts.revertOnEscape && value !== valueAtFocus) {
      value = valueAtFocus;
      selStart = selEnd = anchor = value.length;
      bridge?.setValue(value, selStart, selEnd);
      opts.onChange?.(value);
      render(); // not prevented: the input manager then blurs the field
    }
  });
  // Keep the caret in view when the field is resized.
  box.on('resize', () => render());

  render();

  return {
    node: box,
    get value() { return value; },
    set value(v: string) {
      if (v === value) { render(); return; }
      value = v;
      selStart = selEnd = anchor = v.length;
      if (box.focused) bridge?.setValue(v, selStart, selEnd);
      render();
    },
    get selectionStart() { return Math.min(selStart, selEnd); },
    get selectionEnd() { return Math.max(selStart, selEnd); },
    focus: () => box.focus(),
    blur: () => box.blur(),
    select: (start: number, end: number) => {
      anchor = start;
      setSelection(start, end);
    },
  };
}
