// Vellum implementation of the benchmark scenes, using only the public API from the built package.
import { createApp, text, view, type App, type FrameStats, type UINode } from '../../dist/index.js';
import {
  C, CELL_H, GRID_LEFT, ROWS, ROW_H, SNAPSHOT_SCROLL, SNAPSHOT_T, TILE_COLS, TILE_H, TILE_MARGIN, TILE_ROWS, TILE_W,
  fail, installHarness, nextFrame, rowData, scenarioFromUrl, scrollFor, tileState,
  type Impl, type Scenario, type TileState,
} from './shared.js';

const scriptStart = performance.now();

/**
 * How animation frames are driven.
 *  'onframe' (default): the scene's next update is applied from Vellum's public onFrame hook, right after
 *    Vellum renders, so every Vellum frame schedules exactly one more.
 *  'raf': the scene updates from its own requestAnimationFrame loop, like the DOM version. Vellum's own
 *    frame is then requested from inside a rAF callback and so lands one browser frame later (kept as a
 *    diagnostic; see the report).
 */
const drive = new URLSearchParams(location.search).get('drive') === 'raf' ? 'raf' : 'onframe';

function buildList(): { container: UINode } {
  const rows: UINode[] = [];
  for (let i = 0; i < ROWS; i++) {
    const d = rowData(i);
    rows.push(view(
      { flexDirection: 'row', alignItems: 'center', gap: 12, height: ROW_H, padding: [0, 12, 0, 12], backgroundColor: d.alt ? C.rowAlt : undefined },
      [
        text(d.index, { width: 56, color: C.muted, fontSize: 12, lineHeight: 16, whiteSpace: 'nowrap' }),
        text(d.host, { flexGrow: 1, color: C.text, fontSize: 13, lineHeight: 17, whiteSpace: 'nowrap' }),
        text(d.latency, { width: 64, color: C.muted, fontSize: 12, lineHeight: 16, textAlign: 'right', whiteSpace: 'nowrap' }),
        view({ flexDirection: 'row', alignItems: 'center', gap: 6, width: 90 }, [
          view({ width: 8, height: 8, borderRadius: 4, backgroundColor: d.color }),
          text(d.state, { color: d.color, fontSize: 12, lineHeight: 16, whiteSpace: 'nowrap' }),
        ]),
      ],
    ));
  }
  // scrollbarWidth: 0 hides Vellum's scroll thumb, matching the DOM version (scrollbar-width: none).
  return { container: view({ flexGrow: 1, flexBasis: 0, overflow: 'scroll', scrollbarWidth: 0 }, rows) };
}

function buildTiles(): { grid: UINode; tiles: UINode[] } {
  const tiles: UINode[] = [];
  const rows: UINode[] = [];
  for (let r = 0; r < TILE_ROWS; r++) {
    const cells: UINode[] = [];
    for (let c = 0; c < TILE_COLS; c++) {
      const tile = view({ width: TILE_W, height: TILE_H, margin: TILE_MARGIN, borderWidth: 1, borderColor: C.tileBorder });
      tiles.push(tile);
      cells.push(tile);
    }
    rows.push(view({ flexDirection: 'row', height: CELL_H, alignItems: 'start' }, cells));
  }
  return { grid: view({ padding: [0, 0, 0, GRID_LEFT] }, rows), tiles };
}

async function main(scenario: Scenario) {
  const canvas = document.getElementById('ui') as HTMLCanvasElement;
  const startup: Record<string, number> = { scriptStart };

  // Frame hook. Collects Vellum's own per-frame JS time and drives the 'onframe' loop.
  let frameworkMs = 0;
  let renderedFrames = 0;
  let onFrameCb: ((ts: number) => void) | null = null;
  let firstFrameResolve: (() => void) | null = null;
  const firstFrame = new Promise<void>((r) => { firstFrameResolve = r; });
  const onFrame = (s: FrameStats) => {
    frameworkMs += s.frameMs;
    renderedFrames++;
    if (s.frames >= 1 && firstFrameResolve) {
      startup.firstFrame = performance.now();
      startup.firstFrameInstances = s.instances;
      firstFrameResolve();
      firstFrameResolve = null;
    }
    // document.timeline.currentTime is the timestamp of the animation frame being run (same as rAF's).
    onFrameCb?.(Number(document.timeline.currentTime ?? performance.now()));
  };

  const t0 = performance.now();
  const built = scenario === 'tiles2k' ? buildTiles() : null;
  const list = scenario === 'tiles2k' ? null : buildList();
  startup.buildMs = performance.now() - t0;

  const t1 = performance.now();
  const app: App = await createApp(canvas, { background: C.bg, onFrame });
  startup.createAppMs = performance.now() - t1;
  (window as unknown as { vellum: App }).vellum = app;

  let impl: Impl;
  if (built) {
    app.mount(built.grid);
    const st: TileState = { x: 0, y: 0, r: 0, g: 0, b: 0, radius: 0 };
    const apply = (t: number) => {
      const tiles = built.tiles;
      for (let i = 0; i < tiles.length; i++) {
        tileState(i, t, st);
        // An RGBA tuple (0..1) is part of ColorInput; it is what a string would be parsed to anyway.
        tiles[i].setStyle({ translateX: st.x, translateY: st.y, backgroundColor: [st.r / 255, st.g / 255, st.b / 255, 1], borderRadius: st.radius });
      }
    };
    apply(0);
    impl = makeImpl(app, (_f, t) => apply(t), async () => { apply(SNAPSHOT_T); await settle(app); });
  } else {
    const container = list!.container;
    app.mount(container);
    impl = makeImpl(
      app,
      (frame) => container.scrollTo(0, scrollFor(frame, container.maxScroll().y)),
      async () => { container.scrollTo(0, scenario === 'startup' ? 0 : SNAPSHOT_SCROLL); await settle(app); },
    );
  }

  await firstFrame;
  // Same "on screen" point as the DOM's double rAF: one more frame boundary after the first submit.
  await nextFrame();
  startup.firstFramePlusRaf = performance.now();
  installHarness(impl, scenario, startup);

  function makeImpl(a: App, update: Impl['update'], snapshot: Impl['snapshot']): Impl {
    return {
      name: 'vellum',
      loop(cb) {
        if (drive === 'raf') {
          let id = 0;
          const tick = (ts: number) => { id = requestAnimationFrame(tick); cb(ts); };
          id = requestAnimationFrame(tick);
          return () => cancelAnimationFrame(id);
        }
        // Every rendered frame applies the next update and asks for one more frame. requestFrame() is public
        // API and a no-op when the update already invalidated something; it keeps the loop alive (like a rAF
        // loop) even on a frame whose update happens to change nothing.
        const step = (ts: number) => { cb(ts); a.requestFrame(); };
        onFrameCb = step;
        step(performance.now());
        return () => { onFrameCb = null; };
      },
      update,
      snapshot,
      takeFrameWork() {
        const v = { ms: frameworkMs, frames: renderedFrames };
        frameworkMs = 0;
        renderedFrames = 0;
        return v;
      },
      info: () => ({ ...a.stats, backend: a.backend, drive, dpr: devicePixelRatio }),
    };
  }
}

/** Wait until Vellum has rendered pending changes and one more frame boundary has passed. */
async function settle(app: App) {
  const f = app.stats.frames;
  for (let i = 0; i < 20 && app.stats.frames === f; i++) await nextFrame();
  await nextFrame();
}

main(scenarioFromUrl()).catch(fail);
