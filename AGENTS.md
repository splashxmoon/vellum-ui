# AGENTS.md: working with Vellum

This guide is for coding agents. Part 1 covers **building an app with Vellum** (`vellum-ui`). Part 2 covers **changing Vellum itself**. Read the part you need; everything here is checked against the source.

Vellum is a retained-mode UI framework that draws on one `<canvas>` with WebGPU (or the WebGL2 fallback) inside Electron or any Chromium page. Types live in `dist/index.d.ts` (installed) or `src/index.ts` (this repo).

---

## Part 1: building an app with Vellum

### Mental model

- You build a **tree of nodes** once and **mutate it**. There is no virtual DOM and no re-render function. Keep references to the nodes you will change.
- `view()` is a box, `text()` is text and `image()` is a picture. Styles are typed, CSS-like objects (`Style`).
- Layout is **flexbox, single line, column by default** (like React Native). Sizes are CSS pixels.
- Frames happen only when something changes. An idle app renders nothing.
- Paint-only changes (colours, `opacity`, `translateX/Y`, shadows) skip layout. Prefer them for animation.

### Skeleton (renderer process)

```ts
import { createApp, view, text } from 'vellum-ui';

async function main() {
  const canvas = document.getElementById('ui') as HTMLCanvasElement; // CSS: width:100vw; height:100vh; display:block
  const app = await createApp(canvas, { background: '#0b0d12', rootStyle: { padding: 16, gap: 12 } });
  app.mount(view({ gap: 8 }, [text('Hello', { color: '#fff', fontSize: 20 })]));
}
main(); // avoid top-level await: Vite's default build target rejects it
```

Main process: `enableGpuAcceleration(app)` before ready, then `new BrowserWindow(gpuWindowOptions({...}))` and `showWhenReady(win)`. All three come from `vellum-ui/electron`.

### Recipes

**Button**
```ts
const btn = view(
  { padding: [8, 14, 8, 14], borderRadius: 8, backgroundColor: '#7c8cff', alignSelf: 'start', cursor: 'pointer' },
  [text('Save', { color: '#fff' })],
  { role: 'button', label: 'Save', tabIndex: 0, hover: { backgroundColor: '#95a2ff' },
    focus: { shadowColor: 'rgba(124,140,255,.9)', shadowSpread: 2 }, onClick: save },
);
```
`role` + `tabIndex: 0` gives you Tab focus, Enter/Space activation and a screen-reader name. `focus` styles show only for keyboard focus.

**Fill remaining space**: `{ flexGrow: 1, flexBasis: 0 }` (like CSS `flex: 1`). In a row, give fixed things `flexShrink: 0`.

**Scrollable area**: `view({ overflow: 'scroll', flexGrow: 1, flexBasis: 0 }, children)`. It needs a bounded size from its parent (`flexGrow`, or a fixed `height`), otherwise it grows to fit its content and never scrolls.

**Long list (thousands+)**: use `virtualList`.
```ts
const list = virtualList({
  count: items.length, rowHeight: 32, style: { flexGrow: 1, flexBasis: 0 },
  createRow: () => view({ flexDirection: 'row', alignItems: 'center', padding: [0, 12, 0, 12] }, [text('')]),
  bindRow: (row, i) => { row.children[0].text = items[i].name; },   // rows are recycled: set everything here
  props: { role: 'list', label: 'Items', tabIndex: 0 },
});
app.mount(list.node);
list.setCount(items.length); list.refresh(); list.refreshIndex(i); list.scrollToIndex(i /*, 'nearest' | 'start' | 'center' | 'end' */);
list.indexOf(rowNode); // which data index a recycled row shows (use in event handlers)
```

**Text fields**
```ts
const q = textInput({ placeholder: 'Search', label: 'Search', selectOnFocus: true, revertOnEscape: true,
  onChange: (v) => filter(v), onSubmit: (v) => run(v) });
const body = textArea({ value: note.body, label: 'Body', style: { flexGrow: 1, flexBasis: 0 }, onChange: (v) => (note.body = v) });
q.value = 'x'; q.focus(); q.select(0, 1);
```
Both use a hidden native element, so IME, clipboard, undo and OS shortcuts work. Don't build your own text editing from key events.

**Shortcuts**: `app.root.on('keydown', keymap({ 'Mod+N': newNote, 'Mod+Shift+F': find, 'Escape': close }))`. `Mod` is Cmd on macOS and Ctrl elsewhere.

**Animation**
```ts
node.animate({ translateY: -6, opacity: 1 }, { duration: 180, easing: 'easeOutCubic' }); // tween
node.animate({ translateX: 0 }, { spring: { stiffness: 260, damping: 22 } });            // spring (or spring: true)
```
Each returns a Promise that resolves `true` when finished and `false` if interrupted.

**Changing things**
```ts
label.text = 'Done';                       // text
node.setStyle({ backgroundColor: '#223' }); // merges; only relayouts if a layout key changed
parent.appendChild(n); parent.insertBefore(n, ref); n.remove(); parent.setChildren([a, b]); // one invalidation
```

**Images**: `image('assets/logo.png', { width: 32, height: 32, borderRadius: 6 })`. Under a strict CSP, image URLs must be same-origin.

**Reading frame stats**: `app.stats` (`fps`, `frameMs`, `layoutMs`, `instances`, `drawCalls`, `didLayout`), or `createApp(canvas, { onFrame: (s) => ... })`.

### Pitfalls

