/**
 * The WebGL2 view: owns the GL canvas and the two GPU renderers (ray caster, point cloud), plus
 * a check of the GPU ray caster against the CPU one.
 */
import type { LdoModel } from "../core/decoder.ts";
import type { Octree } from "../core/octree.ts";
import type { SortedPointCloud } from "../core/sortedPointCloud.ts";
import { GpuPointCloud, type PointCloudOptions, type PointCloudStats } from "../gpu/pointCloudRenderer.ts";
import { GpuRayCaster, type RayCastSettings } from "../gpu/rayCasterRenderer.ts";
import { GpuTimer } from "../gpu/glUtil.ts";
import type { OrbitCamera } from "../render/camera.ts";
import { castImage } from "../render/rayCaster.ts";
import type { DetailSettings } from "../render/splatRenderer.ts";
import { AveragedCursor, LdoColorCursor } from "../render/treeCursors.ts";
import { BACKGROUND_ABGR } from "./softwareView.ts";

export class GpuView {
  readonly gl: WebGL2RenderingContext | null;
  readonly error: string | null = null;
  readonly timer: GpuTimer | null = null;
  readonly gpuName: string = "";
  private rayCaster: GpuRayCaster | null = null;
  private pointCloud: GpuPointCloud | null = null;
  private model: LdoModel | null = null;
  private octree: Octree | null = null;
  /** Channel currently uploaded (the validation compares the same one). */
  private currentChannel = 0;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = canvas.getContext("webgl2", {
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    if (!this.gl) {
      this.error = "WebGL2 is not available in this browser.";
      return;
    }
    const debugInfo = this.gl.getExtension("WEBGL_debug_renderer_info");
    this.gpuName = String(
      this.gl.getParameter(debugInfo ? debugInfo.UNMASKED_RENDERER_WEBGL : this.gl.RENDERER),
    );
    try {
      this.rayCaster = new GpuRayCaster(this.gl);
      this.pointCloud = new GpuPointCloud(this.gl);
      this.timer = new GpuTimer(this.gl);
    } catch (error) {
      this.error = `GPU setup failed: ${(error as Error).message}`;
    }
  }

  get supportsLdoRule(): boolean {
    return this.pointCloud?.supportsLdoRule ?? false;
  }

  get rayCasterMemory() {
    return this.rayCaster?.memory ?? null;
  }

  get stepTableFits(): boolean {
    return this.rayCaster?.stepTableFits ?? true;
  }

  setModel(model: LdoModel, octree: Octree, cloud: SortedPointCloud | null, channel: number): void {
    this.model = model;
    this.octree = octree;
    this.currentChannel = channel;
    if (!this.gl || this.error) return;
    this.rayCaster!.setModel(model, octree, channel);
    if (cloud) this.pointCloud!.setCloud(cloud, model, channel);
  }

  setChannel(channel: number): void {
    this.currentChannel = channel;
    if (!this.model || this.error) return;
    this.rayCaster!.setChannel(channel);
    this.pointCloud!.setChannel(this.model, channel);
  }

  private resize(resolutionScale: number): [number, number] {
    const scale = (window.devicePixelRatio || 1) * resolutionScale;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * scale));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * scale));
    if (this.canvas.width !== width || this.canvas.height !== height)
      Object.assign(this.canvas, { width, height });
    return [width, height];
  }

  /** Draws a ray-cast frame; its GPU time is reported by timer.poll() under `timingTag`. */
  renderRayCast(
    camera: OrbitCamera,
    settings: RayCastSettings,
    split: boolean,
    resolutionScale: number,
    timingTag = "",
  ): void {
    if (!this.gl || this.error || !this.model) return;
    const [width, height] = this.resize(resolutionScale);
    const frame = camera.frame(width, height);
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.rayCaster!.prepare(settings); // table uploads and shader compiles stay outside the timing
    if (split) this.rayCaster!.prepare({ ...settings, useLdo: false });
    this.timer!.measure(() => {
      if (!split) return this.rayCaster!.render(frame, settings);
      const half = Math.floor(width / 2);
      this.rayCaster!.render(frame, { ...settings, useLdo: true }, 0, half);
      this.rayCaster!.render(frame, { ...settings, useLdo: false }, half, width - half);
    }, timingTag);
  }

  renderPointCloud(
    camera: OrbitCamera,
    options: PointCloudOptions,
    detail: DetailSettings,
    resolutionScale: number,
    timingTag = "",
  ): PointCloudStats | null {
    if (!this.gl || this.error || !this.model) return null;
    const [width, height] = this.resize(resolutionScale);
    let stats: PointCloudStats | null = null;
    this.timer!.measure(
      () => (stats = this.pointCloud!.render(camera.frame(width, height), options, detail)),
      timingTag,
    );
    return stats;
  }

  /**
   * Renders a small image with the GPU ray caster and the CPU ray caster from the same camera and
   * returns the share of matching pixels (colors within ±1 per channel), for LDO and averaged.
   */
  validateRayCaster(camera: OrbitCamera, settings: RayCastSettings): { ldo: number; averaged: number } {
    const gl = this.gl!;
    const width = 200;
    const height = Math.max(50, Math.round((width * this.canvas.clientHeight) / this.canvas.clientWidth));
    const frame = camera.frame(width, height);
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    const compare = (useLdo: boolean) => {
      const plain = { ...settings, useLdo, faceShading: false, view: 0 };
      this.rayCaster!.render(frame, plain);
      const gpuPixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, gpuPixels);
      const cursor = useLdo
        ? new LdoColorCursor(this.model!, this.currentChannel)
        : new AveragedCursor(this.octree!);
      const cpuImage = castImage(cursor, frame, plain, BACKGROUND_ABGR);
      let matching = 0;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const cpu = cpuImage[y * width + x];
          const gpu = ((height - 1 - y) * width + x) * 4; // GL rows go bottom-up
          const close = [0, 1, 2].every(
            (channel) => Math.abs(gpuPixels[gpu + channel] - ((cpu >> (8 * channel)) & 255)) <= 1,
          );
          if (close) matching++;
        }
      return (100 * matching) / (width * height);
    };
    const result = { ldo: compare(true), averaged: compare(false) };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    return result;
  }
}
