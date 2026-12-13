import { createApp, image, text, textInput, view, virtualList, type App, type UINode, type Style } from '../../src/index.js';

const C = {
  bg: '#0b0d12',
  panel: '#12151d',
  panelHi: '#171b25',
  line: '#232838',
  text: '#e6e9f2',
  muted: '#8a91a6',
  accent: '#7c8cff',
  good: '#4ade80',
  warn: '#fbbf24',
  bad: '#f87171',
};

/** Keyboard focus ring: a crisp 2px halo (shadow with spread, no blur). */
const focusRing: Partial<Style> = { shadowColor: 'rgba(124,140,255,0.9)', shadowSpread: 2, shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };

const panel: Style = {
  backgroundColor: C.panel,
  borderColor: C.line,
  borderWidth: 1,
  borderRadius: 12,
  padding: 16,
  gap: 12,
};

function label(s: string, style: Style = {}) {
  return text(s, { color: C.muted, fontSize: 12, fontWeight: 600, ...style });
}

function button(caption: string, onClick: () => void, primary = false): UINode {
  return view(
    {
      flexDirection: 'row', alignItems: 'center',
      padding: [8, 14, 8, 14], borderRadius: 8, cursor: 'pointer',
      backgroundColor: primary ? C.accent : C.panelHi,
      borderColor: primary ? C.accent : C.line, borderWidth: 1,
    },
    [text(caption, { color: primary ? '#0b0d12' : C.text, fontSize: 13, fontWeight: 600, pointerEvents: 'none' })],
    {
      hover: { backgroundColor: primary ? '#97a3ff' : '#1e2330' },
      active: { translateY: 1 },
      focus: focusRing,
      tabIndex: 0,
      role: 'button',
      onClick,
    },
  );
}

// ---------------- sidebar ----------------

async function avatar(): Promise<ImageBitmap> {
  const c = new OffscreenCanvas(96, 96);
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 96, 96);
  grad.addColorStop(0, '#7c8cff');
  grad.addColorStop(1, '#f472b6');
  g.fillStyle = grad;
  g.fillRect(0, 0, 96, 96);
  g.fillStyle = 'rgba(255,255,255,0.9)';
  g.font = 'bold 44px system-ui';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('V', 48, 52);
  return createImageBitmap(c, { premultiplyAlpha: 'premultiply' });
}

function sidebar(logo: ImageBitmap, backendBadge: UINode): UINode {
  const items = ['Overview', 'Renderer', 'Layout', 'Animation', 'Input', 'Settings'];
  let selected: UINode | null = null;
  const nav = items.map((name, i) => {
    const item = view(
      { padding: [9, 12, 9, 12], borderRadius: 8, cursor: 'pointer' },
      [text(name, { color: C.text, fontSize: 14, pointerEvents: 'none' })],
      { hover: { backgroundColor: '#1a1f2b' }, focus: focusRing, tabIndex: 0, role: 'tab', label: name },
    );
    const select = () => {
      selected?.setStyle({ backgroundColor: undefined });
      item.setStyle({ backgroundColor: '#222842' });
      selected = item;
    };
    item.on('click', select);
    if (i === 0) select();
    return item;
  });
  return view({ width: 220, backgroundColor: C.panel, padding: 16, gap: 4, borderColor: C.line }, [
    view({ flexDirection: 'row', alignItems: 'center', gap: 10, padding: [4, 4, 18, 4] }, [
      image(logo, { width: 34, height: 34, borderRadius: 10 }),
      view({ gap: 2 }, [
        text('Vellum', { color: C.text, fontSize: 16, fontWeight: 700 }),
        text('GPU UI for Electron', { color: C.muted, fontSize: 11 }),
      ]),
    ]),
    ...nav,
    view({ flexGrow: 1 }),
    backendBadge,
  ]);
}

// ---------------- stats ----------------

function statCard(name: string): { node: UINode; value: UINode } {
  const value = text('—', { color: C.text, fontSize: 22, fontWeight: 700 });
  return {
    value,
    node: view({ ...panel, flexGrow: 1, flexBasis: 0, gap: 6, padding: 14 }, [label(name.toUpperCase()), value]),
  };
}

// ---------------- equalizer (paint-only animation) ----------------

