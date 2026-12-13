// A mail-style notes app built only on Vellum's public API (src/index.ts).
// Sidebar: search field + virtualized note list with keyboard navigation.
// Main: editable title (textInput), a multi-line body (textArea), and buttons.

import {
  createApp, keymap, text, textArea, textInput, view, virtualList,
  type App, type TextArea, type TextInput, type UINode, type UIEvent, type Style,
} from '../../src/index.js';

const C = {
  bg: '#0b0d12',
  panel: '#12151d',
  panelHi: '#171b25',
  line: '#232838',
  text: '#e6e9f2',
  muted: '#8a91a6',
  accent: '#7c8cff',
  selected: '#222842',
};

const focusRing: Partial<Style> = { shadowColor: 'rgba(124,140,255,0.9)', shadowSpread: 2, shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };

// ---------------- data (demo only) ----------------

interface Note {
  id: number;
  title: string;
  pinned: boolean;
  /** Body text; generated on first open so 2,000 notes stay cheap to create. */
  body: string | null;
  seed: number;
}

const TOPICS = ['Standup', 'Roadmap', 'Customer call', 'Design review', 'Ideas', 'Reading list', 'Budget', 'Hiring', 'Release notes', 'Retro'];
const WORDS = ['the renderer', 'layout pass', 'glyph atlas', 'focus ring', 'scroll offset', 'draw list', 'batch count', 'spring tuning', 'input bridge', 'clip rect'];

