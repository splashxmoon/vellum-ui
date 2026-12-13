import type { ImageSource } from '../core/node.js';
import type { RGBA } from '../core/style.js';
import type { GlyphAtlas } from '../text/atlas.js';
import { BYTES_PER_INSTANCE, FLOATS_PER_INSTANCE, type DrawList } from './drawlist.js';
import { TextureCache, type Renderer, type Viewport } from './renderer.js';
import { GLSL_FRAGMENT, GLSL_VERTEX } from './shaders.js';

export function createWebGL2Renderer(canvas: HTMLCanvasElement, atlasSize: number): Renderer | null {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  if (!gl) return null;
  return new WebGL2Renderer(canvas, gl, atlasSize);
}

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('vellum: shader compile failed: ' + gl.getShaderInfoLog(s));
  return s;
}

class WebGL2Renderer implements Renderer {
  readonly kind = 'webgl2' as const;
  drawCalls = 0;
  lost = false;
  onLost?: () => void;
  private restored: Promise<void> = Promise.resolve();

  whenRestorable(): Promise<void> {
    return this.restored;
  }

  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private buffer: WebGLBuffer;
  private bufferBytes = 0;
  private atlasTexture: WebGLTexture;
  private atlasGeneration = -1;
  private images = new TextureCache<ImageSource, WebGLTexture>((t) => this.gl.deleteTexture(t));
  private uViewport: WebGLUniformLocation | null;
  private uDpr: WebGLUniformLocation | null;

  private handleLost = (e: Event): void => {
    e.preventDefault(); // allows the browser to restore the context
    this.lost = true;
    this.restored = new Promise((resolve) => this.canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true }));
    this.onLost?.();
  };

  constructor(private canvas: HTMLCanvasElement, private gl: WebGL2RenderingContext, private atlasSize: number) {
    canvas.addEventListener('webglcontextlost', this.handleLost, { once: true });

    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, GLSL_VERTEX));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, GLSL_FRAGMENT));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('vellum: program link failed: ' + gl.getProgramInfoLog(p));
    this.program = p;
    this.uViewport = gl.getUniformLocation(p, 'u_viewport');
    this.uDpr = gl.getUniformLocation(p, 'u_dpr');

    this.vao = gl.createVertexArray()!;
    this.buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (let i = 0; i < FLOATS_PER_INSTANCE / 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);

    this.atlasTexture = this.makeTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, atlasSize, atlasSize, 0, gl.RED, gl.UNSIGNED_BYTE, null);
  }

  private makeTexture(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private imageTexture(src: ImageSource): WebGLTexture {
    return this.images.get(src, () => {
      const gl = this.gl;
      const t = this.makeTexture();
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      return t;
    });
  }

  private uploadAtlas(atlas: GlyphAtlas): void {
    if (this.atlasSize !== atlas.size) {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, atlas.size, atlas.size, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      this.atlasSize = atlas.size;
      this.atlasGeneration = -1;
    }
    const d = atlas.takeDirty();
    if (!d && this.atlasGeneration === atlas.generation) return;
    this.atlasGeneration = atlas.generation;
    const r = d ?? { x: 0, y: 0, width: atlas.size, height: atlas.size };
    if (r.width <= 0 || r.height <= 0) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, atlas.size);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.width, r.height, gl.RED, gl.UNSIGNED_BYTE, atlas.pixels, r.y * atlas.size + r.x);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  render(list: DrawList, atlas: GlyphAtlas, vp: Viewport, clear: RGBA): void {
    if (this.lost) return;
    const gl = this.gl;
    const pw = Math.max(1, Math.round(vp.width * vp.dpr));
    const ph = Math.max(1, Math.round(vp.height * vp.dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.uploadAtlas(atlas);

    gl.viewport(0, 0, pw, ph);
    gl.clearColor(clear[0] * clear[3], clear[1] * clear[3], clear[2] * clear[3], clear[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.drawCalls = 0;
    this.images.endFrame();
    if (list.count === 0) return;

    gl.useProgram(this.program);
    gl.uniform2f(this.uViewport, vp.width, vp.height);
    gl.uniform1f(this.uDpr, vp.dpr);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const bytes = list.count * BYTES_PER_INSTANCE;
    if (bytes > this.bufferBytes) {
      let size = 1 << 16;
      while (size < bytes) size *= 2;
      gl.bufferData(gl.ARRAY_BUFFER, size, gl.DYNAMIC_DRAW);
      this.bufferBytes = size;
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, list.data, 0, list.count * FLOATS_PER_INSTANCE);
    gl.activeTexture(gl.TEXTURE0);

    for (const b of list.batches) {
      gl.bindTexture(gl.TEXTURE_2D, b.texture ? this.imageTexture(b.texture) : this.atlasTexture);
      // WebGL2 has no base instance, so point the attributes at the batch's first instance.
      const base = b.first * BYTES_PER_INSTANCE;
      for (let i = 0; i < FLOATS_PER_INSTANCE / 4; i++) {
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, BYTES_PER_INSTANCE, base + i * 16);
      }
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, b.count);
      this.drawCalls++;
    }
    gl.bindVertexArray(null);
  }

  destroy(): void {
    // A reused canvas must not keep this renderer (and its app) alive through the listener.
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    this.onLost = undefined;
    const gl = this.gl;
    gl.deleteBuffer(this.buffer);
    gl.deleteTexture(this.atlasTexture);
    this.images.clear();
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
