/**
 * Main-process helpers for Electron. Import from 'vellum-ui/electron' in your main script.
 * Kept free of renderer code so it can run in Node.
 */
import type { App as ElectronApp, BrowserWindow as BrowserWindowType, BrowserWindowConstructorOptions } from 'electron';

export interface GpuFlagsOptions {
  /**
   * Turn on WebGPU where Chromium still gates it (Linux, some older drivers).
   * macOS and Windows builds of Electron ship it enabled.
   */
  unsafeWebGPU?: boolean;
  /** Use the GPU even on drivers Chromium blocklists. Test on your target hardware first. */
  ignoreBlocklist?: boolean;
  /** Linux only: use Vulkan for WebGPU. */
  vulkan?: boolean;
  /** Ask for the discrete GPU on dual-GPU laptops. */
  highPerformanceGpu?: boolean;
}

/**
 * Apply Chromium switches that keep rendering on the GPU. Call before `app.whenReady()`.
 */
export function enableGpuAcceleration(app: ElectronApp, opts: GpuFlagsOptions = {}): void {
  const linux = process.platform === 'linux';
  const { unsafeWebGPU = linux, ignoreBlocklist = false, vulkan = linux, highPerformanceGpu = true } = opts;
  const features: string[] = [];
  if (unsafeWebGPU) app.commandLine.appendSwitch('enable-unsafe-webgpu');
  if (vulkan) features.push('Vulkan');
  if (features.length) app.commandLine.appendSwitch('enable-features', features.join(','));
  if (ignoreBlocklist) app.commandLine.appendSwitch('ignore-gpu-blocklist');
  if (highPerformanceGpu) app.commandLine.appendSwitch('force_high_performance_gpu');
  // GPU-composited canvas, no software fallback raster.
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
}

/**
 * Window defaults for a Vellum renderer: sandboxed, context-isolated, no Node in the page,
 * a dark backdrop so the first frame does not flash white, and shown once ready.
 */
export function gpuWindowOptions(overrides: BrowserWindowConstructorOptions = {}): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    backgroundColor: '#0b0d12',
    show: false,
    ...overrides,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // Pause frames in hidden windows; Vellum already renders nothing while idle.
      backgroundThrottling: true,
      ...overrides.webPreferences,
    },
  };
}

/** Show the window once the first frame is ready, avoiding a blank flash. */
export function showWhenReady(win: BrowserWindowType): void {
  win.once('ready-to-show', () => win.show());
}

/** Log what Chromium reports about GPU acceleration, to spot a silent software fallback. */
export async function logGpuStatus(app: ElectronApp, timeoutMs = 5000): Promise<void> {
  await app.whenReady();
  // Before the GPU process reports in, every feature reads as disabled; wait for real data.
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    app.once('gpu-info-update', () => { clearTimeout(timer); resolve(); });
  });
  const status = app.getGPUFeatureStatus();
  const relevant = ['gpu_compositing', 'webgl', 'webgpu', 'rasterization', '2d_canvas'];
  const off = Object.entries(status).filter(([k, v]) => relevant.includes(k) && !String(v).startsWith('enabled'));
  console.log('[vellum] GPU feature status:', status);
  if (off.length) console.warn('[vellum] not hardware accelerated:', off.map(([k, v]) => `${k}=${v}`).join(', '));
}