function rand(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function makeNotes(n: number): Note[] {
  return Array.from({ length: n }, (_, i) => {
    const r = rand(i * 7919 + 17);
    const topic = TOPICS[Math.floor(r() * TOPICS.length)];
    const day = 1 + Math.floor(r() * 28);
    return { id: i, title: `${topic} · Dec ${String(day).padStart(2, '0')} · #${i + 1}`, pinned: i % 97 === 0, body: null, seed: i * 7919 + 17 };
  });
}

function bodyOf(note: Note): string {
  if (note.body !== null) return note.body;
  const r = rand(note.seed);
  const lines: string[] = [];
  const count = 200 + Math.floor(r() * 200);
  for (let k = 0; k < count; k++) {
    const w = WORDS[Math.floor(r() * WORDS.length)];
    lines.push(k % 12 === 0 ? `## Section ${Math.floor(k / 12) + 1}` : `${k}. Looked at ${w} and noted the next step.`);
  }
  note.body = lines.join('\n');
  return note.body;
}

// ---------------- helpers ----------------

function button(caption: string, onClick: () => void, primary = false): UINode {
  return view(
    {
      flexDirection: 'row', alignItems: 'center', padding: [8, 14, 8, 14], borderRadius: 8, cursor: 'pointer',
      backgroundColor: primary ? C.accent : C.panelHi, borderColor: primary ? C.accent : C.line, borderWidth: 1,
    },
    [text(caption, { color: primary ? '#0b0d12' : C.text, fontSize: 13, fontWeight: 600, pointerEvents: 'none' })],
    { hover: { backgroundColor: primary ? '#97a3ff' : '#1e2330' }, active: { translateY: 1 }, focus: focusRing, tabIndex: 0, role: 'button', label: caption, onClick },
  );
}

// ---------------- app ----------------

async function main() {
  const canvas = document.getElementById('ui') as HTMLCanvasElement;
  const app: App = await createApp(canvas, { background: C.bg, rootStyle: { flexDirection: 'row' }, label: 'Notes' });

  const notes = makeNotes(2000);
  let query = '';
  let selectedId = 0;
  let visible: Note[] = [];

  const selected = () => notes[selectedId];
  const recompute = () => {
    const q = query.trim().toLowerCase();
    visible = notes
      .filter((n) => !q || n.title.toLowerCase().includes(q))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.id - b.id);
  };
  const metaText = () => `${selected().pinned ? 'PINNED · ' : ''}${(bodyOf(selected()) ? bodyOf(selected()).split('\n').length : 0).toLocaleString()} LINES · NOTE ${selected().id + 1} OF ${notes.length.toLocaleString()}`;

  // ----- main pane -----
  const meta = text('', { color: C.muted, fontSize: 12 });

  const titleField: TextInput = textInput({
    value: selected().title,
    label: 'Note title',
    placeholder: 'Untitled',
    selectOnFocus: true,
    revertOnEscape: true,
    style: { fontSize: 22, fontWeight: 700, color: C.text, backgroundColor: 'transparent', borderColor: 'transparent', padding: [6, 8, 6, 8] },
    focusStyle: { borderColor: C.accent, backgroundColor: '#0e1118' },
    onChange: (v) => {
      selected().title = v;
      sidebarList.refresh();
    },
    onSubmit: () => bodyArea.focus(),
  });

  const bodyArea: TextArea = textArea({
    value: bodyOf(selected()),
    label: 'Note body',
    placeholder: 'Start writing…',
    style: { flexGrow: 1, flexBasis: 0, fontSize: 14, color: C.text, padding: [12, 14, 12, 14], backgroundColor: C.panel, borderColor: C.line, borderWidth: 1, borderRadius: 12 },
    focusStyle: { borderColor: C.accent },
    onChange: (v) => {
      selected().body = v;
      meta.text = metaText();
    },
  });

  const loadSelected = () => {
    titleField.value = selected().title;
    bodyArea.value = bodyOf(selected());
    bodyArea.node.scrollTo(0, 0);
    meta.text = metaText();
  };

  // ----- sidebar -----
  const searchField: TextInput = textInput({
    placeholder: 'Search notes',
    label: 'Search notes',
    style: { fontSize: 13, color: C.text, backgroundColor: '#0e1118', borderColor: C.line },
    focusStyle: { borderColor: C.accent },
    revertOnEscape: true,
    onChange: (q) => {
      query = q;
      recompute();
      sidebarList.setCount(visible.length);
    },
    onSubmit: () => sidebarList.node.focus(),
  });

  const sidebarList = virtualList({
    count: 0,
    rowHeight: 58,
    style: { flexGrow: 1, flexBasis: 0 },
    props: { tabIndex: 0, role: 'list', label: 'Notes', focus: focusRing },
    createRow: () => {
      const row: UINode = view(
        { flexDirection: 'column', justifyContent: 'center', gap: 2, padding: [8, 10, 8, 10], borderRadius: 8, cursor: 'pointer' },
        [
          text('', { color: C.text, fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', pointerEvents: 'none' }),
          text('', { color: C.muted, fontSize: 12, whiteSpace: 'nowrap', pointerEvents: 'none' }),
        ],
        { hover: { backgroundColor: '#1a1f2b' }, role: 'listitem' },
      );
      row.on('click', () => {
        const i = sidebarList.indexOf(row);
        if (i >= 0 && visible[i]) select(visible[i].id);
      });
      return row;
    },
    bindRow: (row, i) => {
      const note = visible[i];
      const [title, preview] = row.children;
      row.setStyle({ backgroundColor: note.id === selectedId ? C.selected : undefined });
      title.text = (note.pinned ? '📌 ' : '') + note.title;
      preview.text = `Note ${note.id + 1} · ${note.pinned ? 'pinned' : 'updated today'}`;
    },
  });

  const select = (id: number) => {
    selectedId = id;
    loadSelected();
    sidebarList.refresh();
    const pos = visible.findIndex((n) => n.id === id);
    if (pos >= 0) sidebarList.scrollToIndex(pos);
    app.invalidate(false);
  };

  // Arrow keys in the list: move the selection; 'nearest' scrolls only as far as needed.
  sidebarList.node.on('keydown', (e: UIEvent) => {
    if (e.target !== sidebarList.node) return;
    const pos = visible.findIndex((n) => n.id === selectedId);
    const last = visible.length - 1;
    let next = -1;
    if (e.key === 'ArrowDown') next = Math.min(last, (pos < 0 ? -1 : pos) + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, (pos < 0 ? 1 : pos) - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    else if (e.key === 'Enter') { titleField.focus(); e.preventDefault(); return; }
    if (next >= 0 && visible[next]) { select(visible[next].id); e.preventDefault(); }
  });

  // ----- actions -----
  const newNote = () => {
    const id = notes.length;
    notes.push({ id, title: 'Untitled', pinned: false, body: '', seed: id * 31 + 5 });
    query = '';
    searchField.value = '';
    recompute();
    sidebarList.setCount(visible.length);
    select(id);
    titleField.focus();
  };

  const togglePin = () => {
    selected().pinned = !selected().pinned;
    recompute();
    sidebarList.setCount(visible.length);
    sidebarList.refresh();
    meta.text = metaText();
    app.invalidate(false);
  };

  const deleteNote = () => {
    const idx = notes.findIndex((n) => n.id === selectedId);
    if (idx < 0) return;
    notes.splice(idx, 1);
    notes.forEach((n, i) => { n.id = i; });
    if (notes.length === 0) { newNote(); return; }
    recompute();
    sidebarList.setCount(visible.length);
    select(Math.min(idx, notes.length - 1));
  };

  const buttons = view({ flexDirection: 'row', gap: 8 }, [
    button('New note', newNote, true),
    button('Pin', togglePin),
    button('Delete', deleteNote),
  ]);

  // Cmd/Ctrl+N anywhere starts a new note. Handled at the root, so it bubbles from any focused node.
  app.root.on('keydown', keymap({ 'Mod+N': () => newNote() }));

  // ----- layout -----
  const sidebar = view({ width: 300, backgroundColor: C.panel, borderColor: C.line, borderWidth: 1, padding: 12, gap: 10 }, [
    text('Notes', { color: C.text, fontSize: 18, fontWeight: 700, padding: [2, 4, 2, 4] }),
    searchField.node,
    sidebarList.node,
    text('↑ ↓ move · Enter edits title · ⌘N new', { color: C.muted, fontSize: 11, padding: [4, 4, 0, 4] }),
  ]);

  const main = view({ flexGrow: 1, flexBasis: 0, padding: 24, gap: 14 }, [
    view({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 }, [
      view({ flexGrow: 1, flexBasis: 0 }, [titleField.node]),
      buttons,
    ]),
    meta,
    bodyArea.node,
  ]);

  app.mount(sidebar, main);

  recompute();
  sidebarList.setCount(visible.length);
  loadSelected();
  sidebarList.refresh();

  (window as unknown as { notes: App }).notes = app;
}

main().catch((err) => {
  console.error(err);
  const div = document.createElement('div');
  div.style.cssText = 'color:#f87171;font:14px system-ui;padding:24px;white-space:pre-wrap';
  div.textContent = `Notes could not start: ${err?.message ?? err}`;
  document.body.replaceChildren(div);
});
