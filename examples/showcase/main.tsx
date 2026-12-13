/** @jsxImportSource ../../src */
// Vellum showcase: the newest features in one window, written in TSX on signals.
//   Gallery     flexWrap + aspectRatio tiles, linear/radial gradients, spring scale + rotate on hover/press
//   Transforms  rotate/scale bound to a signal that ticks from requestAnimationFrame only while on
//   Todos       a keyed <For> list, computed counts, textInput, selectable rows
//   Read me     userSelect: 'text' paragraphs (drag, double/triple-click, Cmd+C)
//   Grid        virtualGrid with 100,000 × 50 cells
// Run: npm run showcase (Electron) · npm run e2e:showcase (checks + screenshots)
import {
  batch, computed, createApp, createRoot, For, keymap, signal, textInput, virtualGrid,
  type App, type FrameStats, type Gradient, type Signal, type Style, type UINode,
} from '../../src/index.js';

const C = {
  bg: '#0a0c11', panel: '#11141c', raised: '#171b26', line: '#222838', text: '#e7eaf3',
  muted: '#8a91a6', dim: '#5d6478', accent: '#7c8cff', violet: '#c084fc',
};
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const BRAND: Gradient = { type: 'linear', angle: 120, from: '#8b9bff', to: '#c084fc' };
const focusRing: Partial<Style> = { shadowColor: 'rgba(124,140,255,0.9)', shadowSpread: 2, shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };
const panel: Style = { backgroundColor: C.panel, borderColor: C.line, borderWidth: 1, borderRadius: 14, padding: 16, gap: 12 };

// ---------------- small components ----------------

function Heading(props: { title: string; hint: string; right?: UINode }): UINode {
  return (
    <view style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 0 }}>
      <view style={{ flexGrow: 1, flexBasis: 0, gap: 3 }}>
        <text style={{ fontSize: 14, fontWeight: 700 }}>{props.title}</text>
        <text style={{ fontSize: 11.5, color: C.muted }}>{props.hint}</text>
      </view>
      {props.right}
    </view>
  );
}

function Button(props: { label: string | (() => string); onClick: () => void; primary?: boolean; name?: string }): UINode {
  const p = !!props.primary;
  return (
    <view
      name={props.name} role="button" label={props.label} tabIndex={0} onClick={props.onClick}
      style={{
        flexDirection: 'row', alignItems: 'center', padding: [6, 12, 6, 12], borderRadius: 8, borderWidth: 1, cursor: 'pointer', flexShrink: 0,
        backgroundColor: p ? C.accent : C.raised, borderColor: p ? 'rgba(255,255,255,0.18)' : C.line, backgroundGradient: p ? BRAND : undefined,
      }}
      hover={p ? { backgroundGradient: { ...BRAND, from: '#a1aeff', to: '#d4a5ff' } } : { backgroundColor: '#1f2433' }}
      active={{ scale: 0.96 }} focus={focusRing}
    >
      <text style={{ fontSize: 12.5, fontWeight: 600, color: p ? '#0b0d12' : C.text, pointerEvents: 'none' }}>{props.label}</text>
    </view>
  );
}

