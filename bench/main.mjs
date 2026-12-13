// Vellum vs plain DOM benchmark, run headless inside Electron.
//
//   npm run bench                         build everything, then run the full matrix (both modes, 3 reps)
//   electron bench/main.mjs [options]     run the matrix against an existing build
//
// Options (orchestrator): --reps=3  --mode=uncapped|paced (default: both)  --only=list10k,tiles2k,startup
//                         --impls=dom,dom-nowc,vellum  --vellum-drive=onframe|raf  --no-verify
//
// How it works
//  * This file plays two roles. Without --case it is the ORCHESTRATOR: it spawns one fresh Electron process per
//    run (so every run gets a fresh browser, renderer AND GPU process, and memory numbers do not leak between
//    runs), collects one JSON line from each, prints a markdown table and writes bench/results/latest.json.
//    With --case it runs exactly one scenario for one implementation in one hidden BrowserWindow.
//  * Windows are never shown: show:false + backgroundThrottling:false. A preflight probe (also part of every run
//    of the suite) checks that requestAnimationFrame keeps running in such a window at the display rate (paced
//    mode) and far above it once the frame cap is removed (uncapped mode). If that ever fails the suite stops.
//  * 'uncapped' mode adds --disable-frame-rate-limit and --disable-gpu-vsync so throughput shows up as FPS.
//    'paced' mode leaves the normal vsync cap on, which makes CPU/GPU cost at equal frame rate comparable.
//  * Both implementations get the same Chromium switches: the ones Vellum's own enableGpuAcceleration() helper
//    sets (GPU rasterization, zero-copy, high-performance GPU) plus the uncap switches.
import { app, BrowserWindow, nativeImage, screen } from 'electron';
import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enableGpuAcceleration } from '../dist/electron/main.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const distBench = path.join(root, 'dist-bench');
const resultsDir = path.join(here, 'results');

const SCENARIOS = ['list10k', 'tiles2k', 'startup'];
const IMPLS = ['dom', 'vellum'];
// tiles2k also runs the DOM without will-change: the spec'd will-change version creates 2,000 compositor layers,
// and DOM should not lose only because of that choice.
const IMPLS_FOR = { tiles2k: ['dom', 'dom-nowc', 'vellum'] };
const WARMUP_MS = 1000;
const MEASURE_MS = 4000;
const SAMPLE_MS = 500;
const CHILD_TIMEOUT_MS = 120_000;
const UNCAP_SWITCHES = ['disable-frame-rate-limit', 'disable-gpu-vsync'];

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
    const [k, ...v] = a.slice(2).split('=');
    return [k, v.length ? v.join('=') : 'true'];
  }),
);
const role = args.case ? 'case' : args.probe ? 'probe' : 'orchestrator';
const mode = args.mode === 'paced' ? 'paced' : 'uncapped';

// ---------------- process setup (before ready) ----------------

// A private profile, so the benchmark neither reads nor pollutes the default Electron profile.
app.setPath('userData', path.join(os.tmpdir(), 'vellum-bench-profile'));
if (role !== 'orchestrator') {
  enableGpuAcceleration(app);
  if (mode === 'uncapped') for (const s of UNCAP_SWITCHES) app.commandLine.appendSwitch(s);
}
// No Dock icon for any of the processes: nothing appears on the user's screen.
app.dock?.hide();

