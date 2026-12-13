// Plain-DOM implementation of the benchmark scenes. Idiomatic, non-virtualized DOM:
// flexbox rows in an overflow:auto container driven through scrollTop, and absolutely ordinary
// grid tiles animated with transform (+ will-change), background-color and border-radius.
import {
  C, CELL_H, CELL_W, FONT_FAMILY, GRID_LEFT, ROWS, ROW_H, SNAPSHOT_SCROLL, SNAPSHOT_T, TILE_COLS, TILE_H, TILE_MARGIN,
  TILE_ROWS, TILE_W, fail, installHarness, nextFrame, rowData, scenarioFromUrl, scrollFor, tileState,
  type Impl, type Scenario, type TileState,
} from './shared.js';

const scriptStart = performance.now();

const CSS = `
html, body { margin: 0; height: 100%; background: ${C.bg}; overflow: hidden; font-family: ${FONT_FAMILY}; }
#list { position: fixed; inset: 0; overflow: auto; scrollbar-width: none; }
.row { display: flex; align-items: center; gap: 12px; height: ${ROW_H}px; padding: 0 12px; box-sizing: border-box; }
.row.alt { background: ${C.rowAlt}; }
.idx { width: 56px; flex: none; color: ${C.muted}; font-size: 12px; line-height: 16px; white-space: nowrap; }
.host { flex: 1 1 auto; color: ${C.text}; font-size: 13px; line-height: 17px; white-space: nowrap; }
.lat { width: 64px; flex: none; color: ${C.muted}; font-size: 12px; line-height: 16px; text-align: right; white-space: nowrap; }
.status { width: 90px; flex: none; display: flex; align-items: center; gap: 6px; }
.dot { width: 8px; height: 8px; border-radius: 4px; flex: none; }
.state { font-size: 12px; line-height: 16px; white-space: nowrap; }
#grid { position: fixed; left: ${GRID_LEFT}px; top: 0; display: grid;
  grid-template-columns: repeat(${TILE_COLS}, ${CELL_W}px); grid-auto-rows: ${CELL_H}px; }
.tile { width: ${TILE_W}px; height: ${TILE_H}px; margin: ${TILE_MARGIN}px; box-sizing: border-box;
  border: 1px solid ${C.tileBorder}; will-change: transform; }
.nowc .tile { will-change: auto; }
`;

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function buildList(): HTMLElement {
  const list = el('div', '');
  list.id = 'list';
  const frag = document.createDocumentFragment();
  for (let i = 0; i < ROWS; i++) {
    const d = rowData(i);
    const row = el('div', d.alt ? 'row alt' : 'row');
    const status = el('div', 'status');
    const dot = el('div', 'dot');
    dot.style.backgroundColor = d.color;
    const state = el('span', 'state', d.state);
    state.style.color = d.color;
    status.append(dot, state);
    row.append(el('span', 'idx', d.index), el('span', 'host', d.host), el('span', 'lat', d.latency), status);
    frag.append(row);
  }
  list.append(frag);
  document.body.append(list);
  return list;
}

function buildTiles(): HTMLElement[] {
  const grid = el('div', '');
  grid.id = 'grid';
  const tiles: HTMLElement[] = [];
  for (let i = 0; i < TILE_COLS * TILE_ROWS; i++) tiles.push(grid.appendChild(el('div', 'tile')));
  document.body.append(grid);
  return tiles;
}

function rafLoop(cb: (ts: number) => void): () => void {
  let id = 0;
  const tick = (ts: number) => { id = requestAnimationFrame(tick); cb(ts); };
  id = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(id);
}

const doubleRaf = async () => { await nextFrame(); await nextFrame(); };

async function main(scenario: Scenario) {
  // Fairness variant (?willChange=0): the same tiles without will-change, i.e. without 2,000 composited layers.
  if (new URLSearchParams(location.search).get('willChange') === '0') document.documentElement.classList.add('nowc');
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);

  let impl: Impl;
  const startup: Record<string, number> = { scriptStart };

  if (scenario === 'tiles2k') {
    const tiles = buildTiles();
    const st: TileState = { x: 0, y: 0, r: 0, g: 0, b: 0, radius: 0 };
    const apply = (t: number) => {
      for (let i = 0; i < tiles.length; i++) {
        tileState(i, t, st);
        const s = tiles[i].style;
        s.transform = `translate(${st.x}px, ${st.y}px)`;
        s.backgroundColor = `rgb(${st.r}, ${st.g}, ${st.b})`;
        s.borderRadius = `${st.radius}px`;
      }
    };
    apply(0);
    impl = {
      name: 'dom',
      loop: rafLoop,
      update: (_frame, t) => apply(t),
      snapshot: async () => { apply(SNAPSHOT_T); await doubleRaf(); },
      info: () => ({ elements: document.getElementsByTagName('*').length }),
    };
  } else {
    const t0 = performance.now();
    const list = buildList();
    startup.buildMs = performance.now() - t0;
    let max = 0;
    impl = {
      name: 'dom',
      loop: rafLoop,
      update: (frame) => {
        if (!max) max = list.scrollHeight - list.clientHeight;
        list.scrollTop = scrollFor(frame, max);
      },
      snapshot: async () => { list.scrollTop = scenario === 'startup' ? 0 : SNAPSHOT_SCROLL; await doubleRaf(); },
      info: () => ({ elements: document.getElementsByTagName('*').length, scrollHeight: list.scrollHeight }),
    };
  }

  // First frame on screen: a double rAF after building the DOM.
  await doubleRaf();
  startup.firstFrame = performance.now();
  installHarness(impl, scenario, startup);
}

main(scenarioFromUrl()).catch(fail);