function Stat(props: { label: string; value: () => string; name: string }): UINode {
  return (
    <view style={{ minWidth: 84, padding: [6, 10, 6, 10], gap: 1, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.07)', backgroundColor: 'rgba(8,10,15,0.55)' }}>
      <text style={{ fontSize: 10, fontWeight: 600, color: C.muted }}>{props.label}</text>
      <text name={props.name} style={{ fontFamily: MONO, fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap' }}>{props.value}</text>
    </view>
  );
}

// ---------------- gallery ----------------

interface TileSpec { name: string; kind: string; g: Gradient; ink?: string }
const TILES: TileSpec[] = [
  { name: 'Aurora', kind: 'linear 135°', g: { type: 'linear', angle: 135, from: '#7c8cff', to: '#c084fc' } },
  { name: 'Lagoon', kind: 'radial, off-centre', g: { type: 'radial', from: '#5eead4', to: '#0b3440', center: [0.25, 0.2] } },
  { name: 'Ember', kind: 'linear 45°', g: { type: 'linear', angle: 45, from: '#ea580c', to: '#fde047' }, ink: '#1c1206' },
  { name: 'Orchid', kind: 'radial', g: { type: 'radial', from: '#f0abfc', to: '#3b0764', center: [0.75, 0.25] } },
  { name: 'Tide', kind: 'linear 180°', g: { type: 'linear', angle: 180, from: '#38bdf8', to: '#1e3a8a' } },
  { name: 'Moss', kind: 'linear 90°, stops', g: { type: 'linear', angle: 90, from: '#4ade80', to: '#0f766e', stops: [0.15, 0.85] } },
  { name: 'Dusk', kind: 'linear 0°', g: { type: 'linear', angle: 0, from: '#1e1b4b', to: '#f472b6' } },
  { name: 'Halo', kind: 'radial, centred', g: { type: 'radial', from: '#fef3c7', to: '#b45309', stops: [0, 0.9] }, ink: '#2a1703' },
  { name: 'Glacier', kind: 'linear 300°', g: { type: 'linear', angle: 300, from: '#e0f2fe', to: '#6366f1' }, ink: '#111433' },
];

function Tile(props: { spec: TileSpec; index: number; onPick: (g: Gradient) => void }): UINode {
  const { spec, index } = props;
  const tilt = index % 2 ? -1.5 : 1.5;
  const spring = { spring: { stiffness: 320, damping: 20 } };
  let node!: UINode;
  const settle = () => node.animate(node.hovered ? { scale: 1.06, rotate: tilt, shadowBlur: 26, shadowOffsetY: 12 } : { scale: 1, rotate: 0, shadowBlur: 8, shadowOffsetY: 4 }, spring);
  const ink = spec.ink ?? '#ffffff';
  return (
    <view
      ref={(n) => (node = n)} name={`tile-${index}`} role="button" label={`${spec.name} gradient`}
      onPointerEnter={settle} onPointerLeave={settle} onPointerUp={settle}
      onPointerDown={() => node.animate({ scale: 0.97 }, spring)}
      onClick={() => props.onPick(spec.g)}
      style={{
        width: '31.5%', aspectRatio: 4 / 3, padding: 12, gap: 2, justifyContent: 'end', borderRadius: 12, cursor: 'pointer',
        backgroundGradient: spec.g, shadowColor: 'rgba(0,0,0,0.5)', shadowBlur: 8, shadowOffsetY: 4,
      }}
    >
      <text style={{ fontSize: 14, fontWeight: 700, color: ink, pointerEvents: 'none' }}>{spec.name}</text>
      <text style={{ fontSize: 11, color: ink, opacity: 0.78, pointerEvents: 'none' }}>{spec.kind}</text>
    </view>
  );
}

// ---------------- transforms ----------------

function Spinners(): UINode {
  const running = signal(false);
  const t = signal(0);
  let raf = 0, t0 = 0;
  const loop = (now: number) => { t.set((now - t0) / 1000); raf = requestAnimationFrame(loop); };
  const toggle = () => {
    if (running.peek()) { cancelAnimationFrame(raf); running.set(false); return; }
    t0 = performance.now() - t.peek() * 1000;
    running.set(true);
    raf = requestAnimationFrame(loop);
  };
  const box = (child: UINode, caption: string) => (
    <view style={{ alignItems: 'center', gap: 10, flexGrow: 1, flexBasis: 0 }}>
      <view style={{ width: 72, height: 72, alignItems: 'center', justifyContent: 'center' }}>{child}</view>
      <text style={{ fontSize: 11, color: C.muted }}>{caption}</text>
    </view>
  );
  const node = (
    <view style={{ ...panel, flexGrow: 1, flexBasis: 0 }}>
      <Heading
        title="Transforms" hint="rotate and scale follow a signal; paint-only, so no layout while spinning"
        right={<Button name="spin-toggle" label={() => (running() ? 'Pause' : 'Animate')} onClick={toggle} primary />}
      />
      <view style={{ flexDirection: 'row', alignItems: 'center', flexGrow: 1 }}>
        {box(<view style={{ width: 52, height: 52, borderRadius: 10, backgroundGradient: BRAND, rotate: () => t() * 120 }} />, 'rotate')}
        {box(
          <view style={{ width: 60, height: 60, borderRadius: 30, borderWidth: 3, borderColor: '#2a3150', rotate: () => t() * -220 }}>
            <view style={{ position: 'absolute', left: 23, top: -5, width: 8, height: 8, borderRadius: 4, backgroundColor: '#5eead4', shadowColor: 'rgba(94,234,212,0.8)', shadowBlur: 10 }} />
          </view>,
          'orbit',
        )}
        {box(<view style={{ width: 50, height: 50, borderRadius: 25, backgroundGradient: { type: 'radial', from: '#fde68a', to: '#f97316', center: [0.35, 0.3] }, scale: () => 1 + 0.2 * Math.sin(t() * 4) }} />, 'scale')}
        {box(
          <view style={{ width: 56, height: 56, borderRadius: 8, borderWidth: 2, borderColor: '#7c8cff', alignItems: 'center', justifyContent: 'center', rotate: () => t() * 60 }}>
            <view style={{ width: 26, height: 26, borderRadius: 5, backgroundColor: '#f472b6', rotate: () => t() * -200 }} />
          </view>,
          'nested',
        )}
      </view>
    </view>
  );
  return node;
}

// ---------------- todos ----------------

interface Todo { id: number; title: string; done: Signal<boolean> }

function Todos(): { node: UINode; focus: () => void } {
  let nextId = 1;
  const make = (title: string, done = false): Todo => ({ id: nextId++, title, done: signal(done) });
  const todos = signal<Todo[]>([
    make('Ship the WebGL2 fallback', true), make('Profile a 10k-row scroll'), make('Try flexWrap with aspectRatio'), make('Write the release notes'),
  ]);
  const remaining = computed(() => todos().filter((t) => !t.done()).length);
  const add = () => {
    const v = input.value.trim();
    if (!v) return;
    todos.set((l) => [...l, make(v)]);
    input.value = '';
    stickToEnd = true;
  };
  let stickToEnd = false;
  const input = textInput({
    placeholder: 'What needs doing?  (⌘K)', label: 'New todo', onSubmit: add,
    style: { flexGrow: 1, flexBasis: 0, fontSize: 13, backgroundColor: '#0d1017', borderColor: C.line },
    focusStyle: { borderColor: C.accent },
  });
  input.node.name = 'todo-input';
  const list = (
    <For each={todos} key={(t) => t.id} name="todo-list" style={{ flexGrow: 1, flexBasis: 0, overflow: 'scroll', gap: 6 }}>
      {(todo) => (
        <view style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: [7, 8, 7, 10], borderRadius: 8, flexShrink: 0, backgroundColor: C.raised }} hover={{ backgroundColor: '#1c2130' }}>
          <view
            role="checkbox" label={todo.title} tabIndex={0} focus={focusRing} onClick={() => todo.done.set((d) => !d)}
            style={{
              width: 18, height: 18, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0,
              borderColor: () => (todo.done() ? 'rgba(255,255,255,0.2)' : '#3a4260'),
              backgroundGradient: () => (todo.done() ? BRAND : undefined),
            }}
          >
            <text style={{ fontSize: 11, fontWeight: 800, color: '#0b0d12', opacity: () => (todo.done() ? 1 : 0), pointerEvents: 'none' }}>✓</text>
          </view>
          <text style={{ flexGrow: 1, flexBasis: 0, fontSize: 13, userSelect: 'text', color: () => (todo.done() ? C.dim : C.text) }}>{todo.title}</text>
          <view
            role="button" label={`Remove ${todo.title}`} tabIndex={0} focus={focusRing} onClick={() => todos.set((l) => l.filter((x) => x !== todo))}
            style={{ width: 22, height: 22, borderRadius: 6, alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}
            hover={{ backgroundColor: '#3a1f2a' }}
          >
            <text style={{ fontSize: 15, color: C.muted, pointerEvents: 'none' }}>×</text>
          </view>
        </view>
      )}
    </For>
  );
  // A new row is laid out on the next frame; scroll it into view then.
  list.on('layout', () => { if (stickToEnd) { stickToEnd = false; list.scrollTo(0, list.maxScroll().y); } });
  const node = (
    <view style={{ ...panel, flexGrow: 1, flexBasis: 0 }}>
      <Heading
        title="Todos" hint="keyed <For> rows · computed count"
        right={<text name="todo-count" style={{ fontFamily: MONO, fontSize: 12, color: C.accent }}>{() => `${remaining()} of ${todos().length} left`}</text>}
      />
      <view style={{ flexDirection: 'row', gap: 8, flexShrink: 0 }}>
        {input.node}
        <Button label="Add" onClick={add} primary />
      </view>
      {list}
      <view style={{ flexDirection: 'row', justifyContent: 'end', flexShrink: 0 }}>
        <Button label="Clear done" onClick={() => todos.set((l) => l.filter((t) => !t.done()))} />
      </view>
    </view>
  );
  return { node, focus: () => input.focus() };
}

// ---------------- read me ----------------

const README = [
  'Vellum draws this whole window on one canvas with WebGPU, falling back to WebGL2. There is no DOM per element and no virtual DOM: the JSX in this file builds real nodes once, and signals patch exactly the properties that depend on them.',
  'Paint-only changes such as colours, gradients, translate, scale and rotate skip layout entirely, and an idle window renders zero frames. Select any of this text with the mouse and copy it with Cmd+C.',
];

function ReadMe(app: App): UINode {
  const selected = signal(0);
  const prev = app.selection.onChange;
  app.selection.onChange = () => { prev?.(); selected.set(app.selection.text().length); };
  return (
    <view style={{ ...panel, flexShrink: 0 }}>
      <Heading title="Read me" hint="userSelect: 'text' · drag, double- or triple-click" />
      <text name="readme" style={{ fontSize: 13, lineHeight: 20, color: '#c9cee0', userSelect: 'text' }}>{README[0]}</text>
      <text style={{ fontSize: 13, lineHeight: 20, color: '#c9cee0', userSelect: 'text' }}>{README[1]}</text>
      <text name="selection-info" style={{ fontSize: 11.5, color: C.dim }}>
        {() => (selected() ? `${selected()} characters selected · ⌘C copies` : 'Nothing selected')}
      </text>
    </view>
  );
}

// ---------------- virtual grid ----------------

const ROWS = 100_000, COLS = 50, ROW_H = 30, COL_W = 84;
const colName = (c: number) => (c < 26 ? '' : String.fromCharCode(64 + Math.floor(c / 26))) + String.fromCharCode(65 + (c % 26));

function Grid() {
  const corner = signal('A1');
  const grid = virtualGrid({
    rows: ROWS, columns: COLS, rowHeight: ROW_H, columnWidth: COL_W,
    style: { flexGrow: 1, flexBasis: 0, borderRadius: 10, borderWidth: 1, borderColor: C.line, backgroundColor: '#0d1017' },
    props: { name: 'grid', role: 'grid', label: '100,000 by 50 cells', tabIndex: 0, focus: focusRing },
    createCell: () => (
      <view style={{ justifyContent: 'center', padding: [0, 10, 0, 10] }}>
        <text style={{ fontFamily: MONO, fontSize: 11.5, whiteSpace: 'nowrap', pointerEvents: 'none' }} />
      </view>
    ),
    bindCell: (cell, r, c) => {
      cell.children[0].text = `${colName(c)}${r + 1}`;
      const head = c === 0;
      cell.setStyle({ backgroundColor: head ? '#151a28' : r % 2 ? '#10141d' : undefined, color: head ? C.accent : (r + c) % 7 === 0 ? '#c4b5fd' : '#aab1c4' });
    },
  });
  grid.node.on('scroll', () => corner.set(`${colName(Math.floor(grid.node.scrollX / COL_W))}${Math.floor(grid.node.scrollY / ROW_H) + 1}`));
  const node = (
    <view style={{ ...panel, flexGrow: 1, flexBasis: 0 }}>
      <Heading
        title="Virtual grid" hint={`${ROWS.toLocaleString()} × ${COLS} = ${(ROWS * COLS).toLocaleString()} cells`}
        right={<text name="grid-corner" style={{ minWidth: 72, textAlign: 'right', fontFamily: MONO, fontSize: 12, color: C.accent }}>{corner}</text>}
      />
      {grid.node}
      <view style={{ flexDirection: 'row', gap: 8, justifyContent: 'end', flexShrink: 0 }}>
        <Button label="First cell" onClick={() => grid.scrollToCell(0, 0, 'start')} />
        <Button name="grid-last" label="Last cell" onClick={() => grid.scrollToCell(ROWS - 1, COLS - 1, 'end')} primary />
      </view>
    </view>
  );
  return { node, grid };
}

// ---------------- app ----------------

async function main() {
  const stats = { fps: signal('–'), frame: signal('–'), quads: signal('–'), draws: signal('–') };
  // Showing stats changes text, which renders a frame, which has new stats... Publish at most every
  // 250 ms, and ignore the frame that only redraws the readout, so an idle window stays at 0 frames.
  let publishing = false, lastFrame = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const publish = (s: FrameStats) => {
    // Still rendering: check again later, so the readout ends on 'idle' when frames stop.
    const idle = performance.now() - lastFrame > 200;
    timer = idle ? null : setTimeout(() => publish(s), 250);
    const next = { fps: idle ? 'idle' : s.fps.toFixed(0), frame: `${s.frameMs.toFixed(2)} ms`, quads: s.instances.toLocaleString(), draws: String(s.drawCalls) };
    const keys = Object.keys(next) as (keyof typeof next)[];
    if (keys.every((k) => stats[k].peek() === next[k])) return;
    publishing = true;
    batch(() => { for (const k of keys) stats[k].set(next[k]); });
  };
  const onFrame = (s: FrameStats) => {
    if (publishing) { publishing = false; return; }
    lastFrame = performance.now();
    timer ??= setTimeout(() => publish(s), 250);
  };

  const canvas = document.getElementById('ui') as HTMLCanvasElement;
  const app = await createApp(canvas, {
    background: C.bg, label: 'Vellum showcase', onFrame,
    rootStyle: { padding: 20, gap: 16, color: C.text, fontSize: 13 },
  });

  createRoot(() => {
    const accent = signal<Gradient>(BRAND);
    const todos = Todos();
    const grid = Grid();
    const spinners = Spinners();
    app.root.on('keydown', keymap({ 'Mod+K': () => todos.focus() }));

    const header = (
      <view style={{
        flexDirection: 'row', alignItems: 'center', gap: 14, padding: [12, 14, 12, 16], borderRadius: 14, flexShrink: 0, borderWidth: 1, borderColor: C.line,
        backgroundGradient: { type: 'linear', angle: 90, from: 'rgba(124,140,255,0.18)', to: 'rgba(192,132,252,0.03)' },
      }}>
        <view name="badge" style={{ padding: [6, 12, 6, 12], borderRadius: 8, backgroundGradient: () => accent(), shadowColor: 'rgba(124,140,255,0.45)', shadowBlur: 16, shadowOffsetY: 4 }}>
          <text style={{ fontSize: 13, fontWeight: 800, color: '#0b0d12' }}>VELLUM</text>
        </view>
        <view style={{ flexGrow: 1, flexBasis: 0, gap: 2 }}>
          <text style={{ fontSize: 19, fontWeight: 700 }}>Showcase</text>
          <text style={{ fontSize: 12, color: C.muted }}>One canvas, GPU-drawn, written in TSX with signals. Click a tile to recolour the badge.</text>
        </view>
        <Stat label="FPS" value={stats.fps} name="stat-fps" />
        <Stat label="FRAME" value={stats.frame} name="stat-frame" />
        <Stat label="QUADS" value={stats.quads} name="stat-quads" />
        <Stat label="DRAW CALLS" value={stats.draws} name="stat-draws" />
      </view>
    );

    const gallery = (
      <view style={{ ...panel, flexShrink: 0 }}>
        <Heading title="Gallery" hint="flexWrap + aspectRatio tiles · linear and radial gradients · spring scale on hover" />
        <view name="gallery" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12 }}>
          {TILES.map((spec, i) => <Tile spec={spec} index={i} onPick={(g) => accent.set(g)} />)}
        </view>
      </view>
    );

    app.mount(
      header,
      <view style={{ flexDirection: 'row', gap: 16, flexGrow: 1, flexBasis: 0 }}>
        <view style={{ flexGrow: 3, flexBasis: 0, gap: 16 }}>{gallery}{spinners}</view>
        <view style={{ flexGrow: 2, flexBasis: 0, gap: 16 }}>{todos.node}{ReadMe(app)}</view>
        <view style={{ flexGrow: 2, flexBasis: 0 }}>{grid.node}</view>
      </view>,
    );
    Object.assign(window, { app, showcase: { grid: grid.grid } });
  });
}

main().catch((err) => {
  console.error(err);
  const div = document.createElement('div');
  div.style.cssText = 'color:#f87171;font:14px system-ui;padding:24px;white-space:pre-wrap';
  div.textContent = `Showcase could not start: ${err?.message ?? err}`;
  document.body.replaceChildren(div);
});
