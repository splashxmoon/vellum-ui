import { text, view, type TextBridgeClient, type TextBridgeLike, type UINode } from '../core/node.js';
import { edges, type ColorInput, type Style } from '../core/style.js';
import { fontOf, lineHeightOf } from '../layout/flex.js';
import { MonospaceMeasurer, type TextMeasurer } from '../text/text.js';
import type { UIEvent } from '../input/events.js';

export interface TextAreaOptions {
  value?: string;
  placeholder?: string;
  /** Style for the scrolling box (give it a height or flexGrow). Text styles apply to the text. */
  style?: Style;
  placeholderColor?: ColorInput;
  selectionColor?: ColorInput;
  caretColor?: ColorInput;
  focusStyle?: Partial<Style>;
  /** Accessible name. */
  label?: string;
  /** Maximum number of UTF-16 code units the person can type (like the DOM's maxlength). */
  maxLength?: number;
  /** A disabled editor can't be focused or edited and is drawn dimmed (it still scrolls). */
  disabled?: boolean;
  onChange?: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

export interface TextArea {
  readonly node: UINode;
  value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  disabled: boolean;
  focus(): void;
  blur(): void;
  select(start: number, end: number): void;
}

const fallbackMeasurer = new MonospaceMeasurer(0.55);
const BLINK_MS = 530;
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/**
 * A multi-line, wrapping text editor drawn on the GPU. Typing, IME, clipboard, undo and
 * word-wise movement come from a hidden native <textarea>; vertical and line-wise movement
 * (Up/Down, Home/End, Page keys) follow this widget's own wrapping, which the hidden field
 * cannot know. Selection is drawn per line; the box scrolls to keep the caret in view.
 */
export function textArea(opts: TextAreaOptions = {}): TextArea {
  const userStyle = opts.style ?? {};
  const textColor = userStyle.color ?? '#e6e9f2';
  const label = text('', { pointerEvents: 'none' });
  const selLayer = view({ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, pointerEvents: 'none' });
  const caret = view({ position: 'absolute', left: 0, top: 0, width: 1.5, height: 16, display: 'none', pointerEvents: 'none', backgroundColor: opts.caretColor ?? textColor });
  const content = view({ pointerEvents: 'none', flexShrink: 0 }, [selLayer, label, caret]);
  const baseStyle: Style = {
    overflow: 'scroll', cursor: 'text', padding: 10, borderRadius: 8, borderWidth: 1,
    borderColor: '#2a3042', backgroundColor: '#10131a', ...userStyle,
  };
  const box = view(baseStyle, [content], { tabIndex: 0, role: 'textbox', label: opts.label ?? opts.placeholder });
  box.acceptsText = true;
  let disabled = false;

  let value = opts.value ?? '';
  let anchor = value.length, focusIdx = value.length;
  let goalX: number | null = null; // remembered x for repeated Up/Down
  /**
   * Caret affinity. Where a long word wraps mid-word, one string offset is both the end of a
   * line and the start of the next; `upstream` shows the caret at the end of the upper line
   * (after End, or clicking past a line's end) instead of the start of the lower one.
   */
  let upstream = false;
  let dragging = false;
  let bridge: TextBridgeLike | null = null;
  let blink: ReturnType<typeof setInterval> | null = null;
  let caretOn = true;

  const host = () => box.root()._host;
  const measurer = (): TextMeasurer => host()?.measurer ?? fallbackMeasurer;
  const font = () => fontOf(label.computed);
  const lh = () => lineHeightOf(label.computed);
  const innerHeight = () => {
    const [pt, , pb] = edges(box.computed.padding);
    return box.layout.height - pt - pb - 2 * (box.computed.borderWidth ?? 0);
  };
  const selStart = () => Math.min(anchor, focusIdx);
  const selEnd = () => Math.max(anchor, focusIdx);
  const run = (s: string) => {
    const m = measurer(), f = font();
    let w = 0;
    for (const ch of Array.from(s)) w += m.advance(ch, f);
    return w;
  };

  // ---- mapping between string offsets and wrapped lines ----

  /** Offset in `value` where each laid-out line starts. */
  const lineStarts = (): number[] => {
    const lines = label.textLines;
    if (value === '' || lines.length === 0) return [0];
    const starts: number[] = [];
    let off = 0;
    for (let i = 0; i < lines.length; i++) {
      starts.push(off);
      off += lines[i].text.length;
      if (i + 1 < lines.length) {
        const c = value[off];
        // A paragraph break consumes '\n'; a wrap consumes the one space it broke at.
        // A long word split mid-word consumes nothing.
        if (c === '\n' || c === ' ') off += 1;
      }
    }
    return starts;
  };
  const lineText = (i: number) => (value === '' ? '' : label.textLines[i]?.text ?? '');
  const lineOf = (idx: number, starts: number[]) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i] > idx) i--;
    return i;
  };
  const lineEnd = (i: number, starts: number[]) => starts[i] + lineText(i).length;
  /** The visual line the caret sits on, honouring affinity at mid-word wraps. */
  const caretLine = (idx: number, starts: number[], up: boolean) => {
    const i = lineOf(idx, starts);
    if (up && i > 0 && starts[i] === idx && lineEnd(i - 1, starts) === idx) return i - 1;
    return i;
  };
  const xOnLine = (idx: number, i: number, starts: number[]) =>
    run(value.slice(starts[i], Math.max(starts[i], Math.min(idx, lineEnd(i, starts)))));
  const xOf = (idx: number, starts: number[]) => xOnLine(idx, lineOf(idx, starts), starts);
  const indexAtLineX = (i: number, x: number, starts: number[]) => {
    const m = measurer(), f = font();
    let pos = 0, idx = starts[i];
    for (const ch of Array.from(lineText(i))) {
      const a = m.advance(ch, f);
      if (x < pos + a / 2) return idx;
      pos += a;
      idx += ch.length;
    }
    return idx;
  };
  /** Index under a point, and whether it is the end of its line (upstream affinity). */
  const indexAtPoint = (x: number, y: number): [number, boolean] => {
    const starts = lineStarts();
    const i = Math.max(0, Math.min(starts.length - 1, Math.floor(y / lh())));
    const idx = indexAtLineX(i, x, starts);
    return [idx, idx === lineEnd(i, starts) && x > 0];
  };

  // ---- drawing ----

  const renderCaret = () => {
    if (!box.focused) {
      caret.setStyle({ display: 'none' });
      for (const r of selLayer.children) if (r.style.display !== 'none') r.setStyle({ display: 'none' });
      return;
    }
    const starts = lineStarts();
    const h = lh();
    const i = caretLine(focusIdx, starts, upstream);
    const cx = value === '' ? 0 : xOnLine(focusIdx, i, starts);
    caret.setStyle({ display: 'flex', height: h, translateX: cx, translateY: i * h, opacity: caretOn ? 1 : 0 });

    // Selection: one rect per line it touches.
    const s = selStart(), e = selEnd();
    let used = 0;
    if (s !== e) {
      const extra = Math.round(h * 0.3); // shows that a line break is selected
      for (let li = lineOf(s, starts); li <= lineOf(e, starts); li++) {
        const ls = starts[li], le = ls + lineText(li).length;
        const a = Math.max(s, ls), b = Math.min(e, le);
        const x0 = a <= le ? run(value.slice(ls, a)) : 0;
        const x1 = run(value.slice(ls, b)) + (e > le && li < starts.length - 1 ? extra : 0);
        if (x1 <= x0) continue;
        let r = selLayer.children[used];
        if (!r) {
          r = view({ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', backgroundColor: opts.selectionColor ?? 'rgba(124,140,255,0.35)' });
          selLayer.appendChild(r);
        }
        r.setStyle({ display: 'flex', translateX: x0, translateY: li * h, width: x1 - x0, height: h });
        used++;
      }
    }
    for (let k = used; k < selLayer.children.length; k++) {
      const r = selLayer.children[k];
      if (r.style.display !== 'none') r.setStyle({ display: 'none' });
    }

    // Keep the caret in view (content coordinates; the box's padding frames the view).
    const top = i * h;
    const innerH = innerHeight();
    if (innerH > 0) {
      if (top < box.scrollY) box.scrollTo(box.scrollX, top);
      else if (top + h > box.scrollY + innerH) box.scrollTo(box.scrollX, top + h - innerH);
    }
  };

  const renderText = () => {
    const empty = value === '';
    label.text = empty ? (opts.placeholder ?? '') : value;
    label.setStyle({ color: empty ? (opts.placeholderColor ?? '#6b7280') : textColor });
  };

  const restartBlink = () => {
    if (!box.focused) return;
    caretOn = true;
    if (blink) clearInterval(blink);
    blink = setInterval(() => {
      caretOn = !caretOn;
      caret.setStyle({ opacity: caretOn ? 1 : 0 });
    }, BLINK_MS);
  };

  const setSel = (a: number, f: number, keepGoal = false, up = false) => {
    anchor = a;
    focusIdx = f;
    upstream = up;
    if (!keepGoal) goalX = null;
    if (box.focused) {
      bridge?.setSelection(a, f);
      restartBlink();
    }
    renderCaret();
  };

  const client: TextBridgeClient = {
    multiline: true,
    maxLength: opts.maxLength,
    caretRect: () => (caret.painted ? { x: caret.abs.x, y: caret.abs.y, h: caret.abs.height } : null),
    get value() { return value; },
    get selectionStart() { return selStart(); },
    get selectionEnd() { return selEnd(); },
    _bridgeSync(v: string, start: number, end: number, direction?: 'forward' | 'backward' | 'none') {
      if (dragging) return;
      // An echo of what we already have (keyup, selectionchange after our own setSelection):
      // keep anchor/focus, the remembered column and the caret affinity.
      if (v === value && start === selStart() && end === selEnd()) return;
      const changed = v !== value;
      value = v;
      if (start === end) { anchor = focusIdx = start; }
      else if (direction === 'backward') { anchor = end; focusIdx = start; }
      else if (direction === 'forward') { anchor = start; focusIdx = end; }
      else if (start !== selStart()) { anchor = end; focusIdx = start; } // no direction: infer
      else { anchor = start; focusIdx = end; }
      goalX = null;
      upstream = false;
      restartBlink();
      if (changed) {
        renderText(); // caret follows once the new text is laid out (see 'layout' below)
        opts.onChange?.(v);
      } else {
        renderCaret();
      }
    },
  };

  // Lines are only known after layout: place the caret and selection then (same frame).
  box.on('layout', () => renderCaret());

  // ---- keyboard: movement that depends on our wrapping ----
  box.on('keydown', (e: UIEvent) => {
    if (e.altKey || e.ctrlKey) return; // word movement etc. stays native
    const starts = lineStarts();
    const line = caretLine(focusIdx, starts, upstream);
    const h = lh();
    const extendFrom = e.shiftKey ? anchor : null;
    let target: number | null = null;
    let keepGoal = false;
    let up = false;
    const vertical = (delta: number) => {
      const x = goalX ?? xOnLine(focusIdx, line, starts);
      goalX = x;
      keepGoal = true;
      const li = line + delta;
      if (li < 0) return 0;
      if (li >= starts.length) return value.length;
      const idx = indexAtLineX(li, x, starts);
      up = idx === lineEnd(li, starts);
      return idx;
    };
    const pageLines = Math.max(1, Math.floor(innerHeight() / h) - 1);
    switch (e.key) {
      case 'ArrowUp': if (e.metaKey) return; target = vertical(-1); break;
      case 'ArrowDown': if (e.metaKey) return; target = vertical(1); break;
      case 'PageUp': target = vertical(-pageLines); break;
      case 'PageDown': target = vertical(pageLines); break;
      case 'Home': target = starts[line]; break;
      case 'End': target = lineEnd(line, starts); up = true; break;
      case 'ArrowLeft': if (!(IS_MAC && e.metaKey)) return; target = starts[line]; break;
      case 'ArrowRight': if (!(IS_MAC && e.metaKey)) return; target = lineEnd(line, starts); up = true; break;
      default: return;
    }
    e.preventDefault();
    setSel(extendFrom ?? target, target, keepGoal, up);
  });

  // ---- pointer ----
  const pointIndex = (e: UIEvent) => {
    const [i, up] = indexAtPoint(e.x - content.abs.x, e.y - content.abs.y);
    pointUp = up;
    return i;
  };
  let pointUp = false;
  const wordAround = (i: number): [number, number] => {
    let s = i, t = i;
    while (s > 0 && !/\s/.test(value[s - 1])) s--;
    while (t < value.length && !/\s/.test(value[t])) t++;
    return [s, t];
  };
  box.on('pointerdown', (e: UIEvent) => {
    if (disabled) return;
    const i = pointIndex(e);
    if (e.detail === 2) {
      const [s, t] = wordAround(i);
      anchor = s; focusIdx = t;
    } else if (e.detail >= 3) {
      const s = value.lastIndexOf('\n', i - 1) + 1;
      const t = value.indexOf('\n', i);
      anchor = s; focusIdx = t < 0 ? value.length : t;
    } else {
      anchor = e.shiftKey ? anchor : i;
      focusIdx = i;
    }
    dragging = e.detail < 2;
    goalX = null;
    upstream = e.detail < 2 && pointUp;
    if (box.focused) setSel(anchor, focusIdx, false, upstream);
  });
  box.on('pointermove', (e: UIEvent) => {
    if (!dragging || !box.pressed) return;
    const i = pointIndex(e);
    if (i !== focusIdx || pointUp !== upstream) setSel(anchor, i, false, pointUp);
  });
  box.on('pointerup', () => { dragging = false; });

  // ---- focus ----
  box.on('focus', () => {
    bridge = host()?.textBridge ?? null;
    bridge?.attach(client);
    bridge?.setSelection(anchor, focusIdx);
    if (opts.focusStyle) box.setStyle(opts.focusStyle);
    restartBlink();
    renderCaret();
    opts.onFocus?.();
  });
  box.on('blur', () => {
    bridge?.detach(client);
    bridge = null;
    if (blink) { clearInterval(blink); blink = null; }
    if (opts.focusStyle) {
      const restore: Record<string, unknown> = {};
      for (const k in opts.focusStyle) restore[k] = (baseStyle as Record<string, unknown>)[k];
      box.setStyle(restore as Partial<Style>);
    }
    dragging = false;
    renderCaret();
    opts.onBlur?.();
  });

  const setDisabled = (d: boolean) => {
    disabled = d;
    box.tabIndex = d ? undefined : 0;
    box.setStyle({ opacity: d ? 0.5 : baseStyle.opacity ?? 1, cursor: d ? 'default' : baseStyle.cursor });
    if (d && box.focused) box.blur();
  };
  if (opts.disabled) setDisabled(true);

  renderText();

  return {
    node: box,
    get disabled() { return disabled; },
    set disabled(d: boolean) { if (d !== disabled) setDisabled(d); },
    get value() { return value; },
    set value(v: string) {
      if (v === value) { renderCaret(); return; } // same text: keep the selection
      value = v;
      anchor = focusIdx = v.length;
      upstream = false;
      if (box.focused) bridge?.setValue(v, v.length, v.length);
      renderText();
      renderCaret(); // provisional; 'layout' re-places it once the new text is laid out
    },
    get selectionStart() { return selStart(); },
    get selectionEnd() { return selEnd(); },
    focus: () => box.focus(),
    blur: () => box.blur(),
    select: (start: number, end: number) => setSel(start, end),
  };
}
