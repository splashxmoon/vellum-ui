import type { ImageSource } from '../core/node.js';
import type { RGBA } from '../core/style.js';
import type { GlyphAtlas } from '../text/atlas.js';
import { BYTES_PER_INSTANCE, FLOATS_PER_INSTANCE, type DrawList } from './drawlist.js';
import { TextureCache, type Renderer, type Viewport } from './renderer.js';
import { WGSL } from './shaders.js';

export async function createWebGPURenderer(canvas: HTMLCanvasElement, atlasSize: number): Promise<Renderer | null> {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  if (!context) return null;
  return new WebGPURenderer(canvas, device, context, atlasSize);
}

class WebGPURenderer implements Renderer {
  readonly kind = 'webgpu' as const;
  drawCalls = 0;
  lost = false;
  onLost?: () => void;

  private format: GPUTextureFormat;
  private pipeline: GPURenderPipeline;
  private uniforms: GPUBuffer;
  private sampler: GPUSampler;
  private atlasTexture: GPUTexture;
  private atlasBindGroup: GPUBindGroup;
  private atlasGeneration = -1;
  private instances: GPUBuffer | null = null;
  private images = new TextureCache<ImageSource, { texture: GPUTexture; bindGroup: GPUBindGroup }>((e) => e.texture.destroy());
  private uniformData = new Float32Array(4);

  constructor(
    private canvas: HTMLCanvasElement,
    private device: GPUDevice,
    private context: GPUCanvasContext,
    atlasSize: number,
  ) {
    device.lost.then((info) => {
      if (info.reason === 'destroyed') return; // we destroyed it ourselves
      console.warn('vellum: WebGPU device lost', info.message);
      this.lost = true;
      this.onLost?.();
    });
    this.format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: this.format, alphaMode: 'premultiplied' });

    const module = device.createShaderModule({ code: WGSL, label: 'vellum' });
    const attributes: GPUVertexAttribute[] = [];
    for (let i = 0; i < FLOATS_PER_INSTANCE / 4; i++) {
      attributes.push({ shaderLocation: i, offset: i * 16, format: 'float32x4' });
    }
    this.pipeline = device.createRenderPipeline({
      label: 'vellum quads',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [{ arrayStride: BYTES_PER_INSTANCE, stepMode: 'instance', attributes }],
      },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list' },
    });
    this.uniforms = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.atlasTexture = device.createTexture({
      size: [atlasSize, atlasSize],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.atlasBindGroup = this.bindGroup(this.atlasTexture);
  }

  private bindGroup(texture: GPUTexture): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniforms } },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: texture.createView() },
      ],
    });
  }

  private imageBindGroup(src: ImageSource): GPUBindGroup {
    return this.images.get(src, () => {
      const w = src.width, h = src.height;
      const texture = this.device.createTexture({
        size: [w, h],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.device.queue.copyExternalImageToTexture({ source: src }, { texture, premultipliedAlpha: true }, [w, h]);
      return { texture, bindGroup: this.bindGroup(texture) };
    }).bindGroup;
  }

  private uploadAtlas(atlas: GlyphAtlas): void {
    if (this.atlasTexture.width !== atlas.size) {
      this.atlasTexture.destroy();
      this.atlasTexture = this.device.createTexture({
        size: [atlas.size, atlas.size],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.atlasBindGroup = this.bindGroup(this.atlasTexture);
      this.atlasGeneration = -1;
    }
    const d = atlas.takeDirty();
    if (!d && this.atlasGeneration === atlas.generation) return;
    this.atlasGeneration = atlas.generation;
    const r = d ?? { x: 0, y: 0, width: atlas.size, height: atlas.size };
    if (r.width <= 0 || r.height <= 0) return;
    this.device.queue.writeTexture(
      { texture: this.atlasTexture, origin: [r.x, r.y] },
      atlas.pixels,
      { offset: r.y * atlas.size + r.x, bytesPerRow: atlas.size },
      [r.width, r.height],
    );
  }

  render(list: DrawList, atlas: GlyphAtlas, vp: Viewport, clear: RGBA): void {
    if (this.lost) return;
    const pw = Math.max(1, Math.round(vp.width * vp.dpr));
    const ph = Math.max(1, Math.round(vp.height * vp.dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.uploadAtlas(atlas);
    this.uniformData[0] = vp.width;
    this.uniformData[1] = vp.height;
    this.uniformData[2] = vp.dpr;
    this.device.queue.writeBuffer(this.uniforms, 0, this.uniformData);

    const bytes = list.count * BYTES_PER_INSTANCE;
    if (bytes > 0) {
      if (!this.instances || this.instances.size < bytes) {
        this.instances?.destroy();
        let size = 1 << 16;
        while (size < bytes) size *= 2;
        this.instances = this.device.createBuffer({ size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      }
      this.device.queue.writeBuffer(this.instances, 0, list.data.buffer, list.data.byteOffset, bytes);
    }

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: clear[0] * clear[3], g: clear[1] * clear[3], b: clear[2] * clear[3], a: clear[3] },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    this.drawCalls = 0;
    if (bytes > 0 && this.instances) {
      pass.setPipeline(this.pipeline);
      pass.setVertexBuffer(0, this.instances);
      for (const b of list.batches) {
        pass.setBindGroup(0, b.texture ? this.imageBindGroup(b.texture) : this.atlasBindGroup);
        pass.draw(6, b.count, 0, b.first);
        this.drawCalls++;
      }
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.images.endFrame();
  }

  destroy(): void {
    this.instances?.destroy();
    this.atlasTexture.destroy();
    this.images.clear();
    this.uniforms.destroy();
    this.context.unconfigure();
    this.device.destroy();
  }
}
