/**
 * The software splatting view: renders into a 2D canvas with the CPU splatter, optionally side
 * by side (LDO left, averaged right) or with differences from full detail highlighted.
 */
import type { LdoModel } from "../core/decoder.ts";
import type { Octree } from "../core/octree.ts";
import type { OrbitCamera } from "../render/camera.ts";
import { SoftwareRasterizer } from "../render/softwareRasterizer.ts";
import {
  newPixelProbe,
  renderSplats,
  type DetailSettings,
  type PixelProbe,
} from "../render/splatRenderer.ts";
import { AveragedCursor, LdoColorCursor, type TreeCursor, type VoxelLookup } from "../render/treeCursors.ts";

export const BACKGROUND_ABGR = 0xff1a1512;
const DIFFERENCE_ABGR = 0xffff00ff;

export interface SoftwareViewSettings {
  useLdo: boolean;
  channel: number;
  lookup: VoxelLookup;
  detail: DetailSettings;
  occlusionCulling: boolean;
  pixelSize: number;
  split: boolean;
  showDifferences: boolean;
}

export interface SoftwareStats {
  milliseconds: number;
  nodesVisited: number;
  splatsDrawn: number;
  subtreesCulled: number;
  partitionsDecoded: number;
  backtrackSteps: number;
  differingPixelPercent: number | null;
}

export class SoftwareView {
  private readonly context: CanvasRenderingContext2D;
  private ldoCursor: LdoColorCursor | null = null;
  private averagedCursor: AveragedCursor | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.context = canvas.getContext("2d")!;
  }

  setModel(model: LdoModel, octree: Octree): void {
    this.ldoCursor = new LdoColorCursor(model);
    this.averagedCursor = new AveragedCursor(octree);
  }

  /** Canvas size in render pixels (CSS size × device pixel ratio ÷ pixel size). */
  private resize(pixelSize: number): [number, number] {
    const scale = (window.devicePixelRatio || 1) / pixelSize;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * scale));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * scale));
    if (this.canvas.width !== width || this.canvas.height !== height)
      Object.assign(this.canvas, { width, height });
    return [width, height];
  }

  private cursorFor(useLdo: boolean, channel: number, lookup: VoxelLookup = "walkUp"): TreeCursor {
    if (useLdo) {
      this.ldoCursor!.channel = channel;
      this.ldoCursor!.lookup = lookup;
      return this.ldoCursor!;
    }
    return this.averagedCursor!;
  }

  render(camera: OrbitCamera, settings: SoftwareViewSettings): SoftwareStats {
    const [width, height] = this.resize(settings.pixelSize);
    const frame = camera.frame(width, height);
    const ldoInternal = this.ldoCursor!.cursor;
    const partitionsBefore = ldoInternal.partitions.computedCount;
    ldoInternal.backtrackSteps = 0;
    const started = performance.now();

    const draw = (useLdo: boolean, detail: DetailSettings) => {
      const raster = new SoftwareRasterizer(width, height);
      raster.clear(BACKGROUND_ABGR);
      const stats = renderSplats(
        this.cursorFor(useLdo, settings.channel, settings.lookup),
        frame,
        raster,
        detail,
        settings.occlusionCulling,
      );
      return { raster, stats };
    };
    const main = draw(settings.split ? true : settings.useLdo, settings.detail);
    const image = main.raster.colors;
    if (settings.split) {
      const right = draw(false, settings.detail).raster.colors;
      const half = Math.floor(width / 2);
      for (let y = 0; y < height; y++)
        image.set(right.subarray(y * width + half, (y + 1) * width), y * width + half);
    }
    const milliseconds = performance.now() - started;

    let differingPixelPercent: number | null = null;
    if (settings.showDifferences && !settings.split) {
      const fullDetail = draw(settings.useLdo, {
        limitByScreenSize: false,
        maxNodePixels: 1,
        maxDepth: this.ldoCursor!.maxDepth,
      }).raster.colors;
      let covered = 0;
      let differing = 0;
      for (let pixel = 0; pixel < image.length; pixel++) {
        if (image[pixel] === BACKGROUND_ABGR && fullDetail[pixel] === BACKGROUND_ABGR) continue;
        covered++;
        if (image[pixel] !== fullDetail[pixel]) {
          differing++;
          image[pixel] = DIFFERENCE_ABGR;
        } else image[pixel] = dim(image[pixel]);
      }
      differingPixelPercent = covered ? (100 * differing) / covered : 0;
    }

    const imageData = new ImageData(new Uint8ClampedArray(image.buffer as ArrayBuffer), width, height);
    this.context.putImageData(imageData, 0, 0);
    return {
      milliseconds,
      ...main.stats,
      partitionsDecoded: ldoInternal.partitions.computedCount - partitionsBefore,
      backtrackSteps: ldoInternal.backtrackSteps,
      differingPixelPercent,
    };
  }

  /** Which node owns the pixel under a CSS position, and whether it was drawn with LDO colors. */
  probe(
    camera: OrbitCamera,
    settings: SoftwareViewSettings,
    cssX: number,
    cssY: number,
  ): { probe: PixelProbe; useLdo: boolean } {
    const [width, height] = this.resize(settings.pixelSize);
    const scale = width / this.canvas.clientWidth;
    const probe = newPixelProbe(Math.floor(cssX * scale), Math.floor(cssY * scale));
    const useLdo = settings.split ? probe.x < Math.floor(width / 2) : settings.useLdo;
    const raster = new SoftwareRasterizer(width, height);
    raster.clear(BACKGROUND_ABGR);
    renderSplats(
      this.cursorFor(useLdo, settings.channel),
      camera.frame(width, height),
      raster,
      settings.detail,
      settings.occlusionCulling,
      probe,
    );
    return { probe, useLdo };
  }
}

/** Darkens a color (for the unchanged pixels of a difference view). */
function dim(abgr: number): number {
  const scale = (value: number) => Math.round(value * 0.55);
  return (
    (0xff000000 | (scale((abgr >> 16) & 255) << 16) | (scale((abgr >> 8) & 255) << 8) | scale(abgr & 255)) >>>
    0
  );
}
