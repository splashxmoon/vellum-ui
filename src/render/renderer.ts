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