function equalizer(app: App): { node: UINode; toggle: () => boolean } {
  const BARS = 48;
  const H = 150;
  const bars: UINode[] = [];
  const tracks = Array.from({ length: BARS }, (_, i) => {
    const hue = 230 + (i / BARS) * 100;
    const bar = view({
      height: H, borderRadius: 3, translateY: H * 0.7,
      backgroundColor: `rgb(${hsl(hue, 0.75, 0.65).join(',')})`,
    });
    bars.push(bar);
    return view({ flexGrow: 1, flexBasis: 0, height: H, overflow: 'hidden', borderRadius: 3, backgroundColor: '#1a1e29' }, [bar]);
  });
  let timer: ReturnType<typeof setInterval> | null = null;
  let t = 0;
  const step = () => {
    t += 0.35;
    bars.forEach((bar, i) => {
      const level = 0.15 + 0.85 * Math.abs(Math.sin(t + i * 0.32) * Math.cos(t * 0.6 + i * 0.07)) * (0.6 + Math.random() * 0.4);
      // translateY is paint-only: these frames skip layout entirely.
      app.animate(bar, { translateY: H * (1 - level) }, { spring: { stiffness: 240, damping: 18 } });
    });
  };
  const toggle = () => {
    if (timer) { clearInterval(timer); timer = null; for (const b of bars) app.animate(b, { translateY: H * 0.7 }, { spring: true }); return false; }
    step();
    timer = setInterval(step, 140);
    return true;
  };
  const node = view({ ...panel, flexGrow: 3, flexBasis: 0 }, [
    label('PAINT-ONLY ANIMATION · 48 SPRINGS'),
    view({ flexDirection: 'row', gap: 4, flexGrow: 1, alignItems: 'end' }, tracks),
  ]);
  return { node, toggle };
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

// ---------------- spring cards ----------------

function springCards(app: App): { node: UINode; shuffle: () => void } {
  const palette = ['#7c8cff', '#f472b6', '#34d399', '#fbbf24', '#60a5fa', '#f87171'];
  const specs = [
    ['SDF boxes', 'Rounded corners, borders and soft shadows in one shader.'],
    ['Glyph atlas', 'Text rasterized once, drawn as instanced quads.'],
    ['Idle = 0 GPU', 'Frames only render when something changes.'],
  ];
  const swatches: UINode[] = [];
  const cards = specs.map(([title, body], i) => {
    const swatch = view({ width: 10, height: 10, borderRadius: 5, backgroundColor: palette[i] });
    swatches.push(swatch);
    const card = view(
      {
        flexGrow: 1, flexBasis: 0, padding: 14, gap: 8, borderRadius: 10, backgroundColor: C.panelHi,
        borderColor: C.line, borderWidth: 1, cursor: 'pointer',
        shadowColor: 'rgba(0,0,0,0.45)', shadowBlur: 6, shadowOffsetY: 2,
      },
      [
        view({ flexDirection: 'row', alignItems: 'center', gap: 8 }, [swatch, text(title, { color: C.text, fontSize: 14, fontWeight: 600 })]),
        text(body, { color: C.muted, fontSize: 12, lineHeight: 17 }),
      ],
    );
    card.on('pointerenter', () => app.animate(card, { translateY: -4, shadowBlur: 22, shadowOffsetY: 10, borderColor: '#3a4260' }, { spring: { stiffness: 320, damping: 22 } }));
    card.on('pointerleave', () => app.animate(card, { translateY: 0, shadowBlur: 6, shadowOffsetY: 2, borderColor: C.line }, { spring: { stiffness: 320, damping: 26 } }));
    return card;
  });
  const shuffle = () => {
    swatches.forEach((s) => app.animate(s, { backgroundColor: palette[Math.floor(Math.random() * palette.length)] }, { duration: 400, easing: 'easeInOutCubic' }));
  };
  const node = view({ ...panel, flexGrow: 2, flexBasis: 0 }, [
    label('HOVER A CARD · SPRING PHYSICS'),
    view({ flexDirection: 'row', gap: 10, flexGrow: 1 }, cards),
  ]);
  return { node, shuffle };
}

// ---------------- big list ----------------

const ROWS = 100_000;
const STATES = [['healthy', C.good], ['degraded', C.warn], ['down', C.bad]] as const;
const hostOf = (i: number) => `gpu-node-${((i * 2654435761) % 1_000_003).toString(16)}.cluster.local`;
const stateOf = (i: number) => STATES[(i * 7 + (i >> 3)) % 11 === 0 ? 2 : (i * 13) % 7 === 0 ? 1 : 0];
const HOSTS = Array.from({ length: ROWS }, (_, i) => hostOf(i));

/** 100,000 rows, virtualized: only the ~30 rows on screen exist as nodes. */
function bigList(): UINode {
  let matches: number[] | null = null; // null = everything
  const countLabel = label('');
  const setCountLabel = (n: number) => { countLabel.text = `${n.toLocaleString()} OF ${ROWS.toLocaleString()} ROWS · VIRTUALIZED`; };

  const list = virtualList({
    count: ROWS,
    rowHeight: 32,
    style: { height: 420 },
    createRow: () => view(
      { flexDirection: 'row', alignItems: 'center', gap: 12, padding: [0, 12, 0, 12], borderRadius: 6 },
      [
        text('', { color: C.muted, fontSize: 12, width: 52 }),
        text('', { color: C.text, fontSize: 13, flexGrow: 1, flexBasis: 0, whiteSpace: 'nowrap' }),
        text('', { color: C.muted, fontSize: 12, width: 50, textAlign: 'right' }),
        view({ flexDirection: 'row', alignItems: 'center', gap: 6, width: 90 }, [
          view({ width: 8, height: 8, borderRadius: 4 }),
          text('', { fontSize: 12 }),
        ]),
      ],
      { hover: { backgroundColor: '#1d2232' } },
    ),
    bindRow: (row, i) => {
      const idx = matches ? matches[i] : i;
      const [state, color] = stateOf(idx);
      row.setStyle({ backgroundColor: i % 2 ? undefined : '#141823' });
      const [num, host, ms, status] = row.children;
      num.text = String(idx + 1).padStart(6, '0');
      host.text = HOSTS[idx];
      ms.text = `${8 + ((idx * 37) % 92)} ms`;
      status.children[0].setStyle({ backgroundColor: color });
      status.children[1].text = state;
      status.children[1].setStyle({ color });
    },
  });
  setCountLabel(ROWS);

  const search = textInput({
    placeholder: 'Filter 100,000 hosts…  (try "ff3" — Tab to focus)',
    label: 'Filter hosts',
    style: { fontSize: 13, color: C.text, backgroundColor: '#0e1118', borderColor: C.line },
    focusStyle: { borderColor: C.accent },
    onChange: (q) => {
      const query = q.trim().toLowerCase();
      if (!query) matches = null;
      else {
        matches = [];
        for (let i = 0; i < ROWS; i++) if (HOSTS[i].includes(query)) matches.push(i);
      }
      const n = matches ? matches.length : ROWS;
      list.node.scrollTo(0, 0);
      list.setCount(n);
      setCountLabel(n);
    },
    onSubmit: () => list.scrollToIndex(0),
  });

  return view({ ...panel, height: 560, gap: 10 }, [
    view({ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, [
      countLabel,
      label('CULLED + CLIPPED ON THE GPU · DRAG THE SCROLLBAR'),
    ]),
    search.node,
    list.node,
  ]);
}

// ---------------- extra components (same as examples/baseline) ----------------

function extras(app: App): UINode {
  const tiles: UINode[] = [];
  const rows = Array.from({ length: 30 }, () => view({ flexDirection: 'row', gap: 3 },
    Array.from({ length: 40 }, () => {
      const t = view({ flexGrow: 1, flexBasis: 0, height: 18, borderRadius: 3, backgroundColor: '#1a1e29' }, [], { hover: { translateY: -2, backgroundColor: '#2a3050' } });
      tiles.push(t);
      return t;
    })));
  let timer: ReturnType<typeof setInterval> | null = null;
  const stress = button('Stress colours', () => {
    if (timer) { clearInterval(timer); timer = null; (stress.children[0] as UINode).text = 'Stress colours'; return; }
    (stress.children[0] as UINode).text = 'Stop stress';
    timer = setInterval(() => {
      const k = Math.floor(Math.random() * 1200);
      tiles.forEach((d, i) => d.setStyle({ backgroundColor: `hsl(${(i * 3 + k) % 360} 70% 55%)` }));
      app.invalidate(false);
    }, 100);
  });
  const words = 'the quick layout pass measures every line then wraps it to the panel width and paints glyphs one run at a time'.split(' ');
  const paragraphs = Array.from({ length: 60 }, (_, p) =>
    text(Array.from({ length: 40 + ((p * 7) % 30) }, (_, w) => words[(p * 13 + w) % words.length]).join(' ') + '.', { color: '#c4c9d8', fontSize: 13, lineHeight: 18, margin: [0, 0, 10, 0] }));
  const prose = view({ flexGrow: 1, flexBasis: 0, overflow: 'scroll' }, paragraphs);
  const field = textInput({ placeholder: 'Type here…', label: 'Message', style: { flexGrow: 1, fontSize: 13, color: C.text, backgroundColor: '#0e1118', borderColor: C.line } });

  return view({ flexDirection: 'row', gap: 16, minHeight: 260 }, [
    view({ ...panel, flexGrow: 2, flexBasis: 0 }, [
      view({ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, [label('1,200 tiles · hover scales · stress colours'), stress]),
      view({ gap: 3 }, rows),
    ]),
    view({ ...panel, flexGrow: 1, flexBasis: 0, minWidth: 0 }, [
      label('Wrapped text · scroll panel'),
      prose,
      view({ flexDirection: 'row', gap: 8, alignItems: 'center' }, [field.node, button('Send', () => {}, true), button('Clear', () => { field.value = ''; })]),
    ]),
  ]);
}

// ---------------- boot ----------------

async function main() {
  const canvas = document.getElementById('ui') as HTMLCanvasElement;
  const params = new URLSearchParams(location.search);
  const backend = (params.get('backend') as 'webgpu' | 'webgl2' | null) ?? 'auto';
  const app = await createApp(canvas, { background: C.bg, backend, rootStyle: { flexDirection: 'row' } });

  const badgeText = text(`${app.backend === 'webgpu' ? 'WebGPU' : 'WebGL2'} backend`, { color: C.text, fontSize: 12, fontWeight: 600 });
  const backendBadge = view(
    { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, borderRadius: 8, backgroundColor: '#161a24', borderColor: C.line, borderWidth: 1 },
    [view({ width: 8, height: 8, borderRadius: 4, backgroundColor: app.backend === 'webgpu' ? C.good : C.warn }), badgeText],
  );

  const stats = ['Frame rate', 'CPU frame', 'Quads', 'Draw calls', 'Frames drawn'].map(statCard);
  const eq = equalizer(app);
  const cards = springCards(app);
  let eqOn = false;
  const eqButton = button('Animate bars', () => {
    eqOn = eq.toggle();
    (eqButton.children[0] as UINode).text = eqOn ? 'Stop bars' : 'Animate bars';
  }, true);

  const main = view({ flexGrow: 1, flexBasis: 0, padding: 24, gap: 16, overflow: 'scroll' }, [
    view({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, [
      view({ gap: 4 }, [
        text('Renderer overview', { color: C.text, fontSize: 22, fontWeight: 700 }),
        text('Every pixel on this screen is drawn by one instanced GPU pipeline.', { color: C.muted, fontSize: 13 }),
      ]),
      view({ flexDirection: 'row', gap: 8 }, [button('Shuffle colours', cards.shuffle), eqButton]),
    ]),
    view({ flexDirection: 'row', gap: 12 }, stats.map((s) => s.node)),
    view({ flexDirection: 'row', gap: 16, minHeight: 220 }, [eq.node, cards.node]),
    extras(app),
    bigList(),
  ]);

  app.mount(sidebar(await avatar(), backendBadge), main);

  // Stats refresh. Writing the numbers causes one repaint of its own; when that is the only
  // frame since the last refresh, nothing else is happening, so leave the app idle.
  let ownFrame = -1;
  const refresh = () => {
    const s = app.stats;
    if (s.frames === ownFrame) return;
    const values = [
      app.animator.active ? `${Math.round(s.fps)} fps` : 'idle',
      `${s.frameMs.toFixed(2)} ms`,
      s.instances.toLocaleString(),
      String(s.drawCalls),
      (s.frames + 1).toLocaleString(),
    ];
    let changed = false;
    values.forEach((v, i) => {
      if (stats[i].value.text !== v) { stats[i].value.text = v; changed = true; }
    });
    ownFrame = changed ? s.frames + 1 : s.frames;
  };
  setTimeout(refresh, 50);
  setInterval(refresh, 500);

  (window as unknown as { vellum: App }).vellum = app;
}

main().catch((err) => {
  console.error(err);
  const div = document.createElement('div');
  div.id = 'error';
  div.textContent = `Vellum could not start: ${err?.message ?? err}`;
  document.body.replaceChildren(div);
});
