# Vellum

**GPU-rendered UI for Electron.** Vellum draws your whole interface on one `<canvas>` with WebGPU (falling back to WebGL2): flexbox layout, text, rounded corners, borders, shadows, images, scrolling, animation, keyboard focus and screen-reader support, in about 29 KB gzipped (a whole app, measured) with zero runtime dependencies.

It is for the parts of an Electron app where the DOM gets in the way: dashboards that animate hundreds of things at once, huge lists, live data, anything where you want every frame to cost a millisecond or two.

![The Vellum showcase: a gradient gallery, rotating shapes, a reactive todo list, selectable text and a 5-million-cell grid, all drawn on one canvas in one draw call](docs/showcase.png)

<sub>`examples/showcase`: TSX with signals, flex-wrap and aspect-ratio tiles, linear and radial gradients, spring scale and rotate, text selection, and a 100,000 × 50 virtual grid. One canvas, one draw call, 0 frames while idle.</sub>

```ts
import { createApp, view, text } from 'vellum-ui';

const app = await createApp(document.querySelector('canvas')!);
app.mount(
  view({ padding: 24, gap: 12, backgroundColor: '#12151d', borderRadius: 12 }, [
    text('Hello from the GPU', { color: '#fff', fontSize: 28 }),
  ]),
);
```

- **Fast:** one draw call for most screens. Each frame only touches what changed and what is on screen. When nothing moves, it renders nothing (0 frames, 0 CPU).
- **Light:** about 29 KB gzipped for a whole app, no dependencies, and an idle app costs nothing.
- **Smooth:** animations of position, opacity and colour skip layout entirely (about 0.2–0.3 ms of CPU per frame). Springs and tweens are built in.
- **Expressive:** GPU scale and rotate on any subtree, linear and radial gradients, flexbox with wrapping, gaps and aspect ratio, and selectable, copyable text. Transforms and gradients still batch into the same single draw call.
- **Two ways to write UI:** build and mutate nodes directly, or write **TSX with fine-grained signals** (Solid-style: components run once and only the bound values update, with no virtual DOM).
- **Scales:** `virtualList` for 100k+ rows, `virtualGrid` for a billion cells, and about 1 KB of JS heap per node when you don't virtualize.
- **Real app plumbing:** hit testing, hover/press/focus styles, Tab order and focus rings, keyboard shortcuts, wheel and scrollbar scrolling, native IME/clipboard/undo text fields (including password fields), and **overlays**: popovers, modal dialogs with focus trapping, tooltips and keyboard-driven context menus. An invisible DOM mirror lets screen readers see named buttons, text and fields. A built-in **inspector** (Cmd/Ctrl+Shift+I) shows the box model, computed styles and a frame-time HUD.
- **Tested:** about 200 unit tests, including randomized checks that incremental layout, culling, transforms and reactivity all match a from-scratch build. End-to-end suites drive real Electron windows with OS input on both backends.

---

## Performance: Vellum vs plain DOM

Measured in Electron 45 (Chromium 156) on an Apple M5 Max, macOS, 75 Hz display, WebGPU backend. The benchmark is a separate suite (`npm run bench`). Both sides render the same scene pixel for pixel (screenshots are diffed). Every run is a fresh Electron process. Figures are medians of 3 runs, and frame rates were cross-checked against frames the GPU process actually drew. Raw data and screenshots are in [`bench/results/`](bench/results).

Two scenes:
- **tiles2k:** 2,000 rounded, bordered, shadowed cards that all move every frame.
- **list10k:** a 10,000-row scroll view with 7 nodes per row (70k nodes, not virtualized), scrolled every frame.

**Animating many things (tiles2k)**