- **Lists squeezed flat:** children of a column shrink to fit (`flexShrink` defaults to 1). For rows that must keep their height, use a scroll container or `flexShrink: 0`.
- **`flexGrow` in a column grows height**, not width. A field that should fill a row's width needs `flexGrow` inside a `flexDirection: 'row'` parent.
- **Percent sizes** resolve against the parent's content box. `'auto'` means fit content.
- **No CSS:** there are no class names or selectors. Share styles as plain objects (`const card: Style = {...}`) and spread them in.
- **Text styles inherit** (`color`, `fontSize`, `fontFamily`, `fontWeight`, `lineHeight`, `textAlign`, `whiteSpace`). Set them on a container once.
- **Recycled rows:** in `virtualList`, never store per-item state on row nodes outside `bindRow`.
- **Not supported:** flex-wrap, grid, mixed-style text runs, rotation and scale, gradients. Use a nested `view` or plain DOM for those.

### Testing an app

The layout and draw-list layers run headless. In vitest or Node:
```ts
import { view, text, resolveStyles, computeLayout, MonospaceMeasurer } from 'vellum-ui';
const root = view({}, [text('hi')]);
resolveStyles(root); computeLayout(root, 800, 600, new MonospaceMeasurer(0.5));
root.children[0].layout; // { x, y, width, height }
```
For end-to-end tests in Electron, expose the app (`window.app = app`) and read `app.stats` and `app.root`. See `examples/electron/e2e.mjs`, which drives real OS input via `webContents.sendInputEvent`.

---

## Part 2: changing Vellum itself

### Commands (use these, not others)

| | |
|---|---|
| `npm run check` | typecheck + unit tests. **Run before calling any change done.** |
| `npm test` / `npm run typecheck` | the two halves |
| `npm run build` | `tsc` → `dist/` |
| `npm run dev` | demo in the browser at `http://localhost:5199` |
| `npm run e2e` | demo driven in real Electron on WebGPU and WebGL2 (19 checks each) |
| `npm run e2e:notes` | notes example app driven in Electron (13 checks) |
| `npm run bench` | Vellum vs DOM benchmark (about 15–20 min); writes `bench/results/latest.json` |

Use npm only. Never add another lockfile.

### Map of the source

| File | Role |
|---|---|
| `src/core/node.ts` | `UINode`, factories, style resolution (`resolveStyles`), dirty flags, paint-cache fields |
| `src/core/style.ts` | `Style` type, `LAYOUT_KEYS`, `INHERITED_KEYS`, colour parsing |
| `src/layout/flex.ts` | flexbox engine with a cross-frame measure cache |
| `src/text/text.ts`, `src/text/atlas.ts` | line breaking, measuring, glyph atlas (Canvas2D raster, shelf packing, grow/evict) |
| `src/render/drawlist.ts` | tree → `Float32Array` of 28-float quads, culling, scrollbars. **Pure, no GPU calls.** |
| `src/render/shaders.ts` | the one SDF shader, in **both** WGSL and GLSL ES 3.0 |
| `src/render/webgpu.ts`, `src/render/webgl2.ts` | the two backends |
| `src/input/events.ts` | hit testing, pointer/keyboard/focus, scrolling, `keymap` |
| `src/input/textbridge.ts` | hidden native input/textarea for IME and clipboard |
| `src/widgets/*` | `virtualList`, `textInput`, `textArea` |
| `src/a11y.ts` | invisible DOM mirror for screen readers |
| `src/app.ts` | `createApp`, the frame loop, context-loss recovery |
| `src/electron/main.ts` | main-process helpers (no renderer code) |

### Invariants: keep these true

1. **The draw list stays pure.** `buildDrawList` writes data only, which is what keeps it unit-testable without a GPU.
2. **Every primitive goes in both backends.** A shader change means editing the WGSL and the GLSL in `src/render/shaders.ts` together.
3. **Every invalidation marks the node.** Style changes go through `_markStyleDirty()` (which flags ancestors so `resolveStyles` can skip clean subtrees). Geometry changes go through `_markLayoutDirty()` (which walks to the root). Paint-only geometry changes (translate, opacity, shadow) go through `_markInkDirty()`. Adding a new style key? Add it to `LAYOUT_KEYS` if it affects layout, or to `INK_KEYS` in `node.ts` if it moves or grows what is drawn.
4. **Incremental equals fresh.** `tests/fuzz.test.ts` (layout) and `tests/culling.test.ts` (draw list, painted flags, hit testing, style resolution) compare incremental results against a from-scratch build over hundreds of random mutations. If you touch caching, these must stay green; extend them for new cached state.
5. **Idle means zero frames.** `App.frame` returns immediately on a keep-alive tick with nothing dirty. The e2e suite asserts "0 frames in 1.5 s".
6. **Geometry fields start as doubles.** `UINode` initializes geometry fields to `-0` (`D0`), not `0`. Fields that start as small integers and later hold fractions make V8 migrate every node's shape, which measured about 4× slower on a first paint of 70k nodes. Keep that for new numeric fields that will hold fractions.

### Testing conventions

- Tests live in `tests/*.test.ts` and use helpers from `tests/helpers.ts`. `MonospaceMeasurer(0.5)` gives 7 px per character at 14 px with 18 px lines, so text sizes are predictable.
- A list of many fixed-height children in a bounded parent gets squeezed by `flexShrink` (that's correct). Make it a scroll container or use `flexShrink: 0` in the test.
- `examples/notes` is the dogfood app and imports only from `../../src/index.js`. After changing a public API, check that it still typechecks, and run `npm run e2e:notes`.

### Before you finish a change

1. `npm run check` passes.
2. If rendering, input or the frame loop changed: `npm run e2e` (both backends) passes.
3. If performance-sensitive code changed: profile with the numbers above in mind (scroll a 10k-row scroll view at < 0.5 ms of JS per frame; idle at 0 frames).
4. Report what you measured, including anything that got worse.