const dlog = process.env.BENCH_DEBUG ? (...a) => console.error(`[${role} ${(performance.now() / 1000).toFixed(2)}s]`, ...a) : () => {};
const emit = (obj) => process.stdout.write(`@@BENCH@@ ${JSON.stringify(obj)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (role === 'orchestrator') app.whenReady().then(orchestrate).catch((e) => { console.error(e); app.exit(1); });
else {
  // Watchdog: a hung child reports instead of blocking the suite.
  setTimeout(() => { emit({ error: 'child watchdog fired' }); app.exit(3); }, CHILD_TIMEOUT_MS - 5000).unref();
  app.whenReady().then(role === 'case' ? runCase : runProbe).catch((e) => {
    emit({ error: String(e?.stack ?? e) });
    app.exit(1);
  });
}

// ---------------- shared helpers (children) ----------------

function hiddenWindow() {
  return new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    useContentSize: true, // the page gets exactly 1280x800 CSS px
    backgroundColor: '#0b0d12',
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
}

async function gpuEnvironment() {
  await Promise.race([new Promise((r) => app.once('gpu-info-update', r)), sleep(3000)]);
  const basic = await app.getGPUInfo('basic').catch(() => null);
  const primary = screen.getPrimaryDisplay();
  return {
    gpuDevices: basic?.gpuDevice ?? null,
    machineModel: basic ? `${basic.machineModelName ?? ''} ${basic.machineModelVersion ?? ''}`.trim() : null,
    featureStatus: app.getGPUFeatureStatus(),
    cpu: os.cpus()[0]?.model, cpuCount: os.cpus().length, totalMemGB: +(os.totalmem() / 2 ** 30).toFixed(1),
    os: `${os.type()} ${os.release()}`,
    electron: process.versions.electron, chrome: process.versions.chrome,
    primaryDisplay: { size: primary.size, scaleFactor: primary.scaleFactor, hz: +primary.displayFrequency.toFixed(2) },
    switches: [...UNCAP_SWITCHES, 'enable-gpu-rasterization', 'enable-zero-copy', 'force_high_performance_gpu', 'enable-unsafe-webgpu', 'ignore-gpu-blocklist']
      .filter((s) => app.commandLine.hasSwitch(s)).map((s) => `--${s}`),
  };
}

/** System-wide Apple GPU utilisation from the IOAccelerator driver statistics (no root needed). */
function gpuUtil() {
  return new Promise((resolve) => {
    execFile('/usr/sbin/ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'], { timeout: 2000 }, (err, out) => {
      if (err) return resolve(null);
      const m = /"Device Utilization %"=(\d+)/.exec(out);
      resolve(m ? Number(m[1]) : null);
    });
  });
}

/** macOS phys_footprint (what Activity Monitor shows; includes IOAccelerator/IOSurface memory charged to the process). */
function physFootprint(pid) {
  return new Promise((resolve) => {
    const out = path.join(os.tmpdir(), `vellum-bench-fp-${pid}-${Date.now()}.json`);
    execFile('/usr/bin/footprint', ['-p', String(pid), '--noCategories', '-f', 'bytes', '-j', out], { timeout: 15000 }, (err) => {
      try {
        if (err) return resolve(null);
        const d = JSON.parse(fs.readFileSync(out, 'utf8'));
        resolve(d.processes?.[0]?.auxiliary?.phys_footprint ?? d['total footprint'] ?? null);
      } catch { resolve(null); } finally { fs.rm(out, { force: true }, () => {}); }
    });
  });
}

function procs(rendererPid) {
  const all = app.getAppMetrics();
  return { renderer: all.find((p) => p.pid === rendererPid), gpu: all.filter((p) => p.type === 'GPU') };
}

async function evalIn(win, js) {
  return win.webContents.executeJavaScript(js, true);
}

async function waitForBench(win) {
  for (let i = 0; i < 600; i++) {
    const s = await evalIn(win, `window.__bench ? { ready: window.__bench.ready, error: window.__bench.error ?? null } : null`);
    if (s?.error) throw new Error(`page failed: ${s.error}`);
    if (s?.ready) return;
    await sleep(50);
  }
  throw new Error('page never became ready');
}

/** Start a CDP trace of the 'viz' category (the display compositor in the GPU process). */
async function startFrameTrace(dbg) {
  const complete = new Promise((resolve) => {
    const onMsg = (_e, method, params) => {
      if (method === 'Tracing.tracingComplete') { dbg.removeListener('message', onMsg); resolve(params.stream); }
    };
    dbg.on('message', onMsg);
  });
  await dbg.sendCommand('Tracing.start', {
    transferMode: 'ReturnAsStream', streamFormat: 'json',
    traceConfig: { includedCategories: ['viz'], excludedCategories: ['*'] },
  });
  return { complete };
}

/** Stop the trace and count Display::DrawAndSwap in the GPU process: frames actually drawn and swapped. */
async function endFrameTrace(dbg, { complete }) {
  await dbg.sendCommand('Tracing.end');
  const stream = await complete;
  let data = '';
  for (;;) {
    const c = await dbg.sendCommand('IO.read', { handle: stream, size: 1 << 22 });
    data += c.base64Encoded ? Buffer.from(c.data, 'base64').toString() : c.data;
    if (c.eof) break;
  }
  await dbg.sendCommand('IO.close', { handle: stream });
  const parsed = JSON.parse(data);
  const events = parsed.traceEvents ?? parsed;
  const names = {};
  for (const e of events) if (e.ph === 'M' && e.name === 'process_name') names[e.pid] = e.args?.name;
  const ts = events
    .filter((e) => e.name === 'Display::DrawAndSwap' && (e.ph === 'X' || e.ph === 'B') && /GPU/i.test(names[e.pid] ?? ''))
    .map((e) => e.ts)
    .sort((a, b) => a - b);
  const span = ts.length > 1 ? (ts[ts.length - 1] - ts[0]) / 1000 : 0;
  return { drawAndSwaps: ts.length, spanMs: span, fps: span > 0 ? ((ts.length - 1) * 1000) / span : 0 };
}

// ---------------- probe child ----------------

async function runProbe() {
  const env = await gpuEnvironment();
  const win = hiddenWindow();
  const html = `<body style="margin:0;background:#0b0d12"><div id="d" style="width:100px;height:100px;background:#7c8cff;will-change:transform"></div></body>`;
  await win.loadURL('data:text/html,' + encodeURIComponent(html));
  const r = await evalIn(win, `new Promise((res) => {
    const d = document.getElementById('d'); const ts = []; let t0 = 0;
    const done = () => { const iv = ts.slice(1).map((x, i) => x - ts[i]).sort((a, b) => a - b);
      res({ frames: ts.length, fps: iv.length * 1000 / (ts[ts.length - 1] - ts[0]), p50: iv[iv.length >> 1],
            visibility: document.visibilityState, dpr: devicePixelRatio, w: innerWidth, h: innerHeight }); };
    setTimeout(() => res({ frames: ts.length, stalled: true }), 6000);
    function f(t) { ts.push(t); d.style.transform = 'translateX(' + (ts.length % 500) + 'px)';
      if (!t0) t0 = t; if (t - t0 < 2000) requestAnimationFrame(f); else done(); }
    requestAnimationFrame(f);
  })`);
  emit({ probe: true, mode, env, ...r });
  app.exit(0);
}

// ---------------- case child ----------------

async function runCase() {
  const scenario = args.case;
  const impl = args.impl;
  const capture = args.capture === 'true';
  const env = await gpuEnvironment();

  // Idle baseline for the (system-wide) GPU utilisation figure.
  const idleGpu = [];
  for (let i = 0; i < 3; i++) { idleGpu.push(await gpuUtil()); await sleep(150); }

  dlog('env ok');
  const win = hiddenWindow();
  if (process.env.BENCH_DEBUG) win.webContents.on('console-message', (e) => dlog('[page]', e.message));
  // Implementation variants: 'dom-nowc' is the DOM scene without will-change (a fairness check for tiles2k).
  const page = impl.startsWith('dom') ? 'dom' : 'vellum';
  const query = { scenario };
  if (impl === 'dom-nowc') query.willChange = '0';
  if (page === 'vellum' && args['vellum-drive']) query.drive = args['vellum-drive'];
  await win.loadFile(path.join(distBench, `${page}.html`), { query });
  dlog('loaded');
  await waitForBench(win);
  dlog('bench ready');

  // CDP for Chromium's main-thread accounting and the JS heap. Attached after load (attaching to a window that
  // has not loaded anything yet hangs), so it cannot influence the startup timings above.
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('Performance.enable');
  const perf = async () => Object.fromEntries((await dbg.sendCommand('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  dlog('debugger attached');
  const rendererPid = win.webContents.getOSProcessId();
  const startup = await evalIn(win, `window.__bench.startup`);

  const result = { scenario, impl, mode, rep: Number(args.rep ?? 1), env };
  result.startup = {
    ...startup,
    firstFrameFromScriptMs: startup.firstFrame - startup.scriptStart,
    firstFrameFromNavMs: startup.firstFrame,
    ...(startup.firstFramePlusRaf ? { firstFramePlusRafFromScriptMs: startup.firstFramePlusRaf - startup.scriptStart } : {}),
  };

  if (scenario !== 'startup') {
    await evalIn(win, `window.__bench.start()`);
    await sleep(WARMUP_MS);

    const p0 = await perf();
    const c0 = procs(rendererPid);
    const cum0 = { renderer: c0.renderer?.cpu.cumulativeCPUUsage ?? 0, gpu: c0.gpu.reduce((a, p) => a + (p.cpu.cumulativeCPUUsage ?? 0), 0) };
    // Verification pass only (--trace): record the viz trace to count frames the GPU process actually drew and
    // swapped, to check that page-side frame rates correspond to presented frames. Tracing has overhead, so the
    // timed runs never trace.
    const tracing = args.trace === 'true' ? await startFrameTrace(dbg) : null;
    const t0 = performance.now();
    await evalIn(win, `window.__bench.mark()`);

    // Sample every 500 ms: percentCPUUsage (since the previous getAppMetrics call) and GPU utilisation.
    const samples = [];
    const timer = setInterval(async () => {
      const p = procs(rendererPid);
      samples.push({
        renderer: p.renderer?.cpu.percentCPUUsage ?? null,
        gpu: p.gpu.reduce((a, g) => a + g.cpu.percentCPUUsage, 0),
        gpuUtil: await gpuUtil(),
      });
    }, SAMPLE_MS);
    await sleep(MEASURE_MS);

    const stats = await evalIn(win, `window.__bench.stop()`);
    const wall = (performance.now() - t0) / 1000;
    clearInterval(timer);
    if (tracing) result.presented = await endFrameTrace(dbg, tracing);
    const p1 = await perf();
    const c1 = procs(rendererPid);
    const cum1 = { renderer: c1.renderer?.cpu.cumulativeCPUUsage ?? 0, gpu: c1.gpu.reduce((a, p) => a + (p.cpu.cumulativeCPUUsage ?? 0), 0) };

    const d = (k) => (p1[k] - p0[k]) * 1000; // seconds -> ms
    result.run = stats;
    result.cpu = {
      // Exact: cumulative CPU seconds over the measured window. 100 % = one core.
      rendererPct: (100 * (cum1.renderer - cum0.renderer)) / wall,
      gpuPct: (100 * (cum1.gpu - cum0.gpu)) / wall,
      // The 500 ms getAppMetrics samples, for reference. On macOS percentCPUUsage is normalised to all cores, so
      // it is rescaled by the core count to the same one-core scale as the numbers above.
      samples,
      sampledRendererPct: mean(samples.map((s) => s.renderer)) * os.cpus().length,
      sampledGpuPct: mean(samples.map((s) => s.gpu)) * os.cpus().length,
    };
    result.gpuUtil = { idle: mean(idleGpu), during: mean(samples.map((s) => s.gpuUtil)) };
    const frames = stats.frames || 1;
    result.mainThread = {
      // Chromium's own accounting of the renderer main thread (CDP Performance domain), per rendered frame.
      taskMsPerFrame: d('TaskDuration') / frames,
      scriptMsPerFrame: d('ScriptDuration') / frames,
      styleMsPerFrame: d('RecalcStyleDuration') / frames,
      layoutMsPerFrame: d('LayoutDuration') / frames,
    };
  }

  result.info = await evalIn(win, `window.__bench.info()`);

  // Memory at the end of the run. The JS heap is read after a forced GC so it is retained size, not garbage.
  await dbg.sendCommand('HeapProfiler.enable');
  const heapBefore = await dbg.sendCommand('Runtime.getHeapUsage');
  await dbg.sendCommand('HeapProfiler.collectGarbage');
  const heapAfter = await dbg.sendCommand('Runtime.getHeapUsage');
  const pm = procs(rendererPid);
  const gpuPid = pm.gpu[0]?.pid;
  result.memory = {
    jsHeapUsedMB: heapAfter.usedSize / 2 ** 20,
    jsHeapUsedBeforeGcMB: heapBefore.usedSize / 2 ** 20,
    jsHeapTotalMB: heapAfter.totalSize / 2 ** 20,
    rendererWorkingSetMB: (pm.renderer?.memory.workingSetSize ?? NaN) / 1024,
    gpuWorkingSetMB: pm.gpu.reduce((a, g) => a + g.memory.workingSetSize, 0) / 1024,
    rendererFootprintMB: (await physFootprint(rendererPid)) / 2 ** 20,
    gpuFootprintMB: gpuPid ? (await physFootprint(gpuPid)) / 2 ** 20 : null,
  };
  result.domNodes = (await perf()).Nodes;

  if (capture) {
    await evalIn(win, `window.__bench.snapshot()`);
    // With vsync off nothing waits for the GPU to draw, and a slow page can be several frames behind its own
    // rAF; give the pipeline time to drain so the capture shows the snapshot state, not the last animated frame.
    await sleep(750);
    const img = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    fs.mkdirSync(resultsDir, { recursive: true });
    const file = path.join(resultsDir, `${scenario}-${impl}.png`);
    fs.writeFileSync(file, img.toPNG());
    result.capture = { file: path.relative(path.join(resultsDir, "..", ".."), file), size: img.getSize() };
  }

  dbg.detach();
  emit(result);
  win.destroy();
  app.exit(0);
}

// ---------------- orchestrator ----------------

function mean(xs) {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

function median(xs) {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function runChild(childArgs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, 'main.mjs'), ...childArgs], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_ENABLE_LOGGING: '', ELECTRON_RUN_AS_NODE: '' },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { err += b; });
    const timer = setTimeout(() => child.kill('SIGKILL'), CHILD_TIMEOUT_MS);
    child.on('exit', (code) => {
      clearTimeout(timer);
      const line = out.split('\n').reverse().find((l) => l.startsWith('@@BENCH@@ '));
      if (line) return resolve(JSON.parse(line.slice(10)));
      resolve({ error: `child exited with ${code} and no result`, stderr: err.slice(-2000) });
    });
  });
}

function srcFingerprint() {
  // src/ is being edited concurrently, so record exactly which source the numbers belong to.
  const h = createHash('sha256');
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else { h.update(path.relative(root, p)); h.update(fs.readFileSync(p)); }
    }
  };
  walk(path.join(root, 'src'));
  return h.digest('hex').slice(0, 16);
}

async function orchestrate() {
  if (!fs.existsSync(path.join(distBench, 'vellum.html'))) {
    console.error('dist-bench/ is missing: run `npm run bench` (it builds first).');
    app.exit(1);
    return;
  }
  const reps = Number(args.reps ?? 3);
  const modes = args.mode ? [mode] : ['uncapped', 'paced'];
  const scenarios = args.only ? args.only.split(',') : SCENARIOS;
  const implsFor = (scenario) => args.impls ? args.impls.split(',') : IMPLS_FOR[scenario] ?? IMPLS;
  const extra = args['vellum-drive'] ? [`--vellum-drive=${args['vellum-drive']}`] : [];
  const log = (...a) => console.error('[bench]', ...a);
  const startedAt = new Date().toISOString();
  const srcHashBefore = srcFingerprint();
  const loadStart = os.loadavg();

  // 1. Preflight: does rAF run in a hidden window, and do the uncap switches take effect?
  const probes = {};
  for (const m of ['paced', 'uncapped']) {
    probes[m] = await runChild(['--probe', `--mode=${m}`]);
    log(`probe ${m}: ${probes[m].error ?? `${probes[m].fps?.toFixed(1)} rAF/s, p50 ${probes[m].p50?.toFixed(2)} ms, ${probes[m].w}x${probes[m].h} @${probes[m].dpr}x, display ${probes[m].env?.primaryDisplay?.hz} Hz`}`);
  }
  const hz = probes.paced.env?.primaryDisplay?.hz ?? 60;
  const preflight = {
    hiddenWindowRunsAtDisplayRate: !probes.paced.error && !probes.paced.stalled && probes.paced.fps > hz * 0.9,
    uncapTakesEffect: !probes.uncapped.error && !probes.uncapped.stalled && probes.uncapped.fps > hz * 2,
  };
  log('preflight', JSON.stringify(preflight));
  if (!preflight.hiddenWindowRunsAtDisplayRate || !preflight.uncapTakesEffect) {
    log('PREFLIGHT FAILED: hidden windows do not render at full rate in this configuration; refusing to report numbers.');
    app.exit(2);
    return;
  }

  // 2. The matrix. Implementation order alternates per repetition to spread thermal / ordering drift evenly.
  const runs = [];
  for (const m of modes) {
    for (let rep = 1; rep <= reps; rep++) {
      for (const scenario of scenarios) {
        const impls = implsFor(scenario);
        const order = rep % 2 ? impls : [...impls].reverse();
        for (const impl of order) {
          const capture = rep === 1 && m === 'uncapped';
          const r = await runChild([`--case=${scenario}`, `--impl=${impl}`, `--mode=${m}`, `--rep=${rep}`, ...(capture ? ['--capture'] : []), ...extra]);
          r.scenario ??= scenario; r.impl ??= impl; r.mode ??= m; r.rep ??= rep;
          runs.push(r);
          log(`${m} rep ${rep} ${scenario} ${impl}: ${r.error ? `ERROR ${r.error}` : summaryLine(r)}`);
        }
      }
    }
  }

  // 3. Verification and diagnostics (separate runs; tracing has overhead, so these never feed the medians).
  //  a) presented frames: one traced uncapped run per animated case, counting GPU-process Display::DrawAndSwap.
  //  b) Vellum driven from a plain rAF loop (like the DOM version) instead of its onFrame hook, paced and uncapped.
  const verification = [];
  const diagnostics = [];
  if (args['no-verify'] !== 'true') {
    for (const scenario of scenarios.filter((x) => x !== 'startup')) {
      for (const impl of implsFor(scenario)) {
        const r = await runChild([`--case=${scenario}`, `--impl=${impl}`, '--mode=uncapped', '--trace', ...extra]);
        verification.push(r.error ? { scenario, impl, error: r.error } : {
          scenario, impl, pageFps: r.run.fps, pageFrames: r.run.frames, presentedFps: r.presented?.fps,
          drawAndSwaps: r.presented?.drawAndSwaps, implFrames: r.run.implFrames,
        });
        log(`verify ${scenario} ${impl}: ${r.error ? `ERROR ${r.error}` : `page ${f(r.run.fps)} fps, presented ${f(r.presented?.fps)} fps (traced)`}`);
      }
      if (implsFor(scenario).includes('vellum')) {
        for (const m of ['paced', 'uncapped']) {
          const r = await runChild([`--case=${scenario}`, '--impl=vellum', `--mode=${m}`, '--trace', '--vellum-drive=raf']);
          diagnostics.push(r.error ? { scenario, mode: m, error: r.error } : {
            scenario, mode: m, drive: 'raf', rafFps: r.run.fps, rafFrames: r.run.frames, vellumFrames: r.run.implFrames,
            presentedFps: r.presented?.fps,
          });
          log(`diag vellum rAF-driven ${scenario} ${m}: ${r.error ? `ERROR ${r.error}` : `rAF ${f(r.run.fps)}/s, Vellum rendered ${r.run.implFrames} of ${r.run.frames} rAF frames, presented ${f(r.presented?.fps)} fps`}`);
        }
      }
    }
  }

  // 4. Visual equivalence of the captured screenshots (rep 1, uncapped): every DOM variant against Vellum.
  const equivalence = [];
  for (const scenario of scenarios) {
    for (const other of implsFor(scenario).filter((i) => i !== 'vellum')) {
      const a = path.join(resultsDir, `${scenario}-${other}.png`);
      const b = path.join(resultsDir, `${scenario}-vellum.png`);
      if (fs.existsSync(a) && fs.existsSync(b)) equivalence.push({ scenario, a: other, b: 'vellum', ...pixelDiff(a, b) });
    }
  }
  for (const e of equivalence) log(`pixels ${e.scenario} ${e.a} vs ${e.b}: ${e.error ?? `mean |diff| ${f(e.meanAbsDiff, 2)}/255, ${f(e.pctPixelsOver32, 2)}% of pixels differ by >32 in some channel`}`);

  // 5. Medians per (mode, scenario, impl), metric by metric.
  const groups = new Map();
  for (const r of runs) {
    if (r.error) continue;
    const k = `${r.mode}|${r.scenario}|${r.impl}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const medians = [];
  for (const [k, rs] of groups) {
    const [m, scenario, impl] = k.split('|');
    const med = (f) => median(rs.map(f));
    medians.push({
      mode: m, scenario, impl, n: rs.length,
      backend: rs[0].info?.backend ?? 'dom',
      fps: med((r) => r.run?.fps),
      frames: med((r) => r.run?.frames),
      p50: med((r) => r.run?.p50), p95: med((r) => r.run?.p95), max: med((r) => r.run?.max),
      over16: med((r) => r.run?.over16), over33: med((r) => r.run?.over33),
      jsMsPerFrame: med((r) => r.run?.jsMsPerFrame),
      updateMsPerFrame: med((r) => r.run?.updateMsPerFrame),
      frameworkMsPerFrame: med((r) => r.run?.frameworkMsPerFrame),
      mainThreadMsPerFrame: med((r) => r.mainThread?.taskMsPerFrame),
      styleLayoutMsPerFrame: med((r) => (r.mainThread ? r.mainThread.styleMsPerFrame + r.mainThread.layoutMsPerFrame : null)),
      rendererCpuPct: med((r) => r.cpu?.rendererPct), gpuCpuPct: med((r) => r.cpu?.gpuPct),
      sampledRendererCpuPct: med((r) => r.cpu?.sampledRendererPct), sampledGpuCpuPct: med((r) => r.cpu?.sampledGpuPct),
      cpuMsPerFrame: med((r) => (r.cpu && r.run?.fps ? (10 * (r.cpu.rendererPct + r.cpu.gpuPct)) / r.run.fps : null)),
      gpuUtilDuring: med((r) => r.gpuUtil?.during), gpuUtilIdle: med((r) => r.gpuUtil?.idle),
      rendererWsMB: med((r) => r.memory?.rendererWorkingSetMB), gpuWsMB: med((r) => r.memory?.gpuWorkingSetMB),
      rendererFootprintMB: med((r) => r.memory?.rendererFootprintMB), gpuFootprintMB: med((r) => r.memory?.gpuFootprintMB),
      jsHeapMB: med((r) => r.memory?.jsHeapUsedMB),
      firstFrameFromScriptMs: med((r) => r.startup?.firstFrameFromScriptMs),
      firstFrameFromNavMs: med((r) => r.startup?.firstFrameFromNavMs),
      firstFramePlusRafFromScriptMs: med((r) => r.startup?.firstFramePlusRafFromScriptMs),
      buildMs: med((r) => r.startup?.buildMs), createAppMs: med((r) => r.startup?.createAppMs),
      instances: med((r) => r.info?.instances), drawCalls: med((r) => r.info?.drawCalls),
      domNodes: med((r) => r.domNodes),
    });
  }

  const env = probes.paced.env;
  const report = {
    startedAt, finishedAt: new Date().toISOString(),
    srcFingerprint: srcHashBefore, srcChangedDuringRun: srcFingerprint() !== srcHashBefore,
    // Background load on the machine (1/5/15-min load averages) at the start and end of the suite.
    loadavg: { start: loadStart.map((x) => +x.toFixed(2)), end: os.loadavg().map((x) => +x.toFixed(2)) },
    config: { reps, modes, scenarios, impls: Object.fromEntries(scenarios.map((x) => [x, implsFor(x)])), warmupMs: WARMUP_MS, measureMs: MEASURE_MS, sampleMs: SAMPLE_MS, vellumDrive: args['vellum-drive'] ?? 'onframe' },
    env, probes, preflight, medians, verification, diagnostics, equivalence, runs,
  };
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, 'latest.json'), JSON.stringify(report, null, 2));
  process.stdout.write(markdown(report) + '\n');
  if (report.srcChangedDuringRun) log(`note: src/ changed after the build. Every run used the Vellum bundle built from src ${srcHashBefore}; later edits are not measured.`);
  const failed = runs.filter((r) => r.error);
  if (failed.length) log(`${failed.length} run(s) failed; see latest.json`);
  app.exit(failed.length ? 1 : 0);
}

