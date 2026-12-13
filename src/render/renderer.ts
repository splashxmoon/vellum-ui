import type { RGBA } from '../core/style.js';
import type { GlyphAtlas } from '../text/atlas.js';
import type { DrawList } from './drawlist.js';

export type BackendKind = 'webgpu' | 'webgl2';

export interface Viewport {
  /** CSS pixels. */
  width: number;
  height: number;
  dpr: number;
}

export interface Renderer {
  readonly kind: BackendKind;
  /** Draw calls issued in the last frame. */
  readonly drawCalls: number;
  /** True once the GPU context is gone; the App recreates the renderer. */
  readonly lost: boolean;
  /** Set by the App: called once when the GPU context is lost. */
  onLost?: () => void;
  /** Resolves when a replacement renderer can be created (WebGL waits for 'webglcontextrestored'). */
  whenRestorable?(): Promise<void>;
  render(list: DrawList, atlas: GlyphAtlas, viewport: Viewport, clear: RGBA): void;
  destroy(): void;
}

/**
 * GPU textures for images, keyed by source, with the frame each was last drawn in. Textures not
 * drawn for `maxIdleFrames` are freed (checked every 120 frames), and everything is freed on
 * clear(), so a long-running app that shows many images doesn't keep them all on the GPU.
 */
export class TextureCache<S extends object, T> {
  private map = new Map<S, { value: T; used: number }>();
  private frame = 0;
  constructor(private free: (value: T) => void, private maxIdleFrames = 600) {}

  get size(): number { return this.map.size; }

  get(src: S, make: () => T): T {
    let e = this.map.get(src);
    if (!e) this.map.set(src, (e = { value: make(), used: this.frame }));
    e.used = this.frame;
    return e.value;
  }

  /** Call once per rendered frame, after its commands are submitted. */
  endFrame(): void {
    if (++this.frame % 120 !== 0) return;
    for (const [k, e] of this.map) {
      if (this.frame - e.used > this.maxIdleFrames) { this.free(e.value); this.map.delete(k); }
    }
  }

  clear(): void {
    for (const e of this.map.values()) this.free(e.value);
    this.map.clear();
  }
}
