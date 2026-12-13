import type { TextBridgeClient, TextBridgeLike } from '../core/node.js';

type Field = HTMLInputElement | HTMLTextAreaElement;

/**
 * Hidden native text fields that do the hard parts of text editing for GPU-drawn text fields:
 * key handling, IME composition (CJK, emoji pickers, dictation), clipboard, undo, and keyboard
 * selection. Single-line clients get an <input>, multi-line clients a <textarea>. The focused
 * Vellum field mirrors the value and selection and draws them; the native field follows the
 * caret so IME candidate windows open in the right place.
 */
export class TextBridge implements TextBridgeLike {
  private input: HTMLInputElement;
  private area: HTMLTextAreaElement;
  private current: Field;
  private client: TextBridgeClient | null = null;
  private cleanup: (() => void)[] = [];

  constructor(private canvas: HTMLCanvasElement) {
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.area = document.createElement('textarea');
    for (const el of [this.input, this.area]) {
      el.setAttribute('autocomplete', 'off');
      el.setAttribute('autocorrect', 'off');
      el.setAttribute('spellcheck', 'false');
      el.setAttribute('aria-hidden', 'true');
      el.tabIndex = -1;
      Object.assign(el.style, {
        position: 'fixed', left: '0px', top: '0px', width: '2px', height: '16px',
        opacity: '0', border: '0', padding: '0', margin: '0', outline: 'none', resize: 'none',
        fontSize: '16px', caretColor: 'transparent', color: 'transparent', background: 'transparent',
        pointerEvents: 'none', zIndex: '-1', overflow: 'hidden',
      } satisfies Partial<CSSStyleDeclaration>);
      document.body.appendChild(el);
    }
    this.current = this.input;

    const sync = () => {
      const el = this.current;
      if (!this.client) return;
      this.client._bridgeSync(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, el.selectionDirection ?? 'none');
    };
    const later = () => setTimeout(sync, 0);
    const on = (target: EventTarget, type: string, fn: EventListener) => {
      target.addEventListener(type, fn);
      this.cleanup.push(() => target.removeEventListener(type, fn));
    };
    for (const el of [this.input, this.area]) {
      on(el, 'input', sync);
      on(el, 'select', sync);
      on(el, 'keyup', sync);
      on(el, 'keydown', later);
      on(el, 'compositionend', sync);
    }
    on(document, 'selectionchange', () => { if (document.activeElement === this.current) sync(); });
    // Coming back to the window: give the field its native focus back.
    on(window, 'focus', () => { if (this.client) this.current.focus({ preventScroll: true }); });
  }

  /** The native field in use (the one holding DOM focus while a Vellum text field is focused). */
  get el(): Field {
    return this.current;
  }

  /** Whether a DOM element is one of the bridge's fields. */
  owns(el: Element | null): boolean {
    return el === this.input || el === this.area;
  }

  get active(): boolean {
    return this.client !== null;
  }

  attach(client: TextBridgeClient): void {
    this.client = client;
    this.current = client.multiline ? this.area : this.input;
    if (!client.multiline) this.input.type = client.password ? 'password' : 'text';
    if (client.maxLength !== undefined && client.maxLength >= 0) this.current.maxLength = client.maxLength;
    else this.current.removeAttribute('maxlength');
    this.current.value = client.value;
    this.current.setSelectionRange(client.selectionStart, client.selectionEnd);
    this.current.focus({ preventScroll: true });
  }

  detach(client: TextBridgeClient): void {
    if (this.client !== client) return;
    this.client = null;
    this.current.blur();
  }

  setSelection(anchor: number, focus: number): void {
    const start = Math.min(anchor, focus), end = Math.max(anchor, focus);
    this.current.setSelectionRange(start, end, focus < anchor ? 'backward' : 'forward');
  }

  setValue(value: string, start: number, end: number): void {
    this.current.value = value;
    this.current.setSelectionRange(start, end);
  }

  /** Called by the App after each paint: follow the caret wherever it moved (typing, scrolling). */
  afterPaint(): void {
    const r = this.client?.caretRect?.();
    if (r) this.setCaretRect(r.x, r.y, r.h);
  }

  setCaretRect(x: number, y: number, h: number): void {
    const r = this.canvas.getBoundingClientRect();
    const st = this.current.style;
    st.left = `${r.left + x}px`;
    st.top = `${r.top + y}px`;
    st.height = `${Math.max(1, h)}px`;
  }

  destroy(): void {
    for (const fn of this.cleanup) fn();
    this.input.remove();
    this.area.remove();
  }
}