/** Compare two captures: mean absolute channel difference (0..255) and share of pixels off by more than 32. */
function pixelDiff(fileA, fileB) {
  const ia = nativeImage.createFromPath(fileA);
  const ib = nativeImage.createFromPath(fileB);
  const sa = ia.getSize(), sb = ib.getSize();
  if (sa.width !== sb.width || sa.height !== sb.height) return { error: `size mismatch ${JSON.stringify(sa)} vs ${JSON.stringify(sb)}` };
  const da = ia.toBitmap(), db = ib.toBitmap();
  let sum = 0, over = 0;
  for (let i = 0; i < da.length; i += 4) {
    let m = 0;
    for (let c = 0; c < 3; c++) { const d = Math.abs(da[i + c] - db[i + c]); sum += d; if (d > m) m = d; }
    if (m > 32) over++;
  }
  const px = da.length / 4;
  return { width: sa.width, height: sa.height, meanAbsDiff: sum / (px * 3), pctPixelsOver32: (100 * over) / px };
}

function summaryLine(r) {
  if (r.scenario === 'startup') return `first frame ${f(r.startup.firstFrameFromScriptMs)} ms (script) / ${f(r.startup.firstFrameFromNavMs)} ms (nav), heap ${f(r.memory.jsHeapUsedMB)} MB`;
  return `${f(r.run.fps)} fps, p95 ${f(r.run.p95, 2)} ms, renderer ${f(r.cpu.rendererPct, 0)}% gpu ${f(r.cpu.gpuPct, 0)}%`;
}