| | DOM (`will-change`) | DOM (no `will-change`) | **Vellum** |
|---|--:|--:|--:|
| Max frame rate, uncapped | 10.0 fps | 158 fps | **745 fps** |
| At 75 Hz: CPU per frame (renderer + GPU process) | 281 ms (can't hold 75 fps: 9.2 fps) | 10.1 ms | **2.95 ms** |
| At 75 Hz: renderer main thread per frame | 111 ms | 6.3 ms | **1.75 ms** |
| At 75 Hz: frames over 16.7 ms | 36 of 36 | 0 | **0** |

At equal frame rate, Vellum uses about **3.4× less CPU** than the best DOM version and holds 75 fps where the `will-change` version manages 9.

**Scrolling a huge non-virtualized list (list10k)**

| | DOM | **Vellum** |
|---|--:|--:|
| Max frame rate, uncapped | **2,696 fps** | 1,648 fps |
| At 75 Hz: CPU per frame | **2.0 ms** | 2.5 ms |
| At 75 Hz: renderer main thread per frame | 1.45 ms | **1.26 ms** |
| At 75 Hz: frames over 16.7 ms | 0 | 0 |
| DOM nodes in the page | 110,020 | **30** |

Both are smooth at 75 Hz with headroom of 20× or more. Vellum culls everything offscreen, so scrolling costs about 0.5 ms of JS per frame no matter how long the list is.

**Startup and memory (list10k content, paced)**

| | DOM | Vellum |
|---|--:|--:|
| First frame, from script start | **159 ms** | 178 ms |
| Renderer process footprint | 119 MB | **82 MB** |
| Renderer working set | 207 MB | **172 MB** |
| GPU process footprint | **297 MB** | 306 MB |
| JS heap after GC | **0.9 MB** | 45 MB |

The DOM keeps its 110k nodes in C++ (outside the JS heap); Vellum keeps its nodes as JS objects, about 1 KB each. Counting the whole renderer process, the **Vellum page uses 31% less memory**.

**Idle:** Vellum renders **0 frames** while nothing changes (asserted by the e2e suite).

<sub>v0.2 vs v0.1 on the same machine: list10k uncapped 1,502 → 1,648 fps; JS heap 66.9 → 45.0 MB; renderer footprint 110 → 82 MB; startup gap to DOM 28 → 18 ms. The draw-list instance grew from 112 to 144 bytes to carry transforms, at no measurable frame cost.</sub>

**Where DOM still wins, honestly:**
- **Scrolling a giant non-virtualized list:** Chromium's compositor scrolls DOM about 1.6× faster at the uncapped limit and with about 20% less total CPU at 75 Hz. Both stay far under the frame budget. For thousands of rows, use Vellum's `virtualList` or `virtualGrid` (they keep only on-screen items alive).
- **Startup:** about 18 ms slower to the first frame for 70k nodes, because Vellum builds and lays out its own tree in JS.
- **GPU process memory with WebGPU** is a little higher (306 vs 297 MB at startup, up to 380 MB while scrolling uncapped).
- **Text-heavy static content:** rich inline text, bidirectional and complex-script shaping, find-in-page and native form controls are DOM features Vellum doesn't replicate.

Rule of thumb: use Vellum where things **move** (animation, live data, large virtualized lists, canvases full of widgets). Keep plain DOM for static, text-heavy content like documents, forms and settings pages. Both can live in the same window.

---

## Install

Vellum needs **Electron 30+** (or any Chromium-based page with WebGPU or WebGL2) and a bundler that understands ES modules, such as [Vite](https://vite.dev). The renderer code is ES modules; the main-process helpers (`vellum-ui/electron`) load with either `import` or `require()`, so a CommonJS main process works too.

**From the prebuilt release (fastest, nothing to compile):**

```sh
npm install https://github.com/splashxmoon/vellum-ui/releases/download/v0.2.1/vellum-ui-0.2.1.tgz
```

**From source** (to hack on Vellum or run the demos):

```sh
git clone https://github.com/splashxmoon/vellum-ui.git
cd vellum-ui
npm install
npm run electron     # builds, then opens the demo app
npm run build        # dist/ (to link into your app: npm install ../vellum-ui)
```

---

## Quick start: a new Electron app in 5 files

```sh
mkdir my-app && cd my-app
npm init -y
npm install https://github.com/splashxmoon/vellum-ui/releases/download/v0.2.1/vellum-ui-0.2.1.tgz
npm install -D electron vite typescript
```

**`package.json`** (set these fields; `npm init -y` writes `"type": "commonjs"`, so change it to `"module"`):

```json
{
  "type": "module",
  "main": "electron/main.mjs",
  "scripts": {
    "dev": "vite",
    "build": "vite build --base ./",
    "start": "vite build --base ./ && electron ."
  }
}
```

**`electron/main.mjs`**, the main process:

```js
import { app, BrowserWindow } from 'electron';
import { enableGpuAcceleration, gpuWindowOptions, showWhenReady } from 'vellum-ui/electron';

enableGpuAcceleration(app); // before app is ready

app.whenReady().then(() => {
  const win = new BrowserWindow(gpuWindowOptions({ width: 1100, height: 760 }));
  showWhenReady(win);
  if (process.env.VITE_DEV_URL) win.loadURL(process.env.VITE_DEV_URL);
  else win.loadFile('dist/index.html');
});
app.on('window-all-closed', () => app.quit());
```

**`index.html`**, a full-window canvas:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'" />
    <title>My Vellum app</title>
    <style>
      html, body { margin: 0; height: 100%; background: #0b0d12; overflow: hidden; }
      #ui { display: block; width: 100vw; height: 100vh; touch-action: none; }
    </style>
  </head>
  <body>
    <canvas id="ui"></canvas>
    <script type="module" src="./src/main.ts"></script>
  </body>
</html>
```

**`tsconfig.json`**, for type checking (Vite itself only strips types):

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "jsxImportSource": "vellum-ui"
  },
  "include": ["src"]
}
```

The last two lines are only needed for TSX (see [Reactivity and JSX](#reactivity-and-jsx-optional)). Check types with `npx tsc`.

**`src/main.ts`**, the UI:

```ts
import { createApp, text, view, virtualList } from 'vellum-ui';

async function main() {
  const canvas = document.getElementById('ui') as HTMLCanvasElement;
  const app = await createApp(canvas, { background: '#0b0d12', rootStyle: { padding: 24, gap: 16 } });

  let clicks = 0;
  const label = text('Clicked 0 times', { color: '#e6e9f2', fontSize: 16 });
  const button = view(
    { padding: [10, 16, 10, 16], borderRadius: 8, backgroundColor: '#7c8cff', alignSelf: 'start', cursor: 'pointer' },
    [text('Click me', { color: '#fff', fontWeight: 'bold' })],
    {
      role: 'button', tabIndex: 0,
      hover: { backgroundColor: '#95a2ff' },
      onClick: () => {
        label.text = `Clicked ${++clicks} times`;
        button.animate({ translateY: -4 }, { spring: true }).then(() => button.animate({ translateY: 0 }, { spring: true }));
      },
    },
  );

  // 100,000 rows, only the visible ones exist.
  const rows = virtualList({
    count: 100_000,
    rowHeight: 28,
    style: { flexGrow: 1, flexBasis: 0, backgroundColor: '#12151d', borderRadius: 8 },
    createRow: () => view({ flexDirection: 'row', alignItems: 'center', padding: [0, 12, 0, 12] }, [text('', { color: '#8a91a6' })]),
    bindRow: (row, i) => { row.children[0].text = `Row ${i + 1}`; },
  });

  app.mount(
    text('Hello from the GPU', { color: '#e6e9f2', fontSize: 28, fontWeight: 'bold' }),
    view({ flexDirection: 'row', alignItems: 'center', gap: 16 }, [button, label]),
    rows.node,
  );
}

main();
```

Run it:

```sh
npm start
```

For live reload while you work, run `npm run dev` in one terminal and `VITE_DEV_URL=http://localhost:5173 npx electron .` in another.

Images and other static files go in Vite's `public/` folder (`public/logo.png` is `image('logo.png')`).

> [!NOTE]
> Vellum must be loaded **once** per page. If you see the console warning "two copies of vellum-ui are loaded", your bundler is serving two copies (Vite can do this when it discovers `vellum-ui/jsx-runtime` after startup, as can `npm link`). Add `optimizeDeps: { include: ['vellum-ui', 'vellum-ui/jsx-runtime'] }` and `resolve: { dedupe: ['vellum-ui'] }` to `vite.config.ts`.

---

## Guide

### Nodes

Everything is a tree of three node kinds, made with factory functions:

| Factory | Makes |
|---|---|
| `view(style?, children?, props?)` | a box (layout container, background, border, shadow) |
| `text(content, style?, props?)` | a text run that wraps to its width |
| `image(srcOrBitmap, style?, props?)` | an image (URL string, `ImageBitmap` or canvas) |

`props` holds `{ name, hover, active, focus, tabIndex, role, label, onClick, onKeyDown, onPointerDown, onPointerUp, onPointerMove, onPointerEnter, onPointerLeave }`. Any event can also be handled with `node.on(type, fn)`.

Nodes are retained: keep references and mutate them. Vellum redraws only on change.

```ts
label.text = 'Saved';                        // relayouts just what is needed
card.setStyle({ backgroundColor: '#223' });  // paint-only: no layout
list.appendChild(row); row.remove(); list.setChildren([...]);
```

### Styles

`Style` is a typed, CSS-like object. Lengths are numbers in CSS pixels, `'50%'` or `'auto'`.

- **Layout** (flexbox; the default direction is `column`): `display`, `position` (`'absolute'` with `left/top/right/bottom`), `width`/`height` and their min/max, `aspectRatio`, `flexDirection`, `flexWrap` (`'nowrap' | 'wrap' | 'wrap-reverse'`), `justifyContent`, `alignItems`, `alignSelf`, `alignContent`, `flexGrow`, `flexShrink`, `flexBasis`, `gap`/`rowGap`/`columnGap`, `padding`, `margin`, `overflow` (`'visible' | 'hidden' | 'scroll'`).
- **Paint**: `backgroundColor`, `backgroundGradient`, `borderColor`, `borderWidth`, `borderRadius` (one value or four), `opacity`, `shadowColor`/`shadowBlur`/`shadowSpread`/`shadowOffsetX`/`shadowOffsetY`.
- **Transforms** (visual only, like CSS `transform`): `translateX`/`translateY`, `scale`/`scaleX`/`scaleY`, `rotate` (degrees), `transformOrigin` (default `['50%', '50%']`).
- **Text** (inherited by children): `color`, `fontSize`, `fontFamily`, `fontWeight`, `lineHeight`, `textAlign`, `whiteSpace` (`'wrap' | 'nowrap'`), `userSelect` (`'text'` makes it selectable).
- **Other**: `scrollbarColor`, `scrollbarWidth`, `cursor`, `pointerEvents`.

Changing a paint key (colours, gradients, opacity, transforms, shadow) never runs layout. Changing a layout key relayouts only the dirty path.

### Transforms and gradients

```ts
card.on('pointerenter', () => card.animate({ scale: 1.04, rotate: -1 }, { spring: true }));
const badge = view({ padding: 12, borderRadius: 10,
  backgroundGradient: { type: 'linear', angle: 135, from: '#8b9bff', to: '#c084fc' } });
const glow = view({ width: 200, height: 200, borderRadius: 100,
  backgroundGradient: { type: 'radial', from: 'rgba(124,140,255,.8)', to: 'transparent', stops: [0, 0.7] } });
```

Transforms apply to the node and everything inside it. They compose down the tree, are hit-tested exactly (a rotated button is clickable where it is drawn), and never relayout. The shader keeps edges exact under rotation. Gradients have two stops, interpolate in premultiplied colour like CSS, and paint over `backgroundColor`, under the border. A box clipped by `overflow` under a rotation clips to its screen-aligned bounds.

### Wrapping and aspect ratio

```ts
// A wrapping gallery of square tiles
view({ flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  photos.map((p) => image(p, { width: 160, aspectRatio: 1, borderRadius: 8 })));
// Equal columns that stay 16:9
view({ flexDirection: 'row', gap: 8 }, [1, 2, 3].map(() => view({ flexGrow: 1, flexBasis: 0, aspectRatio: 16 / 9 })));
```

An auto-height column wraps only when it has a `maxHeight`. When wrapped lines overflow, `alignContent` starts them at the top or left.

### Selectable text

```ts
view({ userSelect: 'text' }, [text(article)]); // drag, double-click a word, triple-click a paragraph, Cmd/Ctrl+C
app.selection.text(); app.selection.clear(); app.selection.selectNode(node);
```

A selection can span many text nodes in reading order. Copy works with the keyboard and the native Edit > Copy menu. `createApp(canvas, { selectionColor })` sets the highlight.

### Events

```ts
node.on('click', (e) => { ... });          // pointerdown/up/move/enter/leave, click, wheel,
node.on('keydown', (e) => { ... });        // keydown/keyup, focus, blur, scroll, resize, layout
root.on('keydown', keymap({ 'Mod+N': newNote, 'Escape': close })); // Mod = Cmd on macOS, Ctrl elsewhere
```

Events bubble from the target to the root (`e.stopPropagation()`, `e.preventDefault()`). A click fires on the common ancestor of press and release (primary button only), and `e.detail` counts double and triple clicks.

### Animation

```ts
await node.animate({ translateY: -8, opacity: 0.6 }, { duration: 200, easing: 'easeOutCubic' });
await node.animate({ backgroundColor: '#7c8cff' }, { spring: { stiffness: 300, damping: 20 } });
```

Numbers and colours interpolate. Animating paint-only keys costs no layout.

### Reactivity and JSX (optional)

Prefer declarative UI? Vellum has a fine-grained reactive layer (Solid-style). Components run **once**, and anything that changes is passed as a **function** and kept in sync by an effect. There is no virtual DOM and nothing re-renders.

```jsonc
// tsconfig.json
{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "vellum-ui" } }
```

```tsx
import { createApp, createRoot, signal, computed, For, Show } from 'vellum-ui';

function Counter() {
  const count = signal(0);                          // read: count(), write: count.set(v | (prev) => v)
  const even = computed(() => count() % 2 === 0);
  return (
    <view style={{ gap: 8, padding: 12, borderRadius: 10, backgroundColor: () => (even() ? '#1d2540' : '#2a1d33') }}>
      <text style={{ color: '#fff', userSelect: 'text' }}>Count: {count}</text>
      <view role="button" label="Add" tabIndex={0} onClick={() => count.set((c) => c + 1)}
            style={{ padding: 8, borderRadius: 8, backgroundColor: '#7c8cff' }} active={{ scale: 0.96 }}>
        <text>Add</text>
      </view>
      <Show when={even}>{() => <text>even!</text>}</Show>
    </view>
  );
}

const todos = signal([{ id: 1, title: 'Ship it' }]);
async function main() {
  const app = await createApp(document.getElementById('ui') as HTMLCanvasElement);
  createRoot(() => app.mount(
    <view style={{ gap: 12, padding: 16 }}>
      <Counter />
      <For each={todos} key={(t) => t.id} style={{ gap: 4 }}>
        {(t, i) => <text>{() => `${i() + 1}. ${t.title}`}</text>}
      </For>
    </view>,
  ));
}
main();
```

- **Primitives:** `signal`, `computed`, `effect(fn) → dispose`, `onCleanup`, `batch`, `untrack`, `createRoot((dispose) => …)`.
- **Elements:** `<view>`, `<text>`, `<image src>`. A `style` value can be a function, or the whole `style` can be one. Also `hover`/`active`/`focus`, `role`, `label`, `tabIndex`, `onClick`/`onKeyDown`/…, and `ref={(node) => …}`.
- **Control flow:** `For` (keyed: rows are reused and moved, never rebuilt), `Index`, `Show`. Each renders into a wrapper `view` that you can style.
- **Without JSX:** `bindText(node, () => s)`, `bindStyle(node, () => ({ … }))`, `bindProp(node, 'label', () => …)`.

### Scrolling and long lists

Any `overflow: 'scroll'` view scrolls with the wheel, the keyboard (arrows, PageUp/PageDown, Home/End) and a draggable overlay scrollbar. Nested scrollers chain. Offscreen content is culled cheaply, so a plain scroll view of thousands of rows stays fast. For very long lists, `virtualList` keeps only the visible rows alive:

```ts
const list = virtualList({ count, rowHeight: 28, createRow, bindRow, style: { flexGrow: 1 } });
list.scrollToIndex(500, 'center'); list.setCount(n); list.refreshIndex(i);
```

For spreadsheets, logs and data explorers, `virtualGrid` recycles cells along both axes. Its memory follows the viewport, not the data: a million rows by a thousand columns creates about 250 cells.

```ts
const grid = virtualGrid({
  rows: 1_000_000, columns: 1_000, rowHeight: 28, columnWidth: 120, style: { flexGrow: 1, flexBasis: 0 },
  createCell: () => view({ padding: [0, 8, 0, 8], justifyContent: 'center' }, [text('')]),
  bindCell: (cell, r, c) => { cell.children[0].text = `R${r}C${c}`; },
});
grid.scrollToCell(999_999, 999); grid.refreshCell(r, c); grid.positionOf(eventTarget); // { row, column }
```

### Text input

`textInput()` (single line) and `textArea()` (multi-line, wrapping) are drawn by Vellum but backed by a hidden native `<input>`/`<textarea>`. IME composition, the clipboard, undo/redo, spell-check menus and OS shortcuts all just work.

```ts
const search = textInput({ placeholder: 'Search…', label: 'Search', onChange: (v) => filter(v) });
const pass = textInput({ type: 'password', label: 'Password', maxLength: 64, onSubmit: login });
const notes = textArea({ value: '', style: { flexGrow: 1 }, onChange: save, onBlur: flush });
search.disabled = true; // dimmed, skipped by Tab, can't be edited
```

Both take `value`, `placeholder`, `label`, `style`, `focusStyle`, `maxLength`, `disabled`, `onChange`, `onFocus` and `onBlur`. `textInput` adds `type: 'password'` (bullets, the OS's secure input, no copy), `selectOnFocus`, `revertOnEscape` and `onSubmit`.

### Overlays: popovers, dialogs, menus and tooltips

Overlays are drawn above everything else on the same canvas, in the same draw call. They stack (the newest is on top), close on Escape and on a press outside, and give focus back to where it was when they close.

```ts
import { openOverlay, menu, contextMenu, tooltip } from 'vellum-ui';

// A popover under a button (flips above it when there is no room below).
const pop = openOverlay(app.root, view({ padding: 12, backgroundColor: '#161a24', borderRadius: 8 }, [text('Hi')]), { anchor: button });
pop.close();

// A modal dialog: dimmed backdrop, Tab stays inside, first field focused, role 'dialog'.
const dialog = openOverlay(app.root, confirmBox, { modal: true, label: 'Delete note?' });

// Menus: Up/Down/Home/End, Enter to choose, Escape to close.
menu(app.root, [{ label: 'Rename', onSelect: rename }, 'separator', { label: 'Delete', shortcut: '⌫', onSelect: del }], { anchor: moreButton });
contextMenu(row, (e) => [{ label: 'Copy', onSelect: copy }, { label: 'Paste', disabled: !canPaste, onSelect: paste }]); // right-click or Shift+F10

tooltip(saveButton, 'Save (⌘S)'); // after 500 ms of hover
```

`app.mount()` keeps open overlays on top of the new UI.

### Focus, keyboard and accessibility

Give a node `tabIndex: 0` to put it in the Tab order. A `focus` style shows only for keyboard focus, like `:focus-visible`; a shadow with spread and no blur makes a crisp ring. Enter and Space activate buttons.

Nodes with a `role` (`'button'`, `'tab'`, `'textbox'`, `'list'`, …) or a `label` are mirrored into an invisible DOM layer, so VoiceOver, NVDA and Narrator can read them and click them. Only on-screen nodes are mirrored: a 100,000-row list stays at about 70 elements.

### Devtools inspector

```ts
import { attachInspector } from 'vellum-ui';
attachInspector(app); // Cmd/Ctrl+Shift+I
```

The inspector highlights margin, padding and content boxes under the pointer, and click pins a node. A side panel shows the node's kind, label, layout rect, computed style and path. A HUD graphs the last 120 frames with fps, frame, layout and instance counts. It is drawn by Vellum itself and costs nothing while closed.

### Electron helpers (`vellum-ui/electron`)

| Helper | What it does |
|---|---|
| `enableGpuAcceleration(app, opts?)` | Chromium switches for GPU rasterization, zero-copy and the discrete GPU (plus WebGPU/Vulkan on Linux). Call before `app.whenReady()`. |
| `gpuWindowOptions(overrides?)` | Secure `BrowserWindow` defaults (sandbox, context isolation, no Node) and a dark backdrop, so the first frame doesn't flash white. |
| `showWhenReady(win)` | Shows the window when its first frame is ready. |
| `logGpuStatus(app)` | Logs whether WebGPU and GPU compositing are really on. |

### App API

```ts
const app = await createApp(canvas, {
  backend: 'auto',          // 'webgpu' | 'webgl2'
  background: '#0b0d12',
  rootStyle: { flexDirection: 'row' },
  onFrame: (stats) => {},   // after each rendered frame
  accessibility: true,
  label: 'My app',
});
app.mount(...nodes);   app.root;   app.backend;   app.stats;   // { fps, frameMs, layoutMs, instances, drawCalls, didLayout, ... }
app.requestFrame();    app.setBackground(c);   app.destroy();
```

The full typed API is exported from `vellum-ui`: the installed package's types are in `node_modules/vellum-ui/dist/index.d.ts`, and the source is [`src/index.ts`](src/index.ts).

---

## How it works

```mermaid
flowchart LR
  A[Node tree<br/>view / text / image] -->|setStyle, text, events| B[Style resolve<br/>dirty subtrees only]
  B --> C[Flex layout<br/>incremental, cached]
  C --> D[Draw list<br/>36-float quads, culled]
  D --> E[One SDF shader<br/>WebGPU or WebGL2]
  G[Signals / JSX<br/>optional] -->|effects| A
  F[Glyph atlas<br/>Canvas2D raster] --> E
```

1. **Retained tree.** Mutations mark nodes dirty. A frame is scheduled only when something changed.
2. **Incremental layout.** Measurements are cached per node across frames and dropped only along dirty paths. A label change in a 12,000-node tree relays out in about 0.04 ms.
3. **Draw list.** One pass emits a flat `Float32Array` of instanced quads: rect, fill, border, radii, mode, UV, clip and a 2D affine transform. Subtrees whose cached bounds fall outside the clip are skipped without being visited, and those bounds account for transforms. The draw list is a pure data layer, unit-tested without a GPU.
4. **One shader** draws rounded rects, borders, soft and crisp shadows, gradients, glyphs (from a shelf-packed atlas) and images. Each has per-instance clipping and its own transform, so scaled and rotated content still batches. A typical screen is a single draw call.
5. **Recovery.** If the GPU context is lost (driver reset, sleep), Vellum rebuilds the renderer and re-renders.

## Limitations

Vellum is young (v0.2). Things it does **not** do yet:

- CSS grid layout (flexbox with wrapping covers most grids; `virtualGrid` covers data grids).
- Rich text: mixed styles within one text node, inline links, bidirectional text and complex-script shaping (Arabic, Indic). It has no kerning, so text is a little wider than the DOM's.
- Gradients with more than two stops, filters, blur-behind, skew and 3D transforms.
- A11y is a mirror of roles, names and focus, not a full accessibility tree with every ARIA state.
- Drag and drop (inside the app or files from the OS), and ready-made checkbox, select and slider widgets. Build them from `view` and pointer events for now.
- Per-side borders and `zIndex` (draw order is tree order; overlays cover the "on top" cases).
- Changing text inside a huge **non-virtualized** list re-flows that list (about 7 ms for 10,000 rows). Use `virtualList` for long lists, where it costs about 0.3 ms.
- A frame that has to rasterize thousands of new glyphs at once (the glyph atlas filling up with very varied text, such as CJK) can take 30–60 ms.

## Use with AI coding agents

This repo is set up so coding agents (Claude Code, Codex, Cursor, Copilot…) can use and extend it without guessing:

- [`AGENTS.md`](AGENTS.md) (also `CLAUDE.md`) is a compact guide to building apps with Vellum: API patterns, recipes, pitfalls, and the rules for changing the framework itself.
- [`llms.txt`](llms.txt) is a short machine-readable index of the docs and source.
- Both ship inside the npm package. An agent working in your app can read `node_modules/vellum-ui/AGENTS.md`.
- The API is fully typed, the examples in `examples/` are small and real, and `npm run check` proves a change in seconds.

## Development

```sh
npm install
npm run dev          # demo in the browser at http://localhost:5199
npm run electron     # demo in Electron
npm run showcase     # the TSX showcase in Electron
npm run check        # typecheck + unit tests
npm run e2e          # drives the demo in real Electron windows (WebGPU and WebGL2)
npm run e2e:notes    # drives the notes example app
npm run e2e:showcase # drives the TSX showcase (hover springs, todos, selection + copy, grid)
npm run bench        # Vellum vs DOM benchmark → bench/results/latest.json
```

| Folder | |
|---|---|
| `src/` | the library (`core/`, `layout/`, `text/`, `render/`, `input/`, `widgets/`, `anim/`, `reactive/`, `devtools/`, `electron/`) |
| `tests/` | vitest unit tests (headless, no GPU needed) |
| `examples/demo` | dashboard, 100k-row list, animations |
| `examples/notes` | a notes app built only on the public API |
| `examples/showcase` | TSX + signals: gallery, transforms, todos, selection, virtual grid |
| `examples/compare`, `examples/baseline` | the same dashboard in Vellum and in plain DOM |
| `examples/electron` | Electron launchers and end-to-end tests |
| `bench/` | the benchmark suite |
| `scripts/` | build helpers (the CommonJS copy of the Electron helpers) |

## License

[MIT](LICENSE)