function f(v, d = 1) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '–';
}

function markdown(report) {
  const e = report.env ?? {};
  const lines = [];
  lines.push(`## Vellum vs DOM in Electron ${e.electron} (Chromium ${e.chrome})`);
  lines.push('');
  lines.push(`Machine: ${e.cpu}, ${e.cpuCount} cores, ${e.totalMemGB} GB; ${e.os}; GPU ${JSON.stringify(e.gpuDevices)}; primary display ${e.primaryDisplay?.size?.width}x${e.primaryDisplay?.size?.height} @ ${e.primaryDisplay?.hz} Hz, scale ${e.primaryDisplay?.scaleFactor}.`);
  lines.push(`Preflight: hidden-window rAF ${f(report.probes.paced.fps)}/s paced, ${f(report.probes.uncapped.fps, 0)}/s uncapped. Medians of ${report.config.reps} runs; ${report.config.warmupMs} ms warm-up, ${report.config.measureMs} ms measured. src ${report.srcFingerprint}${report.srcChangedDuringRun ? ' (src/ was edited after this build; the runs all used this bundle)' : ''}. Load average ${report.loadavg.start.join('/')} at start, ${report.loadavg.end.join('/')} at end.`);
  for (const m of report.config.modes) {
    const rows = report.medians.filter((r) => r.mode === m && r.scenario !== 'startup');
    if (!rows.length) continue;
    lines.push('');
    lines.push(m === 'uncapped'
      ? '### Throughput (frame cap removed: --disable-frame-rate-limit --disable-gpu-vsync)'
      : `### Paced (normal vsync cap, ${e.primaryDisplay?.hz} Hz): cost at equal frame rate`);
    lines.push('');
    lines.push('| scenario | impl | fps | p50 ms | p95 ms | max ms | >16.7 ms | >33 ms | JS ms/frame | main-thread ms/frame | renderer CPU % | GPU-proc CPU % | CPU ms/frame | renderer WS MB | GPU WS MB | renderer footprint MB | GPU footprint MB | Vellum instances / draws / backend |');
    lines.push('|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|---|');
    for (const r of rows.sort((a, b) => a.scenario.localeCompare(b.scenario) || a.impl.localeCompare(b.impl))) {
      lines.push(`| ${r.scenario} | ${r.impl} | ${f(r.fps)} | ${f(r.p50, 2)} | ${f(r.p95, 2)} | ${f(r.max, 1)} | ${f(r.over16, 0)} | ${f(r.over33, 0)} | ${f(r.jsMsPerFrame, 2)} | ${f(r.mainThreadMsPerFrame, 2)} | ${f(r.rendererCpuPct, 0)} | ${f(r.gpuCpuPct, 0)} | ${f(r.cpuMsPerFrame, 2)} | ${f(r.rendererWsMB, 0)} | ${f(r.gpuWsMB, 0)} | ${f(r.rendererFootprintMB, 0)} | ${f(r.gpuFootprintMB, 0)} | ${r.impl === 'vellum' ? `${f(r.instances, 0)} / ${f(r.drawCalls, 0)} / ${r.backend}` : '–'} |`);
    }
  }
  const st = report.medians.filter((r) => r.scenario === 'startup');
  for (const m of report.config.modes) {
    const rows = st.filter((r) => r.mode === m);
    if (!rows.length) continue;
    lines.push('');
    lines.push(`### Startup (list10k content, ${m})`);
    lines.push('');
    lines.push('| impl | first frame from script start ms | first frame from navigation start ms | build tree ms | createApp ms | JS heap MB (after GC) | renderer WS MB | GPU WS MB | renderer footprint MB | GPU footprint MB | DOM nodes |');
    lines.push('|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|');
    for (const r of rows.sort((a, b) => a.impl.localeCompare(b.impl))) {
      lines.push(`| ${r.impl} | ${f(r.firstFrameFromScriptMs)} | ${f(r.firstFrameFromNavMs)} | ${f(r.buildMs)} | ${f(r.createAppMs)} | ${f(r.jsHeapMB)} | ${f(r.rendererWsMB, 0)} | ${f(r.gpuWsMB, 0)} | ${f(r.rendererFootprintMB, 0)} | ${f(r.gpuFootprintMB, 0)} | ${f(r.domNodes, 0)} |`);
    }
  }
  if (report.equivalence?.length) {
    lines.push('');
    lines.push('### Visual equivalence of the captures (bench/results/<scenario>-<impl>.png)');
    lines.push('');
    lines.push('| scenario | compared | mean abs diff (0-255) | pixels differing by >32 |');
    lines.push('|---|---|--:|--:|');
    for (const e of report.equivalence) {
      lines.push(e.error ? `| ${e.scenario} | ${e.a} vs ${e.b} | ${e.error} | |` : `| ${e.scenario} | ${e.a} vs ${e.b} | ${f(e.meanAbsDiff, 2)} | ${f(e.pctPixelsOver32, 2)} % |`);
    }
  }
  if (report.verification?.length) {
    lines.push('');
    lines.push('### Verification: page frames vs frames the GPU process drew and swapped (one traced uncapped run each; tracing costs throughput)');
    lines.push('');
    lines.push('| scenario | impl | page fps | presented fps (viz Display::DrawAndSwap) | ratio |');
    lines.push('|---|---|--:|--:|--:|');
    for (const v of report.verification) {
      lines.push(v.error ? `| ${v.scenario} | ${v.impl} | error | ${v.error} | |`
        : `| ${v.scenario} | ${v.impl} | ${f(v.pageFps)} | ${f(v.presentedFps)} | ${f(v.presentedFps / v.pageFps, 2)} |`);
    }
  }
  if (report.diagnostics?.length) {
    lines.push('');
    lines.push('### Diagnostic: Vellum updated from a plain requestAnimationFrame loop (instead of its onFrame hook)');
    lines.push('');
    lines.push('| scenario | mode | rAF callbacks/s | Vellum frames / rAF frames | presented fps |');
    lines.push('|---|---|--:|--:|--:|');
    for (const d of report.diagnostics) {
      lines.push(d.error ? `| ${d.scenario} | ${d.mode} | error | ${d.error} | |`
        : `| ${d.scenario} | ${d.mode} | ${f(d.rafFps)} | ${d.vellumFrames} / ${d.rafFrames} | ${f(d.presentedFps)} |`);
    }
  }
  return lines.join('\n');
}
